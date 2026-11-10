from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path
from typing import Callable, List, Optional, Tuple

from rich.console import Console

from clipper.models import SegmentItem, TranscriptResult, WordItem

console = Console()


def get_video_duration(video_path: Path) -> float:
    """Obtiene la duración del video en segundos usando ffprobe."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        str(video_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    return float(res.stdout.strip())


def _compute_cache_key(
    video_path: Path,
    model_size: str,
    language: Optional[str],
    start_sec: float = 0.0,
    end_sec: Optional[float] = None,
) -> str:
    stat = video_path.stat()
    raw = f"{video_path.resolve()}|{stat.st_size}|{int(stat.st_mtime)}|{model_size}|{language}|{start_sec:.2f}|{end_sec}"
    digest = hashlib.sha1(raw.encode("utf-8")).hexdigest()[:12]
    stem = video_path.stem[:30].replace(" ", "_")
    return f"{stem}_{digest}"


def extract_audio_wav(
    video_path: Path,
    wav_path: Path,
    start_sec: float = 0.0,
    end_sec: Optional[float] = None,
) -> Path:
    """Extrae el audio a WAV mono 16kHz ideal para Whisper."""
    cmd = ["ffmpeg", "-y"]
    if start_sec > 0:
        cmd += ["-ss", f"{start_sec:.3f}"]
    if end_sec is not None and end_sec > start_sec:
        cmd += ["-to", f"{end_sec:.3f}"]
    cmd += [
        "-i",
        str(video_path),
        "-vn",
        "-acodec",
        "pcm_s16le",
        "-ar",
        "16000",
        "-ac",
        "1",
        str(wav_path),
    ]
    subprocess.run(cmd, capture_output=True, text=True, check=True)
    return wav_path


def resolve_engine(engine: str = "auto") -> str:
    """Traduce 'auto' (o el valor por defecto de engines.yaml) al motor que se usará de verdad."""
    from clipper import whisper_cpp

    cfg = whisper_cpp.load_config()
    if engine == "auto" and cfg is not None:
        engine = cfg.default_engine
    if engine in ("auto", "gpu"):
        return "gpu" if cfg is not None and cfg.available else "cpu"
    return "cpu"


def _transcribe_cpu(
    wav_path: Path,
    model_size: str,
    language: Optional[str],
    fast: bool,
    offset: float,
    span: float,
    on_progress: Optional[Callable[[float], None]],
) -> Tuple[List[SegmentItem], Optional[str]]:
    """faster-whisper en CPU (int8)."""
    console.print(
        f"[yellow]🎙️ Transcribiendo con Faster-Whisper (modelo='{model_size}', int8, idioma='{language or 'auto'}')...[/yellow]"
    )
    from faster_whisper import WhisperModel

    # 100 % local: usa el modelo ya descargado; solo la primera vez se baja de Hugging Face (gratis, sin clave)
    try:
        model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=8, local_files_only=True)
    except Exception:
        console.print(f"[yellow]⬇ Descargando el modelo '{model_size}' por única vez...[/yellow]")
        model = WhisperModel(model_size, device="cpu", compute_type="int8", cpu_threads=8)
    segments_gen, info = model.transcribe(
        str(wav_path),
        language=language,
        word_timestamps=True,
        vad_filter=True,
        vad_parameters=dict(min_silence_duration_ms=350),
        **(dict(beam_size=1, condition_on_previous_text=False) if fast else {}),
    )

    segments_list: List[SegmentItem] = []
    for idx, seg in enumerate(segments_gen):
        if on_progress:
            on_progress(min(1.0, seg.end / span))
        words_list = [
            WordItem(
                word=w.word.strip(),
                start=round(w.start + offset, 3),
                end=round(w.end + offset, 3),
                probability=round(float(w.probability), 3),
            )
            for w in (seg.words or [])
            if w.word.strip()
        ]
        segments_list.append(
            SegmentItem(
                id=idx,
                start=round(seg.start + offset, 3),
                end=round(seg.end + offset, 3),
                text=seg.text.strip(),
                words=words_list,
            )
        )
    return segments_list, info.language


def transcribe_video(
    video_path: Path,
    work_dir: Path,
    model_size: str = "small",
    language: Optional[str] = "es",
    start_sec: float = 0.0,
    end_sec: Optional[float] = None,
    force: bool = False,
    on_progress: Optional[Callable[[float], None]] = None,
    fast: bool = False,
    engine: str = "auto",
) -> TranscriptResult:
    """
    Transcribe el video (o un rango específico) con faster-whisper y guarda caché JSON en work_dir.
    Si ya existe una transcripción completa del video en caché, la reutiliza directamente.
    `on_progress` recibe la fracción procesada (0..1) a medida que avanzan los segmentos.
    `fast=True` usa búsqueda voraz (beam 1): ~2x más rápido pero con más errores; pensado para
    una primera pasada que solo sirve para encontrar momentos, no para los subtítulos finales.
    `engine`: "auto" (GPU si whisper.cpp está configurado en engines.yaml), "gpu" o "cpu".
    """
    work_dir.mkdir(parents=True, exist_ok=True)
    total_duration = get_video_duration(video_path)
    cache_model = f"{model_size}-fast" if fast else model_size

    # Primero verificamos si ya existe caché del video completo
    full_key = _compute_cache_key(video_path, cache_model, language, 0.0, None)
    full_cache_file = work_dir / f"{full_key}_transcript.json"
    if full_cache_file.exists() and not force:
        console.print(f"[cyan]✓ Usando transcripción completa en caché:[/cyan] {full_cache_file.name}")
        data = json.loads(full_cache_file.read_text(encoding="utf-8"))
        return TranscriptResult(**data)

    # Verificamos caché del segmento solicitado
    seg_key = _compute_cache_key(video_path, cache_model, language, start_sec, end_sec)
    seg_cache_file = work_dir / f"{seg_key}_transcript.json"
    if seg_cache_file.exists() and not force:
        console.print(f"[cyan]✓ Usando transcripción de segmento en caché:[/cyan] {seg_cache_file.name}")
        data = json.loads(seg_cache_file.read_text(encoding="utf-8"))
        return TranscriptResult(**data)

    wav_path = work_dir / f"{seg_key}.wav"
    console.print("[yellow]⏳ Extrayendo audio para transcripción...[/yellow]")
    offset = start_sec if start_sec > 0 else 0.0
    span = max(0.1, (end_sec if end_sec is not None else total_duration) - offset)
    try:
        extract_audio_wav(video_path, wav_path, start_sec=start_sec, end_sec=end_sec)
        segments_list, detected = None, None
        engine = resolve_engine(engine)
        if engine == "gpu":
            from clipper import whisper_cpp

            try:
                segments_list, detected = whisper_cpp.transcribe_wav(
                    whisper_cpp.load_config(), wav_path, model_size, language,
                    fast=fast, time_offset=offset, on_progress=on_progress,
                )
            except whisper_cpp.WhisperCppError as exc:
                console.print(f"[red]✗ Falló la GPU, se usa la CPU:[/red] {exc}")
        if segments_list is None:
            segments_list, detected = _transcribe_cpu(wav_path, model_size, language, fast, offset, span, on_progress)
    finally:
        # El WAV temporal se borra también si hay error o cancelación
        wav_path.unlink(missing_ok=True)

    result = TranscriptResult(
        video_path=str(video_path.resolve()),
        language=detected or (language or "es"),
        duration=round(total_duration, 3),
        segments=segments_list,
    )

    seg_cache_file.write_text(
        json.dumps(result.model_dump(), ensure_ascii=False, indent=2),
        encoding="utf-8",
    )
    console.print(f"[green]✓ Transcripción guardada en:[/green] {seg_cache_file}")
    return result
