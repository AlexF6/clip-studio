#!/usr/bin/env python3
from __future__ import annotations

from pathlib import Path
from typing import Optional

import typer
from rich.console import Console
from rich.table import Table

from clipper.highlights import (
    export_readable_transcript,
    find_best_highlights,
    format_timestamp,
    refine_highlight,
)
from clipper.models import ASPECT_SIZES, ClipConfig, FramingMode, LayoutParams, Rect
from clipper.renderer import render_clip
from clipper.subtitles import load_style_presets
from clipper.transcriber import transcribe_video

app = typer.Typer(
    name="clip",
    help="Estudio programático de clips verticales (9:16) con subtítulos dinámicos y seguimiento de rostro.",
    add_completion=False,
)
console = Console()
PROJECT_ROOT = Path(__file__).resolve().parent


def parse_time(value: Optional[str]) -> Optional[float]:
    """Convierte 'MM:SS', 'HH:MM:SS' o segundos en float."""
    if value is None or value.strip() == "":
        return None
    val = value.strip()
    if ":" not in val:
        return float(val)
    parts = [float(p) for p in val.split(":")]
    if len(parts) == 2:
        return parts[0] * 60.0 + parts[1]
    if len(parts) == 3:
        return parts[0] * 3600.0 + parts[1] * 60.0 + parts[2]
    raise typer.BadParameter(f"Formato de tiempo inválido: {value}")


def parse_rect(value: Optional[str]) -> Optional[Rect]:
    """Convierte 'x,y,w,h' (fracciones 0..1 del video original) en Rect."""
    if not value:
        return None
    try:
        x, y, w, h = (float(v) for v in value.split(","))
    except ValueError:
        raise typer.BadParameter(f"Región inválida '{value}': usa x,y,ancho,alto entre 0 y 1")
    return Rect(x=x, y=y, w=w, h=h)


def aspect_size(aspect: str) -> tuple[int, int]:
    if aspect not in ASPECT_SIZES:
        raise typer.BadParameter(f"Formato '{aspect}' no válido: usa {', '.join(ASPECT_SIZES)}")
    return ASPECT_SIZES[aspect]


@app.command("make")
def make_command(
    video: Path = typer.Argument(..., exists=True, help="Ruta al video de entrada"),
    output: Optional[Path] = typer.Option(None, "--output", "-o", help="Ruta del clip MP4 de salida"),
    start: str = typer.Option("0", "--start", "-s", help="Tiempo inicial (ej. '01:15' o '75')"),
    end: Optional[str] = typer.Option(None, "--end", "-e", help="Tiempo final (ej. '01:55' o '115')"),
    mode: FramingMode = typer.Option(
        FramingMode.SMART_CROP,
        "--mode",
        "-m",
        help="Encuadre: smart_crop, blur_bg, split_screen, center_crop, manual_crop, fit_color, stack, pip",
    ),
    style: str = typer.Option(
        "hormozi",
        "--style",
        help="Estilo de subtítulos definido en presets.yaml (hormozi, tiktok, minimal)",
    ),
    aspect: str = typer.Option("9:16", "--aspect", "-a", help="Formato de salida: 9:16, 4:5 o 1:1"),
    region_a: Optional[str] = typer.Option(
        None,
        "--region-a",
        help="x,y,ancho,alto (0..1). manual_crop: ventana · fit_color: zona visible · stack: arriba · pip: cámara",
    ),
    region_b: Optional[str] = typer.Option(None, "--region-b", help="x,y,ancho,alto (0..1). stack: abajo · pip: fondo"),
    split: float = typer.Option(0.4, "--split", help="stack: fracción de altura de la zona superior"),
    pip_corner: str = typer.Option("tr", "--pip-corner", help="pip: esquina de la cámara (tl, tr, bl, br)"),
    pip_shape: str = typer.Option("circle", "--pip-shape", help="pip: forma de la cámara (circle, square)"),
    bg_color: str = typer.Option("#101010", "--bg-color", help="Color de fondo para fit_color y stack"),
    hook: Optional[str] = typer.Option(
        None,
        "--hook",
        help="Título o gancho superior fijo (ej. 'EL SECRETO QUE NADIE TE CUENTA')",
    ),
    hook_duration: Optional[float] = typer.Option(
        None,
        "--hook-duration",
        help="Segundos que dura el hook en pantalla (por defecto todo el clip)",
    ),
    watermark: Optional[str] = typer.Option(
        None,
        "--watermark",
        "-w",
        help="Marca de agua o usuario (ej. '@tu_canal')",
    ),
    progress_bar: bool = typer.Option(
        True,
        "--progress-bar/--no-progress-bar",
        help="Mostrar barra de progreso animada en la parte superior",
    ),
    model: str = typer.Option(
        "small",
        "--model",
        help="Modelo de Faster-Whisper (tiny, base, small, medium, large-v3)",
    ),
    language: Optional[str] = typer.Option(
        "es",
        "--lang",
        help="Código de idioma ('es', 'en', o vacío para autodetección)",
    ),
) -> None:
    """Crea un clip vertical 9:16 con subtítulos palabra por palabra y formato personalizado."""
    start_sec = parse_time(start) or 0.0
    end_sec = parse_time(end)

    if output is None:
        end_tag = f"{int(end_sec)}" if end_sec is not None else "end"
        out_name = f"{video.stem}_{int(start_sec)}s_{end_tag}s_{mode.value}_{style}.mp4"
        output = PROJECT_ROOT / "output" / out_name

    target_w, target_h = aspect_size(aspect)
    cfg = ClipConfig(
        target_width=target_w,
        target_height=target_h,
        layout=LayoutParams(
            region_a=parse_rect(region_a),
            region_b=parse_rect(region_b),
            split=split,
            pip_corner=pip_corner,
            pip_shape=pip_shape,
            bg_color=bg_color,
        ),
        input_video=video,
        output_video=output,
        start_time=start_sec,
        end_time=end_sec,
        framing_mode=mode,
        style_name=style,
        hook_text=hook,
        hook_duration=hook_duration,
        watermark_text=watermark,
        progress_bar=progress_bar,
        whisper_model=model,
        language=language if language else None,
    )
    render_clip(cfg, project_root=PROJECT_ROOT)


