from __future__ import annotations

import base64
import queue
import shutil
import subprocess
import threading
import time
import uuid
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional

import numpy as np
from fastapi import FastAPI, File, HTTPException, UploadFile
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

from clipper.corrections import apply_corrections, load_corrections, save_corrections
from clipper.framing import detect_faces, get_video_info, track_speaker_camera
from clipper.highlights import find_best_highlights, refine_highlight
from clipper.models import (
    ASPECT_SIZES,
    ClipConfig,
    FramingMode,
    HighlightCandidate,
    LayoutParams,
    TranscriptResult,
    WordItem,
)
from clipper.renderer import render_clip
from clipper.subtitles import load_style_presets
from clipper import whisper_cpp
from clipper.transcriber import _compute_cache_key, resolve_engine, transcribe_video

PROJECT_ROOT = Path(__file__).resolve().parent.parent
INPUT_DIR = PROJECT_ROOT / "input"
OUTPUT_DIR = PROJECT_ROOT / "output"
WORK_DIR = PROJECT_ROOT / "work"
CORRECTIONS_PATH = PROJECT_ROOT / "corrections.yaml"
STATIC_DIR = Path(__file__).resolve().parent / "static"
WEB_DIST_DIR = PROJECT_ROOT / "web" / "dist"
VIDEO_EXTS = {".mp4", ".mov", ".mkv", ".webm", ".m4v", ".avi"}
WAVE_RATE = 25  # picos de audio por segundo para la forma de onda
SCAN_MODEL = "tiny"  # pasada rápida para navegar y elegir momentos (~27x tiempo real en CPU)

for d in (INPUT_DIR, OUTPUT_DIR, WORK_DIR):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Clips Studio")


def _safe_file(directory: Path, name: str) -> Path:
    """Resuelve un nombre de archivo dentro de `directory` sin permitir salir de él."""
    path = (directory / name).resolve()
    if path.parent != directory.resolve() or not path.is_file():
        raise HTTPException(404, f"Archivo no encontrado: {name}")
    return path


def _describe_video(path: Path) -> Dict[str, Any]:
    stat = path.stat()
    item: Dict[str, Any] = {"name": path.name, "size": stat.st_size, "mtime": stat.st_mtime}
    try:
        info = get_video_info(path)
        item.update(width=info.width, height=info.height, fps=round(info.fps, 2), duration=info.duration)
    except Exception:
        item.update(width=None, height=None, fps=None, duration=None)
    return item


def _list_videos(directory: Path) -> List[Dict[str, Any]]:
    files = [p for p in directory.iterdir() if p.is_file() and p.suffix.lower() in VIDEO_EXTS]
    files.sort(key=lambda p: p.stat().st_mtime, reverse=True)
    return [_describe_video(p) for p in files]


def _transcript_cache(video: Path, model: str, language: Optional[str]) -> Path:
    return WORK_DIR / f"{_compute_cache_key(video, model, language, 0.0, None)}_transcript.json"


def _cached_full_transcript(video: Path, model: str, language: Optional[str]) -> Optional[TranscriptResult]:
    cache = _transcript_cache(video, model, language)
    if cache.exists():
        return TranscriptResult.model_validate_json(cache.read_text(encoding="utf-8"))
    return None


def _with_corrections(transcript: TranscriptResult) -> TranscriptResult:
    """Copia de la transcripción con el diccionario de correcciones aplicado (solo para mostrar)."""
    rules = load_corrections(CORRECTIONS_PATH)
    if not rules:
        return transcript
    fixed = transcript.model_copy(deep=True)
    for seg in fixed.segments:
        if seg.words:
            seg.words = apply_corrections(seg.words, rules)
            seg.text = " ".join(w.word for w in seg.words)
    return fixed


# ---------------------------------------------------------------------------
# Cola de trabajos (un solo worker: Whisper y FFmpeg ya saturan la CPU)
# ---------------------------------------------------------------------------


class JobCancelled(Exception):
    pass


