from __future__ import annotations

import re
from pathlib import Path
from typing import Dict, List, Optional
import yaml

from clipper.models import StylePreset, WordItem


def hex_to_ass_color(hex_color: str, include_alpha: bool = False) -> str:
    """
    Convierte #RRGGBB o #AARRGGBB al formato ASS &HBBGGRR& o &HAABBGGRR&.
    En ASS: Alpha 00 es opaco y FF es transparente.
    """
    clean = hex_color.strip().lstrip("#")
    if len(clean) == 6:
        r, g, b = clean[0:2], clean[2:4], clean[4:6]
        if include_alpha:
            return f"&H00{b}{g}{r}&".upper()
        return f"&H{b}{g}{r}&".upper()
    elif len(clean) == 8:
        a, r, g, b = clean[0:2], clean[2:4], clean[4:6], clean[6:8]
        return f"&H{a}{b}{g}{r}&".upper()
    return "&H00FFFFFF&"


def format_ass_time(seconds: float) -> str:
    """Convierte segundos al formato ASS H:MM:SS.cc (centésimas)."""
    seconds = max(0.0, seconds)
    hours = int(seconds // 3600)
    minutes = int((seconds % 3600) // 60)
    secs = int(seconds % 60)
    centis = int(round((seconds - int(seconds)) * 100))
    if centis >= 100:
        secs += 1
        centis -= 100
    if secs >= 60:
        minutes += 1
        secs -= 60
    return f"{hours}:{minutes:02d}:{secs:02d}.{centis:02d}"


def load_style_presets(presets_path: Path) -> Dict[str, StylePreset]:
    if not presets_path.exists():
        return {"hormozi": StylePreset(name="hormozi")}
    raw = yaml.safe_load(presets_path.read_text(encoding="utf-8")) or {}
    presets_dict = raw.get("presets", {})
    loaded: Dict[str, StylePreset] = {}
    for name, cfg in presets_dict.items():
        loaded[name] = StylePreset(name=name, **cfg)
    return loaded


def _escape_ass_text(text: str) -> str:
    return text.replace("\\", r"\\").replace("{", r"\{").replace("}", r"\}")


def _group_words_into_chunks(
    words: List[WordItem],
    max_words: int = 3,
    max_chars: int = 20,
    pause_threshold: float = 0.42,
) -> List[List[WordItem]]:
    """Agrupa palabras en bloques cortos respetando pausas y signos de puntuación."""
    chunks: List[List[WordItem]] = []
    current_chunk: List[WordItem] = []
    current_chars = 0

    for w in words:
        w_len = len(w.word)
        if current_chunk:
            gap = w.start - current_chunk[-1].end
            prev_ends_sentence = current_chunk[-1].word.endswith((".", "!", "?", ":", ";"))
            exceeds_words = len(current_chunk) >= max_words
            exceeds_chars = (current_chars + 1 + w_len) > max_chars

            if gap > pause_threshold or prev_ends_sentence or exceeds_words or exceeds_chars:
                chunks.append(current_chunk)
                current_chunk = []
                current_chars = 0

        current_chunk.append(w)
        current_chars += w_len + (1 if current_chars > 0 else 0)

    if current_chunk:
        chunks.append(current_chunk)

    return chunks


POWER_WORDS_ES = {
    "nunca",
    "siempre",
    "secreto",
    "error",
    "dinero",
    "gratis",
    "importante",
    "increíble",
    "mejor",
    "peor",
    "clave",
    "éxito",
    "100",
    "millones",
    "cero",
    "rápido",
    "privado",
    "local",
}

POWER_WORDS_EN = {
    "never",
    "always",
    "secret",
    "mistake",
    "money",
    "free",
    "important",
    "incredible",
    "insane",
    "best",
    "worst",
    "key",
    "success",
    "million",
    "millions",
    "zero",
    "faster",
    "private",
    "local",
    "stop",
    "gpu",
    "ai",
}

POWER_WORDS = POWER_WORDS_ES | POWER_WORDS_EN


def _is_power_word(word: str) -> bool:
    """Determina si una palabra debe usar el color de acento secundario (números, signos de exclamación/pregunta o énfasis ES/EN)."""
    if any(ch in word for ch in ("!", "?", "$", "%")) or any(ch.isdigit() for ch in word):
        return True
    clean = re.sub(r"\W+", "", word).lower()
    return clean in POWER_WORDS


def generate_ass_file(
    words: List[WordItem],
    output_ass_path: Path,
    preset: StylePreset,
    clip_duration: float,
    hook_text: Optional[str] = None,
    hook_duration: Optional[float] = None,
    watermark_text: Optional[str] = None,
    progress_bar: bool = True,
    progress_bar_color: str = "#FFE600",
    play_res_x: int = 1080,
    play_res_y: int = 1920,
) -> Path:
    """
    Genera un archivo .ass completo con:
    - Subtítulos dinámicos palabra por palabra (resaltado activo sin parpadeos)
    - Banner de Hook superior opcional
    - Barra de progreso superior animada opcional
    - Marca de agua opcional
    """
    primary_ass = hex_to_ass_color(preset.primary_color, include_alpha=True)
    highlight_c = hex_to_ass_color(preset.highlight_color, include_alpha=False)
    secondary_c = hex_to_ass_color(preset.secondary_highlight_color, include_alpha=False)
    primary_c = hex_to_ass_color(preset.primary_color, include_alpha=False)
    outline_ass = hex_to_ass_color(preset.outline_color, include_alpha=True)
    back_ass = hex_to_ass_color(preset.back_color, include_alpha=True)
    bold_flag = -1 if preset.bold else 0
    # Los márgenes de los presets están pensados para 1920 px de alto; en 4:5 o 1:1 se escalan
    vs = play_res_y / 1920.0
    margin_v = int(round(preset.margin_v * vs))
    hook_margin = int(round(210 * vs))
    wm_margin = int(round(160 * vs))

    header = f"""[Script Info]
Title: Dynamic Clip Subtitles
ScriptType: v4.00+
WrapStyle: 0
ScaledBorderAndShadow: yes
YCbCr Matrix: TV.709
PlayResX: {play_res_x}
PlayResY: {play_res_y}

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: MainSub,{preset.font_name},{preset.font_size},{primary_ass},{primary_ass},{outline_ass},{back_ass},{bold_flag},0,0,0,100,100,1,0,1,{preset.outline_width},{preset.shadow_depth},{preset.alignment},60,60,{margin_v},1
Style: HookBox,{preset.font_name},56,&H00FFFFFF&,&H00FFFFFF&,&H18101010&,&H18101010&,-1,0,0,0,100,100,1,0,3,22,0,8,80,80,{hook_margin},1
Style: Watermark,{preset.font_name},38,&H60FFFFFF&,&H60FFFFFF&,&H90000000&,&H00000000&,-1,0,0,0,100,100,2,0,1,2,1,2,60,60,{wm_margin},1
Style: ProgressBar,{preset.font_name},20,{hex_to_ass_color(progress_bar_color, True)},{hex_to_ass_color(progress_bar_color, True)},&H00000000&,&H00000000&,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
"""

    events: List[str] = []

    # 1. Barra de progreso vectorial en el borde superior (Y=0..16)
    if progress_bar and clip_duration > 0.5:
        pb_steps = min(120, max(30, int(clip_duration * 15)))
        step_dur = clip_duration / pb_steps
        bar_h = 16
        for s in range(pb_steps):
            t0 = s * step_dur
            t1 = min(clip_duration, (s + 1) * step_dur)
            w_px = int(round(((s + 1) / pb_steps) * play_res_x))
            drawing = rf"{{\pos(0,0)\p1}}m 0 0 l {w_px} 0 l {w_px} {bar_h} l 0 {bar_h}{{\p0}}"
            events.append(
                f"Dialogue: 0,{format_ass_time(t0)},{format_ass_time(t1)},ProgressBar,,0,0,0,,{drawing}"
            )

    # 2. Banner de Hook superior
    if hook_text and hook_text.strip():
        h_end = min(clip_duration, hook_duration) if hook_duration else clip_duration
        clean_hook = _escape_ass_text(hook_text.strip())
        # Animación de entrada suave (fade + pop ligero)
        hook_line = rf"{{\fad(180,220)}}{clean_hook}"
        events.append(
            f"Dialogue: 1,{format_ass_time(0.0)},{format_ass_time(h_end)},HookBox,,0,0,0,,{hook_line}"
        )

    # 3. Marca de agua
    if watermark_text and watermark_text.strip():
        clean_wm = _escape_ass_text(watermark_text.strip())
        events.append(
            f"Dialogue: 1,{format_ass_time(0.0)},{format_ass_time(clip_duration)},Watermark,,0,0,0,,{clean_wm}"
        )

    # 4. Subtítulos dinámicos palabra por palabra
    chunks = _group_words_into_chunks(
        words,
        max_words=preset.max_words_per_chunk,
        max_chars=preset.max_chars_per_chunk,
    )

    for chunk_idx, chunk in enumerate(chunks):
        if not chunk:
            continue

        # Ajustar tiempos continuos dentro del bloque para que nunca parpadee entre palabras
        for idx, w in enumerate(chunk):
            w_start = w.start
            if idx < len(chunk) - 1:
                w_end = max(w.end, chunk[idx + 1].start)
            else:
                # Última palabra del bloque: mantener un poquito más si hay espacio antes del siguiente bloque
                next_chunk_start = (
                    chunks[chunk_idx + 1][0].start if chunk_idx + 1 < len(chunks) else clip_duration
                )
                w_end = min(next_chunk_start, max(w.end, w.start + 0.22) + 0.10)

            if w_end <= w_start:
                w_end = w_start + 0.12

            # Construir el texto del bloque resaltando únicamente la palabra `idx`
            rendered_tokens: List[str] = []
            for j, token_obj in enumerate(chunk):
                raw_txt = token_obj.word.upper() if preset.uppercase else token_obj.word
                esc_txt = _escape_ass_text(raw_txt)
                if j == idx:
                    active_color = secondary_c if _is_power_word(raw_txt) else highlight_c
                    # Palabra activa con cambio de color instantáneo y borde ligeramente reforzado
                    rendered_tokens.append(
                        rf"{{\1c{active_color}\bord{preset.outline_width + 1.5}}}{esc_txt}"
                        rf"{{\1c{primary_c}\bord{preset.outline_width}}}"
                    )
                else:
                    rendered_tokens.append(esc_txt)

            line_text = " ".join(rendered_tokens)
            # En la primera palabra del bloque, aplicamos un efecto pop sutil a toda la línea
            if idx == 0 and preset.pop_scale > 100:
                pop = preset.pop_scale
                prefix = rf"{{\fscx{pop}\fscy{pop}\t(0,90,\fscx100\fscy100)}}"
                line_text = prefix + line_text

            events.append(
                f"Dialogue: 2,{format_ass_time(w_start)},{format_ass_time(w_end)},MainSub,,0,0,0,,{line_text}"
            )

    output_ass_path.parent.mkdir(parents=True, exist_ok=True)
    output_ass_path.write_text(header + "\n".join(events) + "\n", encoding="utf-8")
    return output_ass_path
