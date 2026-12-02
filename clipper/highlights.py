from __future__ import annotations

import re
from typing import List, Optional, Set

from clipper.models import HighlightCandidate, TranscriptResult

HOOK_KEYWORDS_ES: Set[str] = {
    "secreto",
    "error",
    "importante",
    "nunca",
    "siempre",
    "verdad",
    "problema",
    "solución",
    "dinero",
    "clave",
    "increíble",
    "consejo",
    "truco",
    "cómo",
    "nadie",
    "mejor",
    "peor",
    "cuidado",
    "atención",
    "ejemplo",
    "paso",
    "estrategia",
    "futuro",
    "ia",
    "inteligencia",
    "éxito",
    "fracaso",
    "aprender",
    "rápido",
    "gratis",
    "privado",
}

HOOK_KEYWORDS_EN: Set[str] = {
    "secret",
    "mistake",
    "important",
    "never",
    "always",
    "truth",
    "problem",
    "solution",
    "money",
    "key",
    "incredible",
    "insane",
    "tip",
    "trick",
    "nobody",
    "best",
    "worst",
    "stop",
    "wait",
    "example",
    "step",
    "strategy",
    "future",
    "ai",
    "gpu",
    "local",
    "private",
    "faster",
    "free",
    "zero",
    "success",
    "fail",
    "learn",
}

HOOK_PHRASES_ES = ("por qué", "nadie te cuenta", "el error", "la clave", "sin pagar")
HOOK_PHRASES_EN = ("why ", "nobody tells", "biggest mistake", "best part", "stop paying", "here is the secret")


def get_hook_keywords(language: Optional[str]) -> Set[str]:
    lang = (language or "").lower().strip()
    if lang.startswith("en"):
        return HOOK_KEYWORDS_EN
    if lang.startswith("es"):
        return HOOK_KEYWORDS_ES
    return HOOK_KEYWORDS_ES | HOOK_KEYWORDS_EN


def get_hook_phrases(language: Optional[str]) -> tuple[str, ...]:
    lang = (language or "").lower().strip()
    if lang.startswith("en"):
        return HOOK_PHRASES_EN
    if lang.startswith("es"):
        return HOOK_PHRASES_ES
    return HOOK_PHRASES_ES + HOOK_PHRASES_EN


