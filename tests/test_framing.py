from __future__ import annotations

import unittest

from clipper.framing import (
    VideoInfo,
    _build_layout_filter,
    _build_piecewise_x_expr,
    _median_filter_detections,
    _smooth_camera_keyframes,
    evaluate_camera_x,
    select_active_face_index,
)
from clipper.models import FramingMode, LayoutParams, Rect


class TestFraming(unittest.TestCase):
    def test_select_active_face_prefers_speaking_face_over_slightly_larger_silent_face(self) -> None:
        # Left host is slightly larger, right host is actively speaking (higher mouth motion)
        boxes = [
            (0.18, 0.25, 0.16, 0.28),  # left
            (0.68, 0.26, 0.14, 0.25),  # right
        ]
        motions = [0.9, 11.4]
        idx = select_active_face_index(boxes, motions, last_x_norm=0.26)
        self.assertEqual(idx, 1)

    def test_select_active_face_keeps_continuity_when_both_quiet(self) -> None:
        boxes = [
            (0.18, 0.25, 0.15, 0.26),  # left (cx=0.255)
            (0.68, 0.25, 0.15, 0.26),  # right (cx=0.755)
        ]
        motions = [0.6, 0.7]
        self.assertEqual(select_active_face_index(boxes, motions, last_x_norm=0.74), 1)
        self.assertEqual(select_active_face_index(boxes, motions, last_x_norm=0.24), 0)

    def test_median_filter_rejects_single_frame_spike(self) -> None:
        raw = [(0.0, 0.25), (0.4, 0.26), (0.8, 0.92), (1.2, 0.25), (1.6, 0.24)]
        cleaned = _median_filter_detections(raw)
        self.assertAlmostEqual(cleaned[2][1], 0.26, places=3)

    def test_smooth_keyframes_ignores_jitter_within_deadband(self) -> None:
        detections = [(i * 0.4, 0.50 + (0.02 if i % 2 == 0 else -0.02)) for i in range(15)]
        kfs = _smooth_camera_keyframes(detections, crop_w=608, src_w=1920, deadband_ratio=0.08)
        self.assertEqual(len(kfs), 1)

    def test_smooth_keyframes_does_not_freeze_tail_past_16_switches(self) -> None:
        # 24 speaker switches across 48 seconds: old [:16] truncated after 32s
        detections = []
        for switch in range(24):
            x = 0.22 if switch % 2 == 0 else 0.78
            t_base = switch * 2.0
            detections.extend([(t_base, x), (t_base + 0.4, x), (t_base + 0.8, x)])
        kfs = _smooth_camera_keyframes(detections, crop_w=608, src_w=1920)
        self.assertGreater(len(kfs), 16)
        self.assertGreater(kfs[-1][0], 40.0)
        for _, x_px in kfs:
            self.assertGreaterEqual(x_px, 0)
            self.assertLessEqual(x_px, 1920 - 608)

    def test_smooth_keyframes_simplifies_instead_of_truncating_when_over_limit(self) -> None:
        detections = []
        for switch in range(40):
            x = 0.2 if switch % 2 == 0 else 0.8
            t_base = switch * 1.5
            detections.extend([(t_base, x), (t_base + 0.4, x), (t_base + 0.8, x)])
        kfs = _smooth_camera_keyframes(detections, crop_w=608, src_w=1920, max_keyframes=20)
        self.assertLessEqual(len(kfs), 20)
        # Still reaches the end of the clip
        self.assertGreater(kfs[-1][0], 50.0)

    def test_evaluate_camera_x_and_piecewise_expr_consistency(self) -> None:
        kfs = [(0.0, 100), (4.0, 900)]
        self.assertEqual(evaluate_camera_x(kfs, 0.0), 100.0)
        self.assertEqual(evaluate_camera_x(kfs, 3.0), 100.0)
        mid = evaluate_camera_x(kfs, 3.775, pan_dur=0.45)
        self.assertAlmostEqual(mid, 500.0, delta=5.0)
        self.assertEqual(evaluate_camera_x(kfs, 5.0), 900.0)

        expr = _build_piecewise_x_expr(kfs)
        self.assertEqual(expr.count("("), expr.count(")"))
        self.assertIn("if(lt(t,4.0)", expr)

    def test_layout_filters_compile_for_all_layout_modes(self) -> None:
        info = VideoInfo(width=1920, height=1080, fps=30.0, duration=30.0)
        layout = LayoutParams(
            region_a=Rect(x=0.65, y=0.1, w=0.3, h=0.5),
            region_b=Rect(x=0.0, y=0.0, w=0.65, h=1.0),
            split=0.4,
            pip_corner="tr",
            pip_shape="circle",
            bg_color="#101010",
        )
        for mode in (FramingMode.MANUAL_CROP, FramingMode.FIT_COLOR, FramingMode.STACK, FramingMode.PIP):
            graph = _build_layout_filter(mode, info, layout, 1080, 1920)
            self.assertIn("[v_framed]", graph)


if __name__ == "__main__":
    unittest.main()
