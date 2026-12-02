"""
Motor de transcripción por GPU: whisper.cpp compilado con Vulkan (funciona con GPUs AMD, NVIDIA e Intel).

En WSL se ejecuta el whisper-cli.exe de Windows, que sí tiene acceso a la GPU. Se configura en
engines.yaml; si no está configurado o falla, transcriber.py vuelve a faster-whisper en CPU.
"""
from __future__ import annotations

import json
import os
import re
import subprocess
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, List, Optional, Tuple

import yaml
from rich.console import Console

from clipper.models import SegmentItem, WordItem

console = Console()
CONFIG_PATH = Path(__file__).resolve().parent.parent / "engines.yaml"
MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-{name}.bin"
# Nombre del preset de alineación DTW de whisper.cpp para cada modelo
DTW_PRESETS = {"tiny": "tiny", "base": "base", "small": "small", "medium": "medium", "large-v3": "large.v3"}


class WhisperCppError(RuntimeError):
    """Fallo del motor GPU (no de una cancelación): permite volver a la CPU."""


@dataclass
class WhisperCppConfig:
    exe: Path
    models_dir: Path
    dtw_offset: float = 0.24
    threads: int = 8
    gpu_name: str = "GPU"
    default_engine: str = "auto"

    @property
    def available(self) -> bool:
        return self.exe.exists()


def load_config() -> Optional[WhisperCppConfig]:
    data: dict = {}
    if CONFIG_PATH.exists():
        data = yaml.safe_load(CONFIG_PATH.read_text(encoding="utf-8")) or {}
    wc = data.get("whisper_cpp") or {}
    exe_str = os.environ.get("CLIPS_WHISPER_EXE") or wc.get("exe")
    if not exe_str:
        return None
    models_str = os.environ.get("CLIPS_WHISPER_MODELS_DIR") or wc.get("models_dir") or str(Path(exe_str).parent)
    return WhisperCppConfig(
        exe=Path(exe_str),
        models_dir=Path(models_str),
        dtw_offset=float(wc.get("dtw_offset", 0.24)),
        threads=int(wc.get("threads", 8)),
        gpu_name=str(os.environ.get("CLIPS_WHISPER_GPU_NAME") or wc.get("gpu_name", "GPU")),
        default_engine=str(os.environ.get("CLIPS_DEFAULT_ENGINE") or data.get("default_engine", "auto")),
    )


def _win_path(path: Path) -> str:
    """Ruta que entiende un .exe de Windows (C:\\... o \\\\wsl.localhost\\...)."""
    try:
        return subprocess.run(["wslpath", "-w", str(path)], capture_output=True, text=True, check=True).stdout.strip()
    except (OSError, subprocess.CalledProcessError):
        return str(path)  # fuera de WSL (Windows nativo) la ruta ya vale


def ensure_model(cfg: WhisperCppConfig, model_size: str) -> Path:
    """Devuelve el modelo GGML; lo descarga gratis de Hugging Face la primera vez."""
    path = cfg.models_dir / f"ggml-{model_size}.bin"
    if path.exists():
        return path
    if model_size not in DTW_PRESETS:
        raise WhisperCppError(f"Modelo no soportado por el motor GPU: {model_size}")
    console.print(f"[yellow]⬇ Descargando el modelo GGML '{model_size}' para la GPU por única vez...[/yellow]")
    cfg.models_dir.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".part")
    try:
        urllib.request.urlretrieve(MODEL_URL.format(name=model_size), tmp)
    except OSError as exc:
        tmp.unlink(missing_ok=True)
        raise WhisperCppError(f"No se pudo descargar el modelo {model_size}: {exc}") from exc
    tmp.rename(path)
    return path