def format_timestamp(seconds: float) -> str:
    mins = int(seconds // 60)
    secs = seconds % 60
    return f"{mins:02d}:{secs:05.2f}"


def hook_from_text(text: str, limit: int = 48) -> str:
    hook = text.strip()
    if len(hook) > limit:
        hook = hook[: limit - 3].rsplit(" ", 1)[0] + "..."
    return hook


def refine_highlight(highlight: HighlightCandidate, transcript: TranscriptResult) -> HighlightCandidate:
    """
    Rehace el hook y el texto de vista previa con una transcripción de más calidad del mismo rango
    (los momentos se eligen con una pasada rápida, cuyo texto tiene más errores).
    """
    segs = [s for s in transcript.segments if s.end > highlight.start and s.start < highlight.end and s.text.strip()]
    if not segs:
        return highlight
    full_text = " ".join(s.text.strip() for s in segs)
    return highlight.model_copy(
        update={
            "hook_suggestion": hook_from_text(segs[0].text),
            "preview_text": full_text[:180] + ("..." if len(full_text) > 180 else ""),
        }
    )


def export_readable_transcript(transcript: TranscriptResult) -> str:
    """Genera un texto legible con timestamps para revisión humana o del Agente."""
    lines = [
        f"# Transcripción: {transcript.video_path}",
        f"# Duración: {format_timestamp(transcript.duration)} ({transcript.duration:.1f}s) | Idioma: {transcript.language}",
        "",
    ]
    for seg in transcript.segments:
        ts = f"[{format_timestamp(seg.start)} -> {format_timestamp(seg.end)}]"
        lines.append(f"{ts} {seg.text}")
    return "\n".join(lines)


def find_best_highlights(
    transcript: TranscriptResult,
    count: int = 3,
    min_duration: float = 20.0,
    max_duration: float = 58.0,
) -> List[HighlightCandidate]:
    """
    Analiza la transcripción y selecciona los mejores fragmentos (sin solapamiento)
    basándose en ritmo de habla, ganchos léxicos, preguntas/exclamaciones y cierres limpios.
    """
    if not transcript.segments:
        return []

    # Si el video entero ya es corto (<= max_duration), devolvemos el video completo como clip único
    if transcript.duration <= max_duration:
        full_text = " ".join(s.text for s in transcript.segments).strip()
        first_sentence = transcript.segments[0].text.strip()[:55]
        return [
            HighlightCandidate(
                start=0.0,
                end=transcript.duration,
                duration=transcript.duration,
                score=10.0,
                hook_suggestion=first_sentence,
                preview_text=full_text[:180] + ("..." if len(full_text) > 180 else ""),
                reasons=["Video corto completo"],
            )
        ]

    candidates: List[HighlightCandidate] = []
    segs = transcript.segments
    n = len(segs)
    hook_keywords = get_hook_keywords(transcript.language)
    hook_phrases = get_hook_phrases(transcript.language)

    for i in range(n):
        start_t = segs[i].start
        combined_text_parts: List[str] = []
        word_count = 0

        for j in range(i, n):
            end_t = segs[j].end
            dur = end_t - start_t
            combined_text_parts.append(segs[j].text.strip())
            word_count += len(segs[j].words) if segs[j].words else len(segs[j].text.split())

            if dur < min_duration:
                continue
            if dur > max_duration:
                break

            full_text = " ".join(combined_text_parts)
            full_lower = full_text.lower()
            words_lower = re.findall(r"\w+", full_lower)

            score = 0.0
            reasons: List[str] = []

            # 1. Ritmo energético (palabras por segundo ideal entre 2.3 y 3.8 wps)
            wps = word_count / max(1.0, dur)
            if 2.2 <= wps <= 4.0:
                score += 3.0
                reasons.append(f"Ritmo dinámico ({wps:.1f} pal/s)")
            elif wps > 1.6:
                score += 1.5

            # 2. Presencia de preguntas o exclamaciones (alta retención)
            q_marks = full_text.count("?") + full_text.count("¿")
            ex_marks = full_text.count("!") + full_text.count("¡")
            if q_marks > 0:
                score += min(2.5, q_marks * 1.2)
                reasons.append("Incluye pregunta gancho")
            if ex_marks > 0:
                score += min(2.0, ex_marks * 1.0)
                reasons.append("Tono enfático")

            # 3. Palabras y frases clave de alto impacto (ES / EN)
            matched_kw = sorted(hook_keywords.intersection(words_lower))
            matched_phrases = [p.strip() for p in hook_phrases if p in full_lower]
            hits = len(matched_kw) + len(matched_phrases)
            if hits:
                score += min(3.5, hits * 1.1)
                preview_hits = (matched_kw + matched_phrases)[:3]
                reasons.append(f"Palabras clave ({', '.join(preview_hits)})")

            # 4. Números o listas en el segmento
            if re.search(r"\b\d+\b", full_text):
                score += 1.2
                reasons.append("Datos / números concretos")

            # 5. Preferencia por duración ideal de Shorts/Reels (28s - 48s)
            if 28.0 <= dur <= 48.0:
                score += 1.5

            # 6. Bonus si empieza después de una pausa clara y termina en punto
            if segs[j].text.strip().endswith((".", "!", "?")):
                score += 1.0

            hook_idea = hook_from_text(segs[i].text)

            candidates.append(
                HighlightCandidate(
                    start=round(start_t, 2),
                    end=round(end_t, 2),
                    duration=round(dur, 2),
                    score=round(score, 2),
                    hook_suggestion=hook_idea,
                    preview_text=full_text[:180] + ("..." if len(full_text) > 180 else ""),
                    reasons=reasons or ["Segmento fluido"],
                )
            )

    # Ordenar por puntuación de mayor a menor y filtrar solapamientos
    candidates.sort(key=lambda c: c.score, reverse=True)
    selected: List[HighlightCandidate] = []
    for cand in candidates:
        overlaps = any(
            not (cand.end <= sel.start + 3.0 or cand.start >= sel.end - 3.0)
            for sel in selected
        )
        if not overlaps:
            selected.append(cand)
        if len(selected) >= count:
            break

    # Devolver ordenados cronológicamente
    selected.sort(key=lambda c: c.start)
    return selected