@app.command("auto")
def auto_command(
    video: Path = typer.Argument(..., exists=True, help="Ruta al video largo de entrada"),
    count: int = typer.Option(3, "--count", "-n", help="Cantidad de clips a extraer"),
    min_duration: float = typer.Option(20.0, "--min-dur", help="Duración mínima por clip (s)"),
    max_duration: float = typer.Option(58.0, "--max-dur", help="Duración máxima por clip (s)"),
    mode: FramingMode = typer.Option(
        FramingMode.SMART_CROP,
        "--mode",
        "-m",
        help="Modo de encuadre 9:16: smart_crop, blur_bg, split_screen, center_crop",
    ),
    style: str = typer.Option("hormozi", "--style", help="Estilo de subtítulos"),
    auto_hook: bool = typer.Option(
        True,
        "--auto-hook/--no-auto-hook",
        help="Colocar automáticamente la primera frase como Hook superior",
    ),
    watermark: Optional[str] = typer.Option(None, "--watermark", "-w", help="Marca de agua"),
    progress_bar: bool = typer.Option(True, "--progress-bar/--no-progress-bar"),
    model: str = typer.Option("small", "--model", help="Modelo de Faster-Whisper para los subtítulos"),
    scan_model: str = typer.Option(
        "tiny",
        "--scan-model",
        help="Modelo de la pasada rápida para elegir momentos (usa el mismo que --model para una sola pasada)",
    ),
    language: Optional[str] = typer.Option("es", "--lang", help="Idioma del video"),
    dry_run: bool = typer.Option(
        False,
        "--dry-run",
        help="Solo mostrar los momentos detectados sin renderizar los videos",
    ),
) -> None:
    """Analiza un video, detecta los mejores momentos y genera N clips automáticamente."""
    work_dir = PROJECT_ROOT / "work"
    lang = language if language else None
    two_pass = scan_model != model
    # Pasada 1: transcripción rápida del video completo solo para elegir momentos
    transcript = transcribe_video(
        video_path=video,
        work_dir=work_dir,
        model_size=scan_model if two_pass else model,
        language=lang,
        fast=two_pass,
    )

    highlights = find_best_highlights(
        transcript=transcript,
        count=count,
        min_duration=min_duration,
        max_duration=max_duration,
    )

    if not highlights:
        console.print("[red]No se encontraron segmentos con voz suficientes.[/red]")
        raise typer.Exit(1)

    # Pasada 2: solo los fragmentos elegidos se transcriben con calidad (el render reutiliza esa caché)
    clip_transcripts = {}
    if two_pass:
        console.print(f"[cyan]🎙️ Transcribiendo con calidad ('{model}') solo los {len(highlights)} momentos elegidos...[/cyan]")
        refined = []
        for h in highlights:
            clip_tr = transcribe_video(video, work_dir, model_size=model, language=lang, start_sec=h.start, end_sec=h.end)
            clip_transcripts[(h.start, h.end)] = clip_tr
            refined.append(refine_highlight(h, clip_tr))
        highlights = refined

    table = Table(title=f"🔥 Mejores Momentos Detectados ({len(highlights)})")
    table.add_column("#", justify="right", style="cyan")
    table.add_column("Inicio -> Fin", style="yellow")
    table.add_column("Duración", justify="right")
    table.add_column("Score", justify="right", style="green")
    table.add_column("Hook Sugerido", style="bold white")
    table.add_column("Motivos", style="magenta")

    for idx, h in enumerate(highlights, start=1):
        table.add_row(
            str(idx),
            f"{format_timestamp(h.start)} -> {format_timestamp(h.end)}",
            f"{h.duration:.1f}s",
            f"{h.score:.1f}",
            h.hook_suggestion,
            ", ".join(h.reasons),
        )
    console.print(table)

    if dry_run:
        return

    for idx, h in enumerate(highlights, start=1):
        out_path = (
            PROJECT_ROOT
            / "output"
            / f"{video.stem}_clip{idx:02d}_{int(h.start)}s_{int(h.end)}s_{mode.value}.mp4"
        )
        console.print(f"\n[bold cyan]=== Procesando Clip {idx}/{len(highlights)} ===[/bold cyan]")
        cfg = ClipConfig(
            input_video=video,
            output_video=out_path,
            start_time=h.start,
            end_time=h.end,
            framing_mode=mode,
            style_name=style,
            hook_text=h.hook_suggestion.upper() if auto_hook else None,
            hook_duration=5.0 if auto_hook else None,
            watermark_text=watermark,
            progress_bar=progress_bar,
            whisper_model=model,
            language=language if language else None,
        )
        render_clip(cfg, project_root=PROJECT_ROOT, transcript=clip_transcripts.get((h.start, h.end), transcript))


