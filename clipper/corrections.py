from __future__ import annotations

import re
from pathlib import Path
from typing import Dict, List, Tuple

import yaml

from clipper.models import WordItem


def _norm(token: str) -> str:
    """Normaliza una palabra para comparar: minúsculas y sin signos de puntuación."""
    return re.sub(r"[^\w]+", "", token, flags=re.UNICODE).lower()


def load_corrections(path: Path) -> Dict[str, str]:
    """Lee corrections.yaml ({corrections: {'chat gpt': 'ChatGPT', 'eh': ''}})."""
    if not path.exists():
        return {}
    data = yaml.safe_load(path.read_text(encoding="utf-8")) or {}
    rules = data.get("corrections", {}) if isinstance(data, dict) else {}
    return {str(k).strip(): ("" if v is None else str(v).strip()) for k, v in rules.items() if str(k).strip()}


def save_corrections(path: Path, rules: Dict[str, str]) -> None:
    path.write_text(
        "# Correcciones automáticas de subtítulos (se aplican a la vista previa y al render).\n"
        "# Un reemplazo vacío elimina la palabra (útil para muletillas).\n"
        + yaml.safe_dump({"corrections": rules}, allow_unicode=True, sort_keys=True),
        encoding="utf-8",
    )


def apply_corrections(words: List[WordItem], rules: Dict[str, str]) -> List[WordItem]:
    """
    Reemplaza palabras o frases completas conservando los tiempos:
    - 'chat gpt' -> 'ChatGPT' fusiona dos palabras en una (inicio de la 1ª, fin de la 2ª).
    - 'eh' -> '' elimina la palabra del subtítulo.
    Se respeta la puntuación original del principio y del final del fragmento.
    """
    if not rules or not words:
        return list(words)

    compiled: List[Tuple[List[str], List[str]]] = []
    for src, dst in rules.items():
        key = [k for k in (_norm(t) for t in src.split()) if k]
        if key:
            compiled.append((key, dst.split()))
    compiled.sort(key=lambda r: len(r[0]), reverse=True)  # frases largas primero

    norms = [_norm(w.word) for w in words]
    out: List[WordItem] = []
    i = 0
    while i < len(words):
        for key, dst in compiled:
            n = len(key)
            if norms[i : i + n] != key:
                continue
            first, last = words[i], words[i + n - 1]
            lead = re.match(r"^\W*", first.word).group(0)
            trail = re.search(r"\W*$", last.word).group(0)
            prob = min(w.probability for w in words[i : i + n])
            step = (last.end - first.start) / max(1, len(dst))
            for k, tok in enumerate(dst):
                text = (lead if k == 0 else "") + tok + (trail if k == len(dst) - 1 else "")
                out.append(
                    WordItem(
                        word=text,
                        start=round(first.start + k * step, 3),
                        end=round(first.start + (k + 1) * step, 3),
                        probability=prob,
                    )
                )
            i += n
            break
        else:
            out.append(words[i])
            i += 1
    return out
