from __future__ import annotations

import tempfile
import unittest
from pathlib import Path

from clipper.corrections import apply_corrections, load_corrections, save_corrections
from clipper.models import WordItem


class TestCorrections(unittest.TestCase):
    def test_phrase_merge_and_filler_removal_preserve_timing_and_punctuation(self) -> None:
        words = [
            WordItem(word="Eh,", start=0.0, end=0.2),
            WordItem(word="usa", start=0.25, end=0.5),
            WordItem(word="chat", start=0.55, end=0.8),
            WordItem(word="gpt!", start=0.82, end=1.1),
        ]
        rules = {"eh": "", "chat gpt": "ChatGPT"}
        fixed = apply_corrections(words, rules)
        self.assertEqual([w.word for w in fixed], ["usa", "ChatGPT!"])
        self.assertEqual(fixed[1].start, 0.55)
        self.assertEqual(fixed[1].end, 1.1)

    def test_save_and_load_roundtrip(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "corrections.yaml"
            save_corrections(path, {"whisper": "Whisper.cpp", "mmm": ""})
            loaded = load_corrections(path)
            self.assertEqual(loaded, {"whisper": "Whisper.cpp", "mmm": ""})


if __name__ == "__main__":
    unittest.main()
