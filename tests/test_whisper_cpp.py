from __future__ import annotations

import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

from clipper import whisper_cpp


class TestWhisperCppConfig(unittest.TestCase):
    def test_env_overrides_work_without_engines_yaml(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            fake_exe = Path(tmp) / "whisper-cli"
            fake_exe.write_text("", encoding="utf-8")
            with (
                mock.patch.object(whisper_cpp, "CONFIG_PATH", Path(tmp) / "missing.yaml"),
                mock.patch.dict(
                    os.environ,
                    {
                        "CLIPS_WHISPER_EXE": str(fake_exe),
                        "CLIPS_WHISPER_MODELS_DIR": tmp,
                        "CLIPS_WHISPER_GPU_NAME": "Test Vulkan GPU",
                        "CLIPS_DEFAULT_ENGINE": "gpu",
                    },
                    clear=False,
                ),
            ):
                cfg = whisper_cpp.load_config()
                self.assertIsNotNone(cfg)
                assert cfg is not None
                self.assertTrue(cfg.available)
                self.assertEqual(cfg.gpu_name, "Test Vulkan GPU")
                self.assertEqual(cfg.default_engine, "gpu")
                self.assertEqual(cfg.models_dir, Path(tmp))


if __name__ == "__main__":
    unittest.main()