class JobRequest(BaseModel):
    kind: str  # "transcribe" | "highlights" | "render" | "auto"
    video: str
    model: str = "small"
    language: Optional[str] = "es"
    # highlights / auto
    count: int = 3
    min_duration: float = 20.0
    max_duration: float = 58.0
    auto_hook: bool = True
    # transcribe: pasada rápida (borrador) en vez de calidad
    fast: bool = False
    engine: str = "auto"  # auto | gpu | cpu
    # render / auto
    start: float = 0.0
    end: Optional[float] = None
    mode: FramingMode = FramingMode.SMART_CROP
    style: str = "hormozi"
    hook: Optional[str] = None
    hook_duration: Optional[float] = None
    watermark: Optional[str] = None
    progress_bar: bool = True
    output_name: Optional[str] = None
    aspect: str = "9:16"
    layout: LayoutParams = Field(default_factory=LayoutParams)


JOBS: Dict[str, Dict[str, Any]] = {}
JOB_QUEUE: "queue.Queue[str]" = queue.Queue()
JOBS_LOCK = threading.Lock()


def _update(job_id: str, **fields: Any) -> None:
    with JOBS_LOCK:
        JOBS[job_id].update(fields)


def _stage(job_id: str, label: str, progress: Optional[float] = None) -> None:
    """Actualiza la etapa visible y aprovecha para atender cancelaciones."""
    if JOBS[job_id].get("cancel_requested"):
        raise JobCancelled()
    _update(job_id, stage=label, progress=None if progress is None else round(progress, 3))


def _transcribe(
    job_id: str, video: Path, req: JobRequest, label: str = "Transcribiendo audio", fast: bool = False, **kw: Any
) -> TranscriptResult:
    _stage(job_id, label, 0.0)
    return transcribe_video(
        video,
        WORK_DIR,
        model_size=SCAN_MODEL if fast else req.model,
        language=req.language or None,
        on_progress=lambda f: _stage(job_id, label, f),
        fast=fast,
        engine=req.engine,
        **kw,
    )


def _find_moments(job_id: str, video: Path, req: JobRequest) -> List[HighlightCandidate]:
    """
    Dos pasadas: si no hay transcripción de calidad del video completo, se escanea rápido con
    SCAN_MODEL para elegir momentos y después se transcribe con calidad solo cada fragmento elegido
    (esa caché la reutiliza el render). Así un video de horas tarda minutos en vez de una hora.
    """
    lang = req.language or None
    quality = _cached_full_transcript(video, req.model, lang)
    scan = quality or _transcribe(job_id, video, req, "Análisis rápido del audio", fast=req.model != SCAN_MODEL)
    _stage(job_id, "Buscando mejores momentos")
    found = find_best_highlights(scan, count=req.count, min_duration=req.min_duration, max_duration=req.max_duration)
    if quality is not None or req.model == SCAN_MODEL:
        return found
    refined = []
    for idx, h in enumerate(found, start=1):
        clip = _transcribe(
            job_id, video, req, f"Momento {idx}/{len(found)} · Transcribiendo con calidad", start_sec=h.start, end_sec=h.end
        )
        refined.append(refine_highlight(h, clip))
    return refined


def _render(
    job_id: str,
    video: Path,
    req: JobRequest,
    *,
    start: float,
    end: Optional[float],
    hook: Optional[str],
    hook_duration: Optional[float],
    output_name: Optional[str] = None,
    prefix: str = "",
    transcript: Optional[TranscriptResult] = None,
) -> str:
    out_name = output_name or (
        f"{video.stem}_{int(start)}s_{int(end) if end is not None else 'end'}s_{req.mode.value}_{req.style}.mp4"
    )
    if not out_name.lower().endswith(".mp4"):
        out_name += ".mp4"
    output = OUTPUT_DIR / Path(out_name).name
    target_w, target_h = ASPECT_SIZES.get(req.aspect, ASPECT_SIZES["9:16"])
    cfg = ClipConfig(
        target_width=target_w,
        target_height=target_h,
        layout=req.layout,
        input_video=video,
        output_video=output,
        start_time=start,
        end_time=end,
        framing_mode=req.mode,
        style_name=req.style,
        hook_text=hook or None,
        hook_duration=hook_duration,
        watermark_text=req.watermark or None,
        progress_bar=req.progress_bar,
        whisper_model=req.model,
        language=req.language or None,
    )
    if transcript is None:
        # Reutiliza la transcripción completa si ya existe; si no, solo el rango (igual que render_clip).
        transcript = _cached_full_transcript(video, req.model, req.language or None) or _transcribe(
            job_id, video, req, f"{prefix}Transcribiendo fragmento", start_sec=start, end_sec=end
        )
    labels = {"transcribe": "Transcribiendo fragmento", "framing": "Analizando encuadre", "render": "Renderizando"}
    on_progress: Callable[[str, Optional[float]], None] = lambda stage, f: _stage(job_id, prefix + labels[stage], f)
    render_clip(cfg, project_root=PROJECT_ROOT, transcript=transcript, on_progress=on_progress)
    return output.name


