from __future__ import annotations

import unittest

from clipper.highlights import find_best_highlights
from clipper.models import SegmentItem, TranscriptResult


class TestHighlights(unittest.TestCase):
    def _make_transcript(self, lang: str, texts: list[str], seg_dur: float = 10.0) -> TranscriptResult:
        segs = [
            SegmentItem(id=i, start=i * seg_dur, end=(i + 1) * seg_dur, text=txt)
            for i, txt in enumerate(texts)
        ]
        return TranscriptResult(
            video_path="demo.mp4",
            language=lang,
            duration=len(texts) * seg_dur,
            segments=segs,
        )

    def test_english_highlights_score_hooks_and_questions(self) -> None:
        tr = self._make_transcript(
            "en",
            [
                "Today we are setting up our microphones and checking the room lighting before recording.",
                "Let us check the cables and adjust the desk height slowly so everything looks neat.",
                "The biggest mistake creators make? Spending 3 hours editing one clip when local GPU AI runs 8 times faster!",
                "Zero cloud fees, 100% private, and here is the secret step nobody tells you about.",
                "Thanks for watching this test clip and see you next week in the studio.",
                "Remember to turn off the studio lights after packing up the tripod and stands.",
                "That concludes our audio test for the afternoon session.",
            ],
        )
        found = find_best_highlights(tr, count=2, min_duration=18.0, max_duration=35.0)
        self.assertGreaterEqual(len(found), 1)
        best = max(found, key=lambda h: h.score)
        self.assertIn("mistake", best.preview_text.lower())
        self.assertTrue(any("Palabras clave" in r for r in best.reasons))

    def test_spanish_phrase_hook_matches(self) -> None:
        tr = self._make_transcript(
            "es",
            [
                "Probando el sonido de la sala antes de iniciar la charla con calma.",
                "Ajustando la cámara en el trípode para que quede centrada en el escritorio.",
                "¿Por qué nadie te cuenta el secreto real para ahorrar 3 horas cada día? Es la clave!",
                "Con GPU local procesas todo en segundos y sin pagar suscripciones caras.",
                "Cerrando la grabación de prueba de hoy con tranquilidad.",
                "Guardando los archivos en la carpeta de respaldo local.",
                "Fin de la prueba técnica del día.",
            ],
        )
        found = find_best_highlights(tr, count=2, min_duration=18.0, max_duration=35.0)
        best = max(found, key=lambda h: h.score)
        self.assertTrue(any("por qué" in r.lower() or "secreto" in r.lower() for r in best.reasons))

    def test_short_video_returns_single_full_highlight(self) -> None:
        tr = self._make_transcript("en", ["Quick 10 second clip about local AI."], seg_dur=10.0)
        found = find_best_highlights(tr, count=3, min_duration=20.0, max_duration=58.0)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0].start, 0.0)
        self.assertEqual(found[0].end, 10.0)


if __name__ == "__main__":
    unittest.main()
