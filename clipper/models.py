from __future__ import annotations

from enum import Enum
from pathlib import Path
from typing import List, Optional
from pydantic import BaseModel, Field


class FramingMode(str, Enum):
    SMART_CROP = "smart_crop"
    BLUR_BG = "blur_bg"
    SPLIT_SCREEN = "split_screen"
    CENTER_CROP = "center_crop"
    MANUAL_CROP = "manual_crop"  # ventana elegida a mano sobre el video original
    FIT_COLOR = "fit_color"  # video completo sobre fondo de color sólido
    STACK = "stack"  # dos zonas del original apiladas (p. ej. cámara arriba, pantalla abajo)
    PIP = "pip"  # imagen en imagen: fondo a pantalla completa + cámara flotante


ASPECT_SIZES = {"9:16": (1080, 1920), "4:5": (1080, 1350), "1:1": (1080, 1080)}


class Rect(BaseModel):
    """Región del video original en coordenadas normalizadas (0..1)."""

    x: float = 0.0
    y: float = 0.0
    w: float = 1.0
    h: float = 1.0


class LayoutParams(BaseModel):
    """
    Parámetros de las distribuciones avanzadas. El significado de cada región depende del modo:
    - manual_crop: region_a = ventana de recorte.
    - fit_color:   region_a = parte del original a mostrar (por defecto todo).
    - stack:       region_a = zona superior, region_b = zona inferior.
    - pip:         region_a = cámara flotante, region_b = fondo.
    """

    region_a: Optional[Rect] = None
    region_b: Optional[Rect] = None
    fit_a: str = "cover"  # "cover" (rellenar recortando) | "fit" (encajar entero)
    fit_b: str = "fit"
    split: float = 0.4  # stack: fracción de la altura para la zona superior
    pip_size: float = 0.36  # pip: ancho de la cámara respecto al ancho final
    pip_corner: str = "tr"  # tl | tr | bl | br
    pip_shape: str = "circle"  # circle | square
    bg_color: str = "#101010"


class WordItem(BaseModel):
    word: str
    start: float
    end: float
    probability: float = 1.0


class SegmentItem(BaseModel):
    id: int
    start: float
    end: float
    text: str
    words: List[WordItem] = Field(default_factory=list)


class TranscriptResult(BaseModel):
    video_path: str
    language: str
    duration: float
    segments: List[SegmentItem] = Field(default_factory=list)

    def get_words_in_range(self, start_sec: float, end_sec: float) -> List[WordItem]:
        """Devuelve todas las palabras dentro del rango [start_sec, end_sec] con timestamps relativos a 0."""
        extracted: List[WordItem] = []
        for seg in self.segments:
            if seg.end < start_sec or seg.start > end_sec:
                continue
            if seg.words:
                for w in seg.words:
                    if w.end > start_sec and w.start < end_sec:
                        rel_start = max(0.0, w.start - start_sec)
                        rel_end = max(rel_start + 0.05, min(end_sec - start_sec, w.end - start_sec))
                        extracted.append(
                            WordItem(
                                word=w.word.strip(),
                                start=round(rel_start, 3),
                                end=round(rel_end, 3),
                                probability=w.probability,
                            )
                        )
            else:
                # Fallback si el segmento no tiene desglose por palabra
                tokens = seg.text.strip().split()
                if not tokens:
                    continue
                seg_s = max(start_sec, seg.start)
                seg_e = min(end_sec, seg.end)
                dur = max(0.1, seg_e - seg_s)
                step = dur / len(tokens)
                for idx, tok in enumerate(tokens):
                    w_s = (seg_s - start_sec) + idx * step
                    w_e = w_s + step
                    extracted.append(
                        WordItem(word=tok, start=round(w_s, 3), end=round(w_e, 3), probability=1.0)
                    )
        return [w for w in extracted if w.word]


class HighlightCandidate(BaseModel):
    start: float
    end: float
    duration: float
    score: float
    hook_suggestion: str
    preview_text: str
    reasons: List[str] = Field(default_factory=list)


class StylePreset(BaseModel):
    name: str
    description: str = ""
    font_name: str = "DejaVu Sans"
    font_size: int = 80
    bold: bool = True
    uppercase: bool = True
    primary_color: str = "#FFFFFF"
    highlight_color: str = "#FFE600"
    secondary_highlight_color: str = "#00FF66"
    outline_color: str = "#000000"
    back_color: str = "#80000000"
    outline_width: int = 6
    shadow_depth: int = 3
    margin_v: int = 430
    alignment: int = 2
    max_words_per_chunk: int = 3
    max_chars_per_chunk: int = 20
    pop_scale: int = 115


class ClipConfig(BaseModel):
    input_video: Path
    output_video: Path
    start_time: float = 0.0
    end_time: Optional[float] = None
    framing_mode: FramingMode = FramingMode.SMART_CROP
    style_name: str = "hormozi"
    hook_text: Optional[str] = None
    hook_duration: Optional[float] = None  # None = todo el clip
    watermark_text: Optional[str] = None
    progress_bar: bool = True
    progress_bar_color: str = "#FFE600"
    whisper_model: str = "small"
    language: Optional[str] = "es"
    normalize_audio: bool = True
    target_width: int = 1080
    target_height: int = 1920
    layout: LayoutParams = Field(default_factory=LayoutParams)