def _run_job(job: Dict[str, Any]) -> Any:
    job_id = job["id"]
    req = JobRequest(**job["request"])
    video = _safe_file(INPUT_DIR, req.video)

    if req.kind == "transcribe":
        fast = req.fast and req.model != SCAN_MODEL
        _transcribe(job_id, video, req, "Transcripción rápida" if fast else "Transcribiendo con calidad", fast=fast)
        return None

    if req.kind in ("highlights", "auto"):
        found = _find_moments(job_id, video, req)
        highlights = [h.model_dump() for h in found]
        if req.kind == "highlights":
            return highlights

        outputs: List[str] = []
        for idx, h in enumerate(found, start=1):
            _update(job_id, result={"highlights": highlights, "outputs": list(outputs)})
            outputs.append(
                _render(
                    job_id,
                    video,
                    req,
                    start=h.start,
                    end=h.end,
                    hook=h.hook_suggestion.upper() if req.auto_hook else None,
                    hook_duration=5.0 if req.auto_hook else None,
                    output_name=f"{video.stem}_clip{idx:02d}_{int(h.start)}s_{int(h.end)}s_{req.mode.value}.mp4",
                    prefix=f"Clip {idx}/{len(found)} · ",
                )
            )
        return {"highlights": highlights, "outputs": outputs}

    if req.kind == "render":
        name = _render(
            job_id,
            video,
            req,
            start=req.start,
            end=req.end,
            hook=req.hook,
            hook_duration=req.hook_duration,
            output_name=req.output_name,
        )
        return {"output": name}

    raise ValueError(f"Tipo de trabajo desconocido: {req.kind}")


def _worker() -> None:
    while True:
        job_id = JOB_QUEUE.get()
        if JOBS[job_id]["status"] == "cancelled":
            JOB_QUEUE.task_done()
            continue
        _update(job_id, status="running", started_at=time.time())
        try:
            result = _run_job(JOBS[job_id])
            _update(job_id, status="done", result=result, stage="Listo", progress=1.0)
        except JobCancelled:
            _update(job_id, status="cancelled", stage="Cancelado", progress=None)
        except Exception as exc:  # noqa: BLE001 - el error se muestra en la UI
            _update(job_id, status="error", error=str(exc) or exc.__class__.__name__, stage="Error", progress=None)
        finally:
            _update(job_id, finished_at=time.time())
            JOB_QUEUE.task_done()


threading.Thread(target=_worker, daemon=True, name="clips-worker").start()


# ---------------------------------------------------------------------------
# API
# ---------------------------------------------------------------------------


@app.get("/api/videos")
def list_inputs() -> List[Dict[str, Any]]:
    return _list_videos(INPUT_DIR)


@app.post("/api/videos")
def upload_video(file: UploadFile = File(...)) -> Dict[str, Any]:
    name = Path(file.filename or "video.mp4").name
    if Path(name).suffix.lower() not in VIDEO_EXTS:
        raise HTTPException(400, "Formato no soportado. Usa MP4, MOV, MKV, WEBM o AVI.")
    dest = INPUT_DIR / name
    stem, suffix, n = dest.stem, dest.suffix, 1
    while dest.exists():
        dest = INPUT_DIR / f"{stem}_{n}{suffix}"
        n += 1
    with dest.open("wb") as fh:
        shutil.copyfileobj(file.file, fh)
    return _describe_video(dest)


@app.get("/api/outputs")
def list_outputs() -> List[Dict[str, Any]]:
    return _list_videos(OUTPUT_DIR)


@app.delete("/api/outputs/{name}")
def delete_output(name: str) -> Dict[str, bool]:
    _safe_file(OUTPUT_DIR, name).unlink()
    return {"ok": True}


@app.get("/api/presets")
def presets() -> Dict[str, Any]:
    return {k: v.model_dump() for k, v in load_style_presets(PROJECT_ROOT / "presets.yaml").items()}