@app.command("transcribe")
def transcribe_command(
    video: Path = typer.Argument(..., exists=True, help="Ruta al video"),
    model: str = typer.Option("small", "--model", help="Modelo de Faster-Whisper"),
    language: Optional[str] = typer.Option("es", "--lang", help="Idioma del video"),
    save_txt: Optional[Path] = typer.Option(
        None, "--out", "-o", help="Guardar transcripción legible en un archivo .txt"
    ),
) -> None:
    """Transcribe un video y muestra el guion con marcas de tiempo para elegir cortes."""
    work_dir = PROJECT_ROOT / "work"
    transcript = transcribe_video(
        video_path=video,
        work_dir=work_dir,
        model_size=model,
        language=language if language else None,
    )
    readable = export_readable_transcript(transcript)
    console.print(readable)
    if save_txt is None:
        save_txt = work_dir / f"{video.stem}_guion.txt"
    save_txt.write_text(readable, encoding="utf-8")
    console.print(f"\n[green]✓ Guion con tiempos guardado en:[/green] {save_txt}")


@app.command("presets")
def presets_command() -> None:
    """Muestra los estilos de subtítulos disponibles en presets.yaml."""
    presets = load_style_presets(PROJECT_ROOT / "presets.yaml")
    table = Table(title="🎨 Estilos de Subtítulos Disponibles (presets.yaml)")
    table.add_column("Estilo", style="bold cyan")
    table.add_column("Fuente / Tamaño")
    table.add_column("Color Activo", style="yellow")
    table.add_column("Palabras/Bloque", justify="center")
    table.add_column("Descripción")

    for name, p in presets.items():
        table.add_row(
            name,
            f"{p.font_name} ({p.font_size}px)",
            p.highlight_color,
            str(p.max_words_per_chunk),
            p.description,
        )
    console.print(table)


def _open_browser(url: str) -> None:
    """Abre la URL; en WSL usa el navegador de Windows (gio falla con HEAD → 405)."""
    import platform
    import shutil
    import subprocess
    import webbrowser

    if "microsoft" in platform.uname().release.lower() and shutil.which("explorer.exe"):
        subprocess.Popen(["explorer.exe", url], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        webbrowser.open(url)


@app.command("gui")
def gui_command(
    host: str = typer.Option("127.0.0.1", "--host", help="Interfaz de red donde escuchar"),
    port: int = typer.Option(8765, "--port", "-p", help="Puerto del servidor web"),
    open_browser: bool = typer.Option(True, "--open/--no-open", help="Abrir el navegador al iniciar"),
) -> None:
    """Abre la interfaz gráfica (Clips Studio) en el navegador."""
    import threading
    import webbrowser

    import uvicorn

    url = f"http://{host}:{port}"
    console.print(f"[bold green]🎬 Clips Studio en[/bold green] {url}  [dim](Ctrl+C para salir)[/dim]")
    if open_browser:
        threading.Timer(1.0, lambda: _open_browser(url)).start()
    uvicorn.run("gui.server:app", host=host, port=port, log_level="warning")


if __name__ == "__main__":
    app()