def _parse_output(json_path: Path, dtw_offset: float, time_offset: float) -> Tuple[List[SegmentItem], Optional[str]]:
    data = json.loads(json_path.read_text(encoding="utf-8", errors="replace"))
    segments: List[SegmentItem] = []
    for idx, seg in enumerate(data.get("transcription", [])):
        seg_start = seg["offsets"]["from"] / 1000.0
        seg_end = seg["offsets"]["to"] / 1000.0
        # Los tokens BPE se unen en palabras: un token que empieza con espacio abre palabra nueva
        raw: List[List] = []  # [texto, inicio, fin, probabilidad]
        for tok in seg.get("tokens", []):
            text = tok.get("text", "")
            if text.startswith("[_") or text.startswith("<|"):
                continue
            start = tok["offsets"]["from"] / 1000.0
            if tok.get("t_dtw", -1) >= 0:
                start = tok["t_dtw"] / 100.0 - dtw_offset
            end = tok["offsets"]["to"] / 1000.0
            if text.startswith(" ") or not raw:
                raw.append([text.strip(), start, end, float(tok.get("p", 1.0))])
            else:
                raw[-1][0] += text
                raw[-1][2] = end
                raw[-1][3] = min(raw[-1][3], float(tok.get("p", 1.0)))
        raw = [w for w in raw if re.sub(r"[^\w]+", "", w[0])]

        words: List[WordItem] = []
        for i, (text, start, end, prob) in enumerate(raw):
            start = min(max(seg_start, start), seg_end)
            nxt = raw[i + 1][1] if i + 1 < len(raw) else seg_end
            end = max(start + 0.05, min(max(end, start + 0.05), max(nxt, start + 0.05), seg_end))
            words.append(
                WordItem(
                    word=text,
                    start=round(start + time_offset, 3),
                    end=round(end + time_offset, 3),
                    probability=round(prob, 3),
                )
            )
        text = seg.get("text", "").strip()
        if not text:
            continue
        segments.append(
            SegmentItem(
                id=idx,
                start=round(seg_start + time_offset, 3),
                end=round(seg_end + time_offset, 3),
                text=text,
                words=words,
            )
        )
    language = (data.get("result") or {}).get("language")
    return segments, language


def transcribe_wav(
    cfg: WhisperCppConfig,
    wav_path: Path,
    model_size: str,
    language: Optional[str],
    fast: bool = False,
    time_offset: float = 0.0,
    on_progress: Optional[Callable[[float], None]] = None,
) -> Tuple[List[SegmentItem], Optional[str]]:
    """Transcribe un WAV 16 kHz con whisper.cpp en la GPU. Devuelve (segmentos, idioma detectado)."""
    if not cfg.available:
        raise WhisperCppError(f"No se encuentra {cfg.exe}")
    model = ensure_model(cfg, model_size)
    out_base = wav_path.with_suffix("")
    beams = "1" if fast else "5"
    cmd = [
        str(cfg.exe),
        "-m", _win_path(model),
        "-f", _win_path(wav_path),
        "-l", language or "auto",
        "-t", str(cfg.threads),
        "-bs", beams,
        "-bo", beams,
        "-ojf",
        "-of", _win_path(out_base),
        "-dtw", DTW_PRESETS.get(model_size, model_size),
        "-nfa",  # la alineación DTW de palabras no funciona con flash attention
        "-np",
        "-pp",
    ]
    console.print(f"[yellow]🎮 Transcribiendo en la GPU ({cfg.gpu_name}, modelo '{model_size}')...[/yellow]")
    proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, errors="replace")
    tail: List[str] = []
    try:
        assert proc.stdout is not None
        for line in proc.stdout:
            tail = (tail + [line.strip()])[-15:]
            match = re.search(r"progress\s*=\s*(\d+)%", line)
            if match and on_progress:
                on_progress(min(1.0, int(match.group(1)) / 100.0))
        proc.wait()
    except BaseException:
        proc.kill()
        proc.wait()
        raise
    json_path = out_base.with_suffix(".json")
    if proc.returncode != 0 or not json_path.exists():
        raise WhisperCppError("whisper.cpp falló:\n" + "\n".join(tail))
    try:
        return _parse_output(json_path, cfg.dtw_offset, time_offset)
    finally:
        json_path.unlink(missing_ok=True)
