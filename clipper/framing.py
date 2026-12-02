from __future__ import annotations

import json
import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import List, Optional, Tuple

from rich.console import Console

from clipper.models import FramingMode, LayoutParams, Rect

console = Console()
YUNET_MODEL = Path(__file__).resolve().parent.parent / "assets" / "models" / "face_detection_yunet.onnx"


@dataclass
class VideoInfo:
    width: int
    height: int
    fps: float
    duration: float


def get_video_info(video_path: Path) -> VideoInfo:
    """Obtiene resolución, FPS y duración usando ffprobe."""
    cmd = [
        "ffprobe",
        "-v",
        "error",
        "-select_streams",
        "v:0",
        "-show_entries",
        "stream=width,height,r_frame_rate:format=duration",
        "-of",
        "json",
        str(video_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=True)
    data = json.loads(res.stdout)
    stream = data["streams"][0]
    width = int(stream["width"])
    height = int(stream["height"])
    fps_raw = stream.get("r_frame_rate", "30/1")
    if "/" in fps_raw:
        num, den = fps_raw.split("/")
        fps = float(num) / max(1.0, float(den))
    else:
        fps = float(fps_raw)
    duration = float(data.get("format", {}).get("duration", 0.0))
    return VideoInfo(width=width, height=height, fps=fps, duration=duration)


def _mouth_motion_score(face: object, gray: object, prev_gray: object, small_w: int, small_h: int) -> float:
    """Mide la actividad visual en la mitad inferior / región labial de un rostro entre dos fotogramas."""
    import numpy as np

    x, y, w, h = (float(face[0]), float(face[1]), float(face[2]), float(face[3]))
    if w <= 1 or h <= 1:
        return 0.0

    # Si YuNet devuelve landmarks (15 valores), usamos las comisuras de la boca (10..13) con margen
    if len(face) >= 14:
        mx0 = min(float(face[10]), float(face[12]))
        mx1 = max(float(face[10]), float(face[12]))
        my = 0.5 * (float(face[11]) + float(face[13]))
        pad_x = max(w * 0.22, (mx1 - mx0) * 0.45)
        pad_y = max(h * 0.16, 4.0)
        x0 = max(0, int(round(mx0 - pad_x)))
        x1 = min(small_w, int(round(mx1 + pad_x)))
        y0 = max(0, int(round(my - pad_y)))
        y1 = min(small_h, int(round(my + pad_y)))
    else:
        x0 = max(0, int(round(x + w * 0.15)))
        x1 = min(small_w, int(round(x + w * 0.85)))
        y0 = max(0, int(round(y + h * 0.50)))
        y1 = min(small_h, int(round(y + h * 1.00)))

    if x1 <= x0 + 1 or y1 <= y0 + 1:
        return 0.0

    curr_roi = gray[y0:y1, x0:x1]
    prev_roi = prev_gray[y0:y1, x0:x1]
    if curr_roi.size == 0 or curr_roi.shape != prev_roi.shape:
        return 0.0
    return float(np.mean(np.abs(curr_roi.astype(np.float32) - prev_roi.astype(np.float32))))


def select_active_face_index(
    face_boxes: List[Tuple[float, float, float, float]],
    motions: List[float],
    last_x_norm: Optional[float] = None,
) -> int:
    """
    Elige qué rostro corresponde al hablante activo combinando:
    - movimiento facial/labial entre fotogramas (prioritario cuando hay 2+ personas hablando por turnos),
    - tamaño relativo del rostro (área),
    - continuidad espacial con el hablante previo (evita parpadeos).
    `face_boxes` son tuplas normalizadas (x, y, w, h) en [0..1].
    """
    if not face_boxes:
        return -1
    if len(face_boxes) == 1:
        return 0

    areas = [max(1e-6, w * h) for _, _, w, h in face_boxes]
    max_area = max(areas)
    max_motion = max(motions) if motions else 0.0
    min_motion = min(motions) if motions else 0.0
    has_clear_motion = max_motion >= 3.5 and (max_motion >= min_motion * 1.22 + 0.8)

    best_idx = 0
    best_score = -1.0
    for idx, (x, _, w, _) in enumerate(face_boxes):
        cx = x + w * 0.5
        area_norm = areas[idx] / max_area
        near_prev = last_x_norm is not None and abs(cx - last_x_norm) < 0.16
        stickiness = 0.14 if near_prev else 0.0

        if has_clear_motion:
            motion_norm = motions[idx] / max(1e-5, max_motion)
            score = 0.58 * motion_norm + 0.28 * area_norm + stickiness
        else:
            # Sin diferencia clara de movimiento: prioriza continuidad para no saltar sin motivo
            score = 0.65 * area_norm + (0.35 if near_prev else 0.0)

        if score > best_score:
            best_score = score
            best_idx = idx
    return best_idx


def _detect_speaker_samples_opencv(
    video_path: Path,
    start_sec: float,
    end_sec: float,
    info: VideoInfo,
    sample_interval: float = 0.4,
) -> List[dict]:
    """
    Muestrea el segmento de video y devuelve muestras estructuradas:
    `{"t": float, "x_norm": float, "faces": [{"x", "y", "w", "h", "active"}]}`
    usando:
    1. YuNet (cv2.FaceDetectorYN) + puntuación de hablante activo (movimiento labial + área + continuidad),
    2. Haar Cascade si se ejecuta en OpenCV 4.x,
    3. Mapa de actividad del hablante (movimiento inter-cuadro + densidad de bordes en zona de cabeza/torso).
    """
    try:
        import cv2
        import numpy as np
    except ImportError:
        return [{"t": 0.0, "x_norm": 0.5, "faces": []}]

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        return [{"t": 0.0, "x_norm": 0.5, "faces": []}]

    small_w = 480
    scale = small_w / float(info.width)
    small_h = max(1, int(info.height * scale))

    # Intentar cargar YuNet si existe el modelo ONNX local
    yunet_detector = None
    yunet_model = YUNET_MODEL
    if hasattr(cv2, "FaceDetectorYN") and yunet_model.exists():
        try:
            yunet_detector = cv2.FaceDetectorYN.create(
                str(yunet_model), "", (small_w, small_h), 0.6, 0.3, 5000
            )
        except Exception:
            yunet_detector = None

    # Intentar cargar Haar Cascade si estamos en OpenCV 4.x
    face_cascade = None
    if hasattr(cv2, "CascadeClassifier") and hasattr(cv2, "data"):
        cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
        if Path(cascade_path).exists():
            face_cascade = cv2.CascadeClassifier(cascade_path)

    samples: List[dict] = []
    t = start_sec
    last_x_norm: Optional[float] = None
    prev_gray = None
    prev_roi_gray = None

    while t <= end_sec:
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None:
            break

        small_frame = cv2.resize(frame, (small_w, small_h))
        gray = cv2.cvtColor(small_frame, cv2.COLOR_BGR2GRAY)
        found_face = False
        frame_faces: List[dict] = []

        # 1. YuNet (OpenCV 4/5) con selección de hablante activo
        if yunet_detector is not None:
            _, faces = yunet_detector.detect(small_frame)
            if faces is not None and len(faces) > 0:
                norm_boxes = [
                    (
                        max(0.0, float(f[0]) / small_w),
                        max(0.0, float(f[1]) / small_h),
                        min(1.0, float(f[2]) / small_w),
                        min(1.0, float(f[3]) / small_h),
                    )
                    for f in faces
                ]
                motions = [
                    _mouth_motion_score(f, gray, prev_gray, small_w, small_h) if prev_gray is not None else 0.0
                    for f in faces
                ]
                active_idx = select_active_face_index(norm_boxes, motions, last_x_norm)
                bx, _, bw, _ = norm_boxes[active_idx]
                last_x_norm = float(bx + bw / 2.0)
                found_face = True
                for i, (fx, fy, fw, fh) in enumerate(norm_boxes):
                    frame_faces.append(
                        {
                            "x": round(fx, 4),
                            "y": round(fy, 4),
                            "w": round(fw, 4),
                            "h": round(fh, 4),
                            "active": i == active_idx,
                        }
                    )

        # 2. Haar Cascade (OpenCV 4)
        if not found_face and face_cascade is not None:
            faces = face_cascade.detectMultiScale(
                gray,
                scaleFactor=1.15,
                minNeighbors=5,
                minSize=(int(small_h * 0.10), int(small_h * 0.10)),
            )
            if len(faces) > 0:
                norm_boxes = [
                    (
                        max(0.0, float(r[0]) / small_w),
                        max(0.0, float(r[1]) / small_h),
                        min(1.0, float(r[2]) / small_w),
                        min(1.0, float(r[3]) / small_h),
                    )
                    for r in faces
                ]
                motions = [
                    _mouth_motion_score(r, gray, prev_gray, small_w, small_h) if prev_gray is not None else 0.0
                    for r in faces
                ]
                active_idx = select_active_face_index(norm_boxes, motions, last_x_norm)
                bx, _, bw, _ = norm_boxes[active_idx]
                last_x_norm = float(bx + bw / 2.0)
                found_face = True
                for i, (fx, fy, fw, fh) in enumerate(norm_boxes):
                    frame_faces.append(
                        {
                            "x": round(fx, 4),
                            "y": round(fy, 4),
                            "w": round(fw, 4),
                            "h": round(fh, 4),
                            "active": i == active_idx,
                        }
                    )

        # 3. Saliencia + Movimiento del hablante activo en la franja superior/media (Y: 12% a 78%)
        if not found_face:
            y0, y1 = int(small_h * 0.12), int(small_h * 0.78)
            roi = gray[y0:y1, :]
            sobel_x = np.abs(cv2.Sobel(roi, cv2.CV_32F, 1, 0, ksize=3))
            if prev_roi_gray is not None and prev_roi_gray.shape == roi.shape:
                motion = cv2.absdiff(roi, prev_roi_gray).astype(np.float32)
                activity_map = motion * 2.2 + sobel_x * 0.35
            else:
                activity_map = sobel_x

            prev_roi_gray = roi.copy()
            col_energy = np.mean(activity_map, axis=0)
            win_w = max(15, int(small_h * (9.0 / 16.0) * 0.5))
            kernel = np.ones(win_w, dtype=np.float32) / win_w
            smooth_energy = np.convolve(col_energy, kernel, mode="same")

            peak_val = float(np.max(smooth_energy))
            mean_val = float(np.mean(smooth_energy)) + 1e-5
            if peak_val / mean_val > 1.22:
                best_x = int(np.argmax(smooth_energy))
                last_x_norm = float(best_x / small_w)

        prev_gray = gray
        current_x = 0.5 if last_x_norm is None else max(0.0, min(1.0, last_x_norm))
        samples.append({"t": round(t - start_sec, 2), "x_norm": round(current_x, 4), "faces": frame_faces})
        t += sample_interval

    cap.release()
    return samples if samples else [{"t": 0.0, "x_norm": 0.5, "faces": []}]


def _detect_speaker_centers_opencv(
    video_path: Path,
    start_sec: float,
    end_sec: float,
    info: VideoInfo,
    sample_interval: float = 0.4,
) -> List[Tuple[float, float]]:
    """Envoltorio compatible que devuelve solo `(t_rel, x_norm)`."""
    samples = _detect_speaker_samples_opencv(video_path, start_sec, end_sec, info, sample_interval=sample_interval)
    return [(s["t"], s["x_norm"]) for s in samples]


def _median_filter_detections(detections: List[Tuple[float, float]]) -> List[Tuple[float, float]]:
    """Filtro de mediana de 3 muestras para eliminar falsos positivos aislados de 1 solo fotograma."""
    if len(detections) < 3:
        return list(detections)
    filtered: List[Tuple[float, float]] = [detections[0]]
    for i in range(1, len(detections) - 1):
        med = sorted((detections[i - 1][1], detections[i][1], detections[i + 1][1]))[1]
        filtered.append((detections[i][0], med))
    filtered.append(detections[-1])
    return filtered


def _smooth_camera_keyframes(
    detections: List[Tuple[float, float]],
    crop_w: int,
    src_w: int,
    deadband_ratio: float = 0.08,
    max_keyframes: int = 64,
) -> List[Tuple[float, int]]:
    """
    Suaviza las detecciones aplicando rechazo de picos (mediana de 3) e histéresis (deadband)
    para evitar temblores y devuelve keyframes (t_rel, x_px) acotados en [0, src_w - crop_w].
    Si excede `max_keyframes`, simplifica conservando los cambios de cámara más importantes
    a lo largo de todo el clip en lugar de truncar el final.
    """
    max_x = max(0, src_w - crop_w)
    if not detections or max_x == 0:
        return [(0.0, max_x // 2)]

    cleaned = _median_filter_detections(detections)
    smoothed_norms: List[Tuple[float, float]] = []
    anchor_norm = cleaned[0][1]
    smoothed_norms.append((0.0, anchor_norm))

    speaker_jump_threshold = 0.20
    for t, norm_x in cleaned[1:]:
        delta = abs(norm_x - anchor_norm)
        if delta > speaker_jump_threshold:
            # Cambio claro de hablante: centrar 100% sobre el nuevo hablante sin cortar rostros a la mitad
            anchor_norm = norm_x
            smoothed_norms.append((t, anchor_norm))
        elif delta > deadband_ratio:
            anchor_norm = 0.30 * anchor_norm + 0.70 * norm_x
            smoothed_norms.append((t, anchor_norm))

    keyframes: List[Tuple[float, int]] = []
    min_time_gap = 0.55
    min_px_delta = max(14, int(round(src_w * 0.01)))
    for t, norm_x in smoothed_norms:
        target_x = int(round(norm_x * src_w - crop_w / 2.0))
        target_x = max(0, min(max_x, target_x))
        if not keyframes or (t - keyframes[-1][0] >= min_time_gap and abs(target_x - keyframes[-1][1]) > min_px_delta):
            keyframes.append((round(t, 2), target_x))

    # Simplificación uniforme si el clip es muy largo: preserva los saltos de mayor amplitud sin congelar el final
    while len(keyframes) > max_keyframes and len(keyframes) > 2:
        drop_idx = min(
            range(1, len(keyframes) - 1),
            key=lambda i: abs(keyframes[i][1] - keyframes[i - 1][1]) + abs(keyframes[i + 1][1] - keyframes[i][1]),
        )
        keyframes.pop(drop_idx)

    return keyframes


def evaluate_camera_x(keyframes: List[Tuple[float, int]], t_rel: float, pan_dur: float = 0.45) -> float:
    """Evalúa la posición X de la cámara en `t_rel`, exactamente igual que `_build_piecewise_x_expr`."""
    if not keyframes:
        return 0.0
    if len(keyframes) == 1 or t_rel <= keyframes[0][0]:
        return float(keyframes[0][1])
    for i in range(len(keyframes) - 1):
        t0, x0 = keyframes[i]
        t1, x1 = keyframes[i + 1]
        if t_rel < t1:
            pan_start = max(t0, round(t1 - pan_dur, 2))
            if t_rel < pan_start or pan_start >= t1 or x0 == x1:
                return float(x0)
            return float(x0) + (x1 - x0) * ((t_rel - pan_start) / (t1 - pan_start))
    return float(keyframes[-1][1])


def track_speaker_camera(
    video_path: Path,
    start_sec: float,
    end_sec: float,
    target_w: int = 1080,
    target_h: int = 1920,
    sample_interval: float = 0.4,
) -> dict:
    """
    Calcula la trayectoria de cámara `smart_crop` + rostros detectados para un segmento.
    Reutilizado tanto por el render FFmpeg como por la vista previa en vivo (`/api/track`).
    """
    info = get_video_info(video_path)
    s0 = max(0.0, float(start_sec))
    s1 = min(info.duration, float(end_sec)) if end_sec > s0 else info.duration
    target_aspect = target_w / float(target_h)
    crop_w = int(round(info.height * target_aspect))
    crop_w = min(info.width, max(2, crop_w - (crop_w % 2)))

    samples = _detect_speaker_samples_opencv(video_path, s0, s1, info, sample_interval=sample_interval)
    detections = [(s["t"], s["x_norm"]) for s in samples]
    keyframes = _smooth_camera_keyframes(detections, crop_w=crop_w, src_w=info.width)

    return {
        "start": round(s0, 3),
        "end": round(s1, 3),
        "src_width": info.width,
        "src_height": info.height,
        "target_width": target_w,
        "target_height": target_h,
        "crop_width": crop_w,
        "crop_height": info.height,
        "pan_duration": 0.45,
        "keyframes": [
            {
                "t": t,
                "x": x,
                "x_norm": round((x + crop_w / 2.0) / max(1, info.width), 4),
            }
            for t, x in keyframes
        ],
        "samples": samples,
    }


def _build_piecewise_x_expr(keyframes: List[Tuple[float, int]]) -> str:
    """Construye una expresión FFmpeg interpolada linealmente entre keyframes (sin saltos)."""
    if len(keyframes) == 1:
        return str(keyframes[0][1])

    pan_dur = 0.45
    expr = str(keyframes[-1][1])
    for i in range(len(keyframes) - 2, -1, -1):
        t0, x0 = keyframes[i]
        t1, x1 = keyframes[i + 1]
        pan_start = max(t0, round(t1 - pan_dur, 2))
        if pan_start >= t1 or x0 == x1:
            seg_expr = str(x0)
        else:
            slope = round((x1 - x0) / (t1 - pan_start), 2)
            seg_expr = f"if(lt(t,{pan_start}),{x0},{x0}+{slope}*(t-{pan_start}))"
        expr = f"if(lt(t,{t1}),{seg_expr},{expr})"
    return expr


def detect_faces(video_path: Path, at_sec: float, samples: int = 5, span: float = 4.0) -> List[Rect]:
    """
    Busca caras en varios fotogramas alrededor de `at_sec` con YuNet (modelo ONNX local) y devuelve
    regiones normalizadas, de mayor a menor, ya ampliadas para encuadrar cabeza y hombros.
    """
    import cv2

    if not YUNET_MODEL.exists():
        raise RuntimeError(f"Falta el modelo de caras YuNet en {YUNET_MODEL}")
    info = get_video_info(video_path)
    small_w = 960
    small_h = max(1, int(info.height * small_w / float(info.width)))
    detector = cv2.FaceDetectorYN.create(str(YUNET_MODEL), "", (small_w, small_h), 0.7, 0.3, 50)
    cap = cv2.VideoCapture(str(video_path))
    boxes: List[Tuple[float, float, float, float]] = []
    for i in range(samples):
        t = max(0.0, min(info.duration - 0.1, at_sec - span / 2 + span * i / max(1, samples - 1)))
        cap.set(cv2.CAP_PROP_POS_MSEC, t * 1000.0)
        ok, frame = cap.read()
        if not ok or frame is None:
            continue
        _, found = detector.detect(cv2.resize(frame, (small_w, small_h)))
        for f in found if found is not None else []:
            x, y, w, h = (float(v) for v in f[:4])
            boxes.append((x / small_w, y / small_h, w / small_w, h / small_h))
    cap.release()

    # Agrupa detecciones de la misma cara entre fotogramas (centros cercanos)
    groups: List[List[Tuple[float, float, float, float]]] = []
    for b in boxes:
        cx, cy = b[0] + b[2] / 2, b[1] + b[3] / 2
        for g in groups:
            gx = sum(x + w / 2 for x, _, w, _ in g) / len(g)
            gy = sum(y + h / 2 for _, y, _, h in g) / len(g)
            if abs(cx - gx) < b[2] and abs(cy - gy) < b[3]:
                g.append(b)
                break
        else:
            groups.append([b])
    groups = [g for g in groups if len(g) >= max(1, samples // 3)]
    groups.sort(key=lambda g: -sum(w * h for _, _, w, h in g) / len(g))

    rects: List[Rect] = []
    for g in groups[:4]:
        n = len(g)
        x, y, w, h = (sum(v[i] for v in g) / n for i in range(4))
        # Cabeza y hombros: ~2.6x el ancho de la cara, algo más de espacio por debajo
        cw, ch = w * 2.6, h * 2.4
        cx, cy = x + w / 2, y + h * 0.75
        rx, ry = max(0.0, cx - cw / 2), max(0.0, cy - ch / 2)
        rects.append(Rect(x=round(rx, 4), y=round(ry, 4), w=round(min(cw, 1 - rx), 4), h=round(min(ch, 1 - ry), 4)))
    return rects


def _even(v: float) -> int:
    n = int(round(v))
    return max(2, n - (n % 2))


def _region_px(rect: Optional[Rect], info: VideoInfo) -> Tuple[int, int, int, int]:
    """Convierte una región normalizada en (w, h, x, y) en píxeles pares y dentro del cuadro."""
    r = rect or Rect()
    w = _even(min(1.0, max(0.02, r.w)) * info.width)
    h = _even(min(1.0, max(0.02, r.h)) * info.height)
    x = int(round(min(max(0.0, r.x) * info.width, info.width - w)))
    y = int(round(min(max(0.0, r.y) * info.height, info.height - h)))
    return w, h, x, y


def _ffmpeg_color(hex_color: str) -> str:
    return "0x" + (hex_color.strip().lstrip("#")[:6] or "101010")


def _fill(src: str, out: str, w: int, h: int, fit: str, bg_color: str) -> str:
    """Escala [src] a w x h rellenando (cover) o encajando sobre color (fit)."""
    if fit == "fit":
        return (
            f"[{src}]scale={w}:{h}:force_original_aspect_ratio=decrease:flags=lanczos,"
            f"pad={w}:{h}:(ow-iw)/2:(oh-ih)/2:color={_ffmpeg_color(bg_color)}[{out}]"
        )
    return f"[{src}]scale={w}:{h}:force_original_aspect_ratio=increase:flags=lanczos,crop={w}:{h}[{out}]"


def _build_layout_filter(mode: FramingMode, info: VideoInfo, layout: LayoutParams, tw: int, th: int) -> str:
    if mode == FramingMode.MANUAL_CROP:
        cw, ch, cx, cy = _region_px(layout.region_a, info)
        return (
            f"[0:v]crop={cw}:{ch}:{cx}:{cy},"
            f"scale={tw}:{th}:force_original_aspect_ratio=increase:flags=lanczos,crop={tw}:{th},setsar=1[v_framed]"
        )

    if mode == FramingMode.FIT_COLOR:
        cw, ch, cx, cy = _region_px(layout.region_a, info)
        return f"[0:v]crop={cw}:{ch}:{cx}:{cy}[fc_src];" + _fill("fc_src", "fc", tw, th, "fit", layout.bg_color) + ";[fc]setsar=1[v_framed]"

    if mode == FramingMode.STACK:
        top_h = _even(th * min(0.85, max(0.15, layout.split)))
        bottom_h = th - top_h
        aw, ah, ax, ay = _region_px(layout.region_a, info)
        bw, bh, bx, by = _region_px(layout.region_b, info)
        return (
            f"[0:v]split=2[st_a][st_b];"
            f"[st_a]crop={aw}:{ah}:{ax}:{ay}[st_ac];"
            f"[st_b]crop={bw}:{bh}:{bx}:{by}[st_bc];"
            + _fill("st_ac", "st_top", tw, top_h, layout.fit_a, layout.bg_color) + ";"
            + _fill("st_bc", "st_bottom", tw, bottom_h, layout.fit_b, layout.bg_color) + ";"
            f"[st_top][st_bottom]vstack=inputs=2,setsar=1[v_framed]"
        )

    if mode == FramingMode.PIP:
        aw, ah, ax, ay = _region_px(layout.region_a, info)
        bw, bh, bx, by = _region_px(layout.region_b, info)
        if layout.fit_b == "fit":
            # Fondo encajado entero sobre una versión difuminada de sí mismo
            base = (
                f"[pip_bc]split=2[pip_b1][pip_b2];"
                f"[pip_b1]scale={tw}:{th}:force_original_aspect_ratio=increase,crop={tw}:{th},"
                f"boxblur=30:3,eq=brightness=-0.15[pip_blur];"
                f"[pip_b2]scale={tw}:{th}:force_original_aspect_ratio=decrease:flags=lanczos[pip_fg];"
                f"[pip_blur][pip_fg]overlay=(W-w)/2:(H-h)/2[pip_base]"
            )
        else:
            base = _fill("pip_bc", "pip_base", tw, th, "cover", "")

        size_w = _even(tw * min(0.8, max(0.15, layout.pip_size)))
        if layout.pip_shape == "circle":
            size_h = size_w
            cam = (
                f"[pip_ac]scale={size_w}:{size_h}:force_original_aspect_ratio=increase,crop={size_w}:{size_h},"
                f"format=yuva420p,geq=lum='p(X,Y)':cb='p(X,Y)':cr='p(X,Y)':"
                f"a='if(lte(hypot(X-W/2,Y-H/2),W/2-2),255,0)'[pip_cam]"
            )
        else:
            size_h = _even(size_w * (ah / aw))
            border = 6
            cam = (
                f"[pip_ac]scale={size_w - 2 * border}:{size_h - 2 * border}:flags=lanczos,"
                f"pad={size_w}:{size_h}:{border}:{border}:color=white[pip_cam]"
            )

        margin_x, margin_top, margin_bottom = int(tw * 0.05), int(th * 0.07), int(th * 0.26)
        corner = layout.pip_corner if layout.pip_corner in ("tl", "tr", "bl", "br") else "tr"
        px = margin_x if corner[1] == "l" else tw - size_w - margin_x
        # Abajo se deja sitio a los subtítulos
        py = margin_top if corner[0] == "t" else th - size_h - margin_bottom
        return (
            f"[0:v]split=2[pip_a][pip_b];"
            f"[pip_a]crop={aw}:{ah}:{ax}:{ay}[pip_ac];"
            f"[pip_b]crop={bw}:{bh}:{bx}:{by}[pip_bc];"
            f"{base};{cam};"
            f"[pip_base][pip_cam]overlay={px}:{py}:format=auto,format=yuv420p,setsar=1[v_framed]"
        )

    raise ValueError(f"Modo de encuadre no soportado: {mode}")


def build_framing_filter(
    video_path: Path,
    mode: FramingMode,
    start_sec: float,
    end_sec: float,
    target_w: int = 1080,
    target_h: int = 1920,
    layout: Optional[LayoutParams] = None,
) -> str:
    """
    Construye el grafo de filtros de video de FFmpeg (con entrada [0:v] y salida [v_framed])
    para convertir el video al formato vertical/cuadrado (target_w x target_h).
    """
    info = get_video_info(video_path)
    target_aspect = target_w / float(target_h)
    src_aspect = info.width / float(info.height)

    if mode in (FramingMode.MANUAL_CROP, FramingMode.FIT_COLOR, FramingMode.STACK, FramingMode.PIP):
        layout = layout or LayoutParams()
        if layout.region_a is None and mode in (FramingMode.STACK, FramingMode.PIP) and YUNET_MODEL.exists():
            # Sin zona de cámara indicada: se usa la cara más grande del fragmento
            faces = detect_faces(video_path, (start_sec + end_sec) / 2)
            if faces:
                console.print("[cyan]🎯 Cámara detectada automáticamente para la distribución.[/cyan]")
                layout = layout.model_copy(update={"region_a": faces[0]})
        return _build_layout_filter(mode, info, layout, target_w, target_h)

    if abs(src_aspect - target_aspect) < 0.05:
        return f"[0:v]scale={target_w}:{target_h}:force_original_aspect_ratio=increase,crop={target_w}:{target_h},setsar=1[v_framed]"

    if mode == FramingMode.CENTER_CROP:
        crop_w = int(round(info.height * target_aspect))
        crop_w = min(info.width, crop_w - (crop_w % 2))
        x_center = (info.width - crop_w) // 2
        return (
            f"[0:v]crop={crop_w}:{info.height}:{x_center}:0,"
            f"scale={target_w}:{target_h}:flags=lanczos,setsar=1[v_framed]"
        )

    if mode == FramingMode.SMART_CROP:
        console.print("[cyan]🎯 Analizando sujeto/hablante para encuadre inteligente 9:16 (smart_crop)...[/cyan]")
        crop_w = int(round(info.height * target_aspect))
        crop_w = min(info.width, crop_w - (crop_w % 2))
        detections = _detect_speaker_centers_opencv(video_path, start_sec, end_sec, info)
        keyframes = _smooth_camera_keyframes(detections, crop_w=crop_w, src_w=info.width)
        x_expr = _build_piecewise_x_expr(keyframes)
        console.print(f"[green]✓ Seguimiento de cámara calculado ({len(keyframes)} punto(s) de enfoque).[/green]")
        return (
            f"[0:v]crop=w={crop_w}:h={info.height}:x='{x_expr}':y=0,"
            f"scale={target_w}:{target_h}:flags=lanczos,setsar=1[v_framed]"
        )

    if mode == FramingMode.BLUR_BG:
        fg_w = target_w
        trim_w = int(info.width * 0.86)
        trim_w -= trim_w % 2
        return (
            f"[0:v]split=2[bg_src][fg_src];"
            f"[bg_src]scale={target_w}:{target_h}:force_original_aspect_ratio=increase,"
            f"crop={target_w}:{target_h},boxblur=35:4,eq=brightness=-0.14:saturation=0.85[bg];"
            f"[fg_src]crop={trim_w}:{info.height}:(iw-{trim_w})/2:0,"
            f"scale={fg_w}:-2:flags=lanczos[fg];"
            f"[bg][fg]overlay=(W-w)/2:(H-h)/2,setsar=1[v_framed]"
        )

    if mode == FramingMode.SPLIT_SCREEN:
        half_h = target_h // 2
        half_src_w = info.width // 2
        return (
            f"[0:v]split=2[left_src][right_src];"
            f"[left_src]crop={half_src_w}:{info.height}:0:0,"
            f"scale={target_w}:{half_h}:force_original_aspect_ratio=increase,"
            f"crop={target_w}:{half_h}[top_v];"
            f"[right_src]crop={half_src_w}:{info.height}:{half_src_w}:0,"
            f"scale={target_w}:{half_h}:force_original_aspect_ratio=increase,"
            f"crop={target_w}:{half_h}[bottom_v];"
            f"[top_v][bottom_v]vstack=inputs=2,setsar=1[v_framed]"
        )

    raise ValueError(f"Modo de encuadre no soportado: {mode}")
