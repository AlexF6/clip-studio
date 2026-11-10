from __future__ import annotations

import subprocess
import tempfile
from pathlib import Path
from typing import Callable, Optional

from rich.console import Console

from clipper.corrections import apply_corrections, load_corrections
from clipper.framing import build_framing_filter, get_video_info
from clipper.models import ClipConfig, TranscriptResult
from clipper.subtitles import generate_ass_file, load_style_presets
from clipper.transcriber import transcribe_video

console = Console()


def _escape_ffmpeg_filter_path(path: Path) -> str:
    """Escapa caracteres especiales para rutas dentro de filter_complex de FFmpeg."""
    s = str(path.resolve())
    return s.replace("\\", "\\\\").replace(":", "\\:").replace("'", "\\'")


def render_clip(
    config: ClipConfig,
    project_root: Path,
    transcript: Optional[TranscriptResult] = None,
    on_progress: Optional[Callable[[str, Optional[float]], None]] = None,
) -> Path:
    """
    Ejecuta el flujo completo para crear un clip vertical 9:16 con subtítulos dinámicos:
    1. Obtiene o genera la transcripción con timestamps por palabra.
    2. Genera el archivo .ass con el preset elegido, hook, barra de progreso y marca de agua.
    3. Calcula el filtro de encuadre 9:16 (smart_crop, blur_bg, split_screen o center_crop).
    4. Renderiza el MP4 final con FFmpeg + libass + normalización de audio.

    `on_progress(etapa, fracción)` informa de 'transcribe', 'framing' y 'render'. Si lanza una
    excepción (p. ej. para cancelar), FFmpeg se detiene y el archivo parcial se elimina.
    """
    report = on_progress or (lambda stage, fraction: None)
    work_dir = project_root / "work"
    presets_path = project_root / "presets.yaml"
    fonts_dir = project_root / "assets" / "fonts"
    work_dir.mkdir(parents=True, exist_ok=True)
    config.output_video.parent.mkdir(parents=True, exist_ok=True)

    info = get_video_info(config.input_video)
    start_sec = max(0.0, config.start_time)
    end_sec = min(info.duration, config.end_time) if config.end_time is not None else info.duration
    if end_sec <= start_sec:
        raise ValueError(f"El tiempo final ({end_sec}s) debe ser mayor al inicial ({start_sec}s).")

    clip_duration = round(end_sec - start_sec, 3)

    # 1. Transcripción
    if transcript is None:
        transcript = transcribe_video(
            video_path=config.input_video,
            work_dir=work_dir,
            model_size=config.whisper_model,
            language=config.language,
            start_sec=start_sec,
            end_sec=end_sec,
            on_progress=lambda f: report("transcribe", f),
        )
        # Si transcribe_video transcribió solo el segmento, sus palabras ya tienen offset sumado
        words = transcript.get_words_in_range(start_sec, end_sec)
    else:
        words = transcript.get_words_in_range(start_sec, end_sec)
    words = apply_corrections(words, load_corrections(project_root / "corrections.yaml"))

    console.print(f"[cyan]📝 Palabras detectadas en el clip ({clip_duration:.1f}s):[/cyan] {len(words)}")

    # 2. Cargar preset y generar archivo .ass
    presets = load_style_presets(presets_path)
    preset = presets.get(config.style_name)
    if preset is None:
        console.print(
            f"[yellow]⚠ Estilo '{config.style_name}' no encontrado, usando 'hormozi'.[/yellow]"
        )
        preset = presets["hormozi"]

    ass_path = work_dir / f"{config.output_video.stem}.ass"
    generate_ass_file(
        words=words,
        output_ass_path=ass_path,
        preset=preset,
        clip_duration=clip_duration,
        hook_text=config.hook_text,
        hook_duration=config.hook_duration,
        watermark_text=config.watermark_text,
        progress_bar=config.progress_bar,
        progress_bar_color=config.progress_bar_color,
        play_res_x=config.target_width,
        play_res_y=config.target_height,
    )

    # 3. Construir grafo de filtros (encuadre + subtítulos ASS)
    report("framing", None)
    framing_graph = build_framing_filter(
        video_path=config.input_video,
        mode=config.framing_mode,
        start_sec=start_sec,
        end_sec=end_sec,
        target_w=config.target_width,
        target_h=config.target_height,
        layout=config.layout,
    )

    esc_ass = _escape_ffmpeg_filter_path(ass_path)
    esc_fonts = _escape_ffmpeg_filter_path(fonts_dir)
    ass_filter = f"ass=filename='{esc_ass}':fontsdir='{esc_fonts}'"
    full_filter_complex = f"{framing_graph};[v_framed]{ass_filter}[v_out]"

    # 4. Construir comando FFmpeg
    cmd = [
        "ffmpeg",
        "-y",
        "-nostats",
        "-progress",
        "pipe:1",
        "-ss",
        f"{start_sec:.3f}",
        "-to",
        f"{end_sec:.3f}",
        "-i",
        str(config.input_video),
        "-filter_complex",
        full_filter_complex,
        "-map",
        "[v_out]",
        "-map",
        "0:a?",
        "-c:v",
        "libx264",
        "-preset",
        "fast",
        "-crf",
        "20",
        "-pix_fmt",
        "yuv420p",
    ]

    if config.normalize_audio:
        cmd += ["-af", "loudnorm=I=-16:TP=-1.5:LRA=11"]

    cmd += [
        "-c:a",
        "aac",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        str(config.output_video),
    ]

    console.print(
        f"[yellow]🎬 Renderizando clip {config.target_width}x{config.target_height} "
        f"({config.framing_mode.value}, estilo '{preset.name}')...[/yellow]"
    )
    report("render", 0.0)
    # stderr va a un archivo temporal para que no bloquee mientras leemos el progreso por stdout
    with tempfile.TemporaryFile(mode="w+", encoding="utf-8", errors="replace") as err_log:
        proc = subprocess.Popen(cmd, stdout=subprocess.PIPE, stderr=err_log, text=True)
        try:
            assert proc.stdout is not None
            for line in proc.stdout:
                key, _, value = line.strip().partition("=")
                if key == "out_time_us" and value.isdigit():
                    report("render", min(1.0, int(value) / 1e6 / clip_duration))
            proc.wait()
        except BaseException:
            proc.kill()
            proc.wait()
            config.output_video.unlink(missing_ok=True)
            raise
        if proc.returncode != 0:
            err_log.seek(0)
            console.print("[red]✗ Error en FFmpeg durante el renderizado:[/red]")
            console.print(err_log.read()[-1500:])
            raise RuntimeError("Fallo al renderizar el clip con FFmpeg.")
    report("render", 1.0)

    console.print(f"[bold green]✅ Clip creado con éxito:[/bold green] {config.output_video}")
    return config.output_video