@app.get("/api/transcript")
def get_transcript(video: str, model: str = "small", language: str = "es") -> Dict[str, Any]:
    path = _safe_file(INPUT_DIR, video)
    transcript = _cached_full_transcript(path, model, language or None)
    draft = False
    if transcript is None and model != SCAN_MODEL:
        # Borrador de la pasada rápida: sirve para navegar; los subtítulos finales se transcriben con calidad
        transcript = _cached_full_transcript(path, f"{SCAN_MODEL}-fast", language or None)
        draft = transcript is not None
    return {
        "cached": transcript is not None,
        "draft": draft,
        "scan_model": SCAN_MODEL,
        "transcript": _with_corrections(transcript).model_dump() if transcript else None,
    }


class SegmentEdit(BaseModel):
    video: str
    model: str = "small"
    language: str = "es"
    segment_id: int
    text: str


@app.put("/api/transcript/segment")
def edit_segment(edit: SegmentEdit) -> Dict[str, Any]:
    """Corrige el texto de una frase. Si cambia el número de palabras, se reparten sus tiempos."""
    path = _safe_file(INPUT_DIR, edit.video)
    cache = _transcript_cache(path, edit.model, edit.language or None)
    if not cache.exists():
        raise HTTPException(404, "El video no tiene transcripción completa")
    transcript = TranscriptResult.model_validate_json(cache.read_text(encoding="utf-8"))
    seg = next((s for s in transcript.segments if s.id == edit.segment_id), None)
    if seg is None:
        raise HTTPException(404, "Frase no encontrada")

    tokens = edit.text.split()
    if seg.words and len(tokens) == len(seg.words):
        seg.words = [w.model_copy(update={"word": t}) for w, t in zip(seg.words, tokens)]
    elif tokens:
        t0 = seg.words[0].start if seg.words else seg.start
        t1 = seg.words[-1].end if seg.words else seg.end
        weights = [len(t) + 1 for t in tokens]  # palabras largas duran más
        total, acc, words = sum(weights), 0, []
        for tok, wgt in zip(tokens, weights):
            start = t0 + (t1 - t0) * acc / total
            acc += wgt
            words.append(WordItem(word=tok, start=round(start, 3), end=round(t0 + (t1 - t0) * acc / total, 3)))
        seg.words = words
    else:
        seg.words = []
    seg.text = " ".join(tokens)

    cache.write_text(transcript.model_dump_json(indent=2), encoding="utf-8")
    return {"ok": True}


@app.get("/api/corrections")
def get_corrections() -> Dict[str, str]:
    return load_corrections(CORRECTIONS_PATH)


@app.put("/api/corrections")
def put_corrections(rules: Dict[str, str]) -> Dict[str, str]:
    clean = {k.strip(): v.strip() for k, v in rules.items() if k.strip()}
    save_corrections(CORRECTIONS_PATH, clean)
    return clean


@app.get("/api/system")
def system_info() -> Dict[str, Any]:
    """Motores de transcripción disponibles en esta máquina."""
    cfg = whisper_cpp.load_config()
    return {
        "default_engine": cfg.default_engine if cfg else "auto",
        "resolved_engine": resolve_engine("auto"),
        "gpu": {"available": bool(cfg and cfg.available), "name": cfg.gpu_name if cfg else None},
    }


@app.get("/api/faces")
def faces(video: str, t: float = 0.0) -> List[Dict[str, float]]:
    """Caras detectadas cerca del segundo `t`, como regiones normalizadas para encuadrar la cámara."""
    return [r.model_dump() for r in detect_faces(_safe_file(INPUT_DIR, video), t)]


@app.get("/api/track")
def track(
    video: str,
    start: float = 0.0,
    end: Optional[float] = None,
    aspect: str = "9:16",
    sample_interval: float = 0.4,
) -> Dict[str, Any]:
    """
    Devuelve la trayectoria suavizada de `smart_crop` (keyframes + caras detectadas por muestra)
    con caché en `work/`, para que la vista previa coincida 1:1 con el render FFmpeg.
    """
    import json as _json

    path = _safe_file(INPUT_DIR, video)
    target_w, target_h = ASPECT_SIZES.get(aspect, ASPECT_SIZES["9:16"])
    interval = max(0.15, min(2.0, float(sample_interval)))
    s0 = max(0.0, float(start))
    s1 = float(end) if end is not None else 0.0
    cache_tag = f"track-{aspect}-{interval:.2f}"
    cache = WORK_DIR / f"{_compute_cache_key(path, cache_tag, None, s0, s1 if s1 > s0 else None)}_track.json"
    if cache.exists():
        try:
            return _json.loads(cache.read_text(encoding="utf-8"))
        except Exception:
            cache.unlink(missing_ok=True)
    data = track_speaker_camera(
        path,
        start_sec=s0,
        end_sec=s1,
        target_w=target_w,
        target_h=target_h,
        sample_interval=interval,
    )
    cache.write_text(_json.dumps(data, ensure_ascii=False), encoding="utf-8")
    return data


