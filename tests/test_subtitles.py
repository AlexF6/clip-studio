from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from clipper.models import StylePreset, WordItem
from clipper.subtitles import (
    _group_words_into_chunks,
    _is_power_word,
    format_ass_time,
    generate_ass_file,
    hex_to_ass_color,
)


class TestSubtitles(unittest.TestCase):
    def test_hex_to_ass_color_conversion(self) -> None:
        self.assertEqual(hex_to_ass_color("#FFE600"), "&H00E6FF&")
        self.assertEqual(hex_to_ass_color("#FFE600", include_alpha=True), "&H0000E6FF&")
        self.assertEqual(hex_to_ass_color("#80112233", include_alpha=True), "&H80332211&")

    def test_format_ass_time_rollover(self) -> None:
        self.assertEqual(format_ass_time(0.0), "0:00:00.00")
        self.assertEqual(format_ass_time(59.996), "0:01:00.00")
        self.assertEqual(format_ass_time(3661.25), "1:01:01.25")

    def test_power_words_bilingual_and_numeric(self) -> None:
        for w in ("secreto", "GRATIS!", "mistake", "faster", "GPU", "8x", "100%", "zero"):
            self.assertTrue(_is_power_word(w), f"Expected power word: {w}")
        for w in ("house", "ventana", "corriendo", "table"):
            self.assertFalse(_is_power_word(w), f"Did not expect power word: {w}")

    def test_group_words_respects_pause_and_punctuation(self) -> None:
        words = [
            WordItem(word="Hola.", start=0.0, end=0.3),
            WordItem(word="Esto", start=0.4, end=0.6),
            WordItem(word="funciona", start=0.65, end=0.9),
            WordItem(word="muy", start=1.5, end=1.7),  # gap > 0.42s
            WordItem(word="bien", start=1.72, end=2.0),
        ]
        chunks = _group_words_into_chunks(words, max_words=3, max_chars=24)
        self.assertEqual([[w.word for w in c] for c in chunks], [["Hola."], ["Esto", "funciona"], ["muy", "bien"]])

    def test_generate_ass_file_contains_expected_layers(self) -> None:
        words = [
            WordItem(word="Zero", start=0.0, end=0.4),
            WordItem(word="cloud", start=0.42, end=0.8),
            WordItem(word="fees!", start=0.82, end=1.2),
        ]
        preset = StylePreset(name="hormozi")
        with tempfile.TemporaryDirectory() as tmp:
            out = generate_ass_file(
                words=words,
                output_ass_path=Path(tmp) / "clip.ass",
                preset=preset,
                clip_duration=3.0,
                hook_text="LOCAL AI",
                watermark_text="@clips",
                progress_bar=True,
                play_res_x=1080,
                play_res_y=1350,
            )
            text = out.read_text(encoding="utf-8")
            self.assertIn("PlayResX: 1080", text)
            self.assertIn("PlayResY: 1350", text)
            self.assertIn("HookBox", text)
            self.assertIn("LOCAL AI", text)
            self.assertIn("@clips", text)
            self.assertIn("ProgressBar", text)
            self.assertIn("MainSub", text)


if __name__ == "__main__":
    unittest.main()