@app.get("/api/waveform")
def waveform(video: str) -> Dict[str, Any]:
    """Picos de audio (0-255, WAVE_RATE por segundo) en base64; se cachean en work/."""
    path = _safe_file(INPUT_DIR, video)
    cache = WORK_DIR / f"{_compute_cache_key(path, 'wave', None)}_wave.bin"
    if not cache.exists() or cache.stat().st_size == 0:
        sample_rate = 4000
        proc = subprocess.run(
            ["ffmpeg", "-v", "error", "-i", str(path), "-vn", "-ac", "1", "-ar", str(sample_rate), "-f", "s16le", "-"],
            capture_output=True,
        )
        if proc.returncode != 0:
            # Video sin pista de audio o error de lectura: no cachear un archivo vacío corrupto
            return {"rate": WAVE_RATE, "peaks": ""}
        samples = np.frombuffer(proc.stdout, dtype=np.int16).astype(np.float32)
        win = sample_rate // WAVE_RATE
        n = len(samples) // win
        if n == 0:
            return {"rate": WAVE_RATE, "peaks": ""}
        blocks = np.abs(samples[: n * win].reshape(n, win)).max(axis=1)
        ref = max(1.0, float(np.percentile(blocks, 99)))  # ignora picos aislados
        peaks = (np.clip(blocks / ref, 0, 1) * 255).astype(np.uint8)
        cache.write_bytes(peaks.tobytes())
    data = cache.read_bytes()
    return {"rate": WAVE_RATE, "peaks": base64.b64encode(data).decode("ascii")}


@app.post("/api/jobs")
def create_job(req: JobRequest) -> Dict[str, Any]:
    _safe_file(INPUT_DIR, req.video)
    job_id = uuid.uuid4().hex[:10]
    job = {
        "id": job_id,
        "kind": req.kind,
        "request": req.model_dump(mode="json"),
        "status": "queued",
        "stage": "En cola",
        "progress": None,
        "created_at": time.time(),
        "started_at": None,
        "finished_at": None,
        "result": None,
        "error": None,
    }
    with JOBS_LOCK:
        JOBS[job_id] = job
    JOB_QUEUE.put(job_id)
    return job


@app.get("/api/jobs")
def list_jobs() -> List[Dict[str, Any]]:
    with JOBS_LOCK:
        return sorted((dict(j) for j in JOBS.values()), key=lambda j: j["created_at"], reverse=True)


@app.get("/api/jobs/{job_id}")
def get_job(job_id: str) -> Dict[str, Any]:
    with JOBS_LOCK:
        if job_id not in JOBS:
            raise HTTPException(404, "Trabajo no encontrado")
        return dict(JOBS[job_id])


@app.post("/api/jobs/{job_id}/cancel")
def cancel_job(job_id: str) -> Dict[str, Any]:
    with JOBS_LOCK:
        job = JOBS.get(job_id)
        if job is None:
            raise HTTPException(404, "Trabajo no encontrado")
        if job["status"] == "queued":
            job.update(status="cancelled", stage="Cancelado", finished_at=time.time())
        elif job["status"] == "running":
            job.update(cancel_requested=True, stage="Cancelando…")
        return dict(job)


app.mount("/media/input", StaticFiles(directory=INPUT_DIR), name="input")
app.mount("/media/output", StaticFiles(directory=OUTPUT_DIR), name="output")
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
for _sub in ("assets", "models", "demo", "ort"):
    if (WEB_DIST_DIR / _sub).is_dir():
        app.mount(f"/{_sub}", StaticFiles(directory=WEB_DIST_DIR / _sub), name=f"web-{_sub}")


@app.get("/")
def index() -> FileResponse:
    if (WEB_DIST_DIR / "index.html").is_file():
        return FileResponse(WEB_DIST_DIR / "index.html")
    return FileResponse(STATIC_DIR / "index.html")
