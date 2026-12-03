import * as ort from 'onnxruntime-web/wasm';
import {
  ASPECT_SIZES,
  type AspectKey,
  type Rect,
  type SpeakerTrack,
  type TrackFace,
  type TrackSample,
} from '../types';
import { selectActiveFaceIndex, smoothCameraKeyframes } from './framing';

const MODEL_URL = '/models/face_detection_yunet.onnx';
const INPUT_W = 640;
const INPUT_H = 640; // OpenCV Zoo face_detection_yunet_2023mar.onnx fixed static input [1, 3, 640, 640]
const STRIDES = [8, 16, 32] as const;

let sessionPromise: Promise<ort.InferenceSession> | null = null;

async function getSession(): Promise<ort.InferenceSession> {
  if (!sessionPromise) {
    // Self-hosted WASM runtime copied from node_modules/onnxruntime-web/dist into public/ort/
    ort.env.wasm.wasmPaths = '/ort/';
    ort.env.wasm.numThreads = 1;
    sessionPromise = ort.InferenceSession.create(MODEL_URL, {
      executionProviders: ['wasm'],
    }).catch((err) => {
      sessionPromise = null;
      throw err;
    });
  }
  return sessionPromise;
}

interface RawFace {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  mouth: [number, number, number, number]; // [rmx, rmy, lmx, lmy] in [0..INPUT_W/H]
}

function iou(a: RawFace, b: RawFace): number {
  const x0 = Math.max(a.x, b.x);
  const y0 = Math.max(a.y, b.y);
  const x1 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x1 - x0) * Math.max(0, y1 - y0);
  if (inter <= 0) return 0;
  return inter / (a.w * a.h + b.w * b.h - inter + 1e-6);
}

function nms(faces: RawFace[], nmsThreshold = 0.3, topK = 16): RawFace[] {
  const sorted = [...faces].sort((a, b) => b.score - a.score);
  const kept: RawFace[] = [];
  for (const f of sorted) {
    if (kept.every((k) => iou(k, f) < nmsThreshold)) {
      kept.push(f);
      if (kept.length >= topK) break;
    }
  }
  return kept;
}

interface LetterboxMeta {
  scale: number;
  padX: number;
  padY: number;
  drawW: number;
  drawH: number;
}

function getSourceDims(source: CanvasImageSource): { w: number; h: number } {
  if (source instanceof HTMLVideoElement) {
    return { w: source.videoWidth || 1280, h: source.videoHeight || 720 };
  }
  if (source instanceof HTMLCanvasElement) {
    return { w: source.width || 1280, h: source.height || 720 };
  }
  if (source instanceof HTMLImageElement) {
    return { w: source.naturalWidth || 1280, h: source.naturalHeight || 720 };
  }
  return { w: 1280, h: 720 };
}

function decodeFrameToInput(
  ctx: CanvasRenderingContext2D,
  source: CanvasImageSource,
): { tensor: ort.Tensor; gray: Uint8Array; letterbox: LetterboxMeta } {
  const { w: srcW, h: srcH } = getSourceDims(source);
  const scale = Math.min(INPUT_W / Math.max(1, srcW), INPUT_H / Math.max(1, srcH));
  const drawW = Math.round(srcW * scale);
  const drawH = Math.round(srcH * scale);
  const padX = Math.floor((INPUT_W - drawW) / 2);
  const padY = Math.floor((INPUT_H - drawH) / 2);

  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, INPUT_W, INPUT_H);
  ctx.drawImage(source, padX, padY, drawW, drawH);

  const { data } = ctx.getImageData(0, 0, INPUT_W, INPUT_H);
  const size = INPUT_W * INPUT_H;
  const bgr = new Float32Array(3 * size);
  const gray = new Uint8Array(size);
  for (let i = 0; i < size; i++) {
    const r = data[i * 4];
    const g = data[i * 4 + 1];
    const b = data[i * 4 + 2];
    // OpenCV YuNet expects BGR float32 in [0..255], NCHW layout [1, 3, 640, 640]
    bgr[i] = b;
    bgr[size + i] = g;
    bgr[2 * size + i] = r;
    gray[i] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
  }
  return {
    tensor: new ort.Tensor('float32', bgr, [1, 3, INPUT_H, INPUT_W]),
    gray,
    letterbox: { scale, padX, padY, drawW, drawH },
  };
}

function mouthMotion(face: RawFace, gray: Uint8Array, prevGray: Uint8Array | null): number {
  if (!prevGray) return 0;
  const [rmx, rmy, lmx, lmy] = face.mouth;
  const mx0 = Math.min(rmx, lmx);
  const mx1 = Math.max(rmx, lmx);
  const my = 0.5 * (rmy + lmy);
  const padX = Math.max(face.w * 0.22, (mx1 - mx0) * 0.45);
  const padY = Math.max(face.h * 0.18, 3);
  const x0 = Math.max(0, Math.floor(mx0 - padX));
  const x1 = Math.min(INPUT_W, Math.ceil(mx1 + padX));
  const y0 = Math.max(0, Math.floor(my - padY));
  const y1 = Math.min(INPUT_H, Math.ceil(my + padY));
  if (x1 <= x0 + 1 || y1 <= y0 + 1) return 0;
  let sum = 0;
  let count = 0;
  for (let y = y0; y < y1; y++) {
    const rowOff = y * INPUT_W;
    for (let x = x0; x < x1; x++) {
      sum += Math.abs(gray[rowOff + x] - prevGray[rowOff + x]);
      count++;
    }
  }
  return count > 0 ? sum / count : 0;
}

export async function detectFacesInFrame(
  source: CanvasImageSource,
  scoreThreshold = 0.55,
): Promise<{ faces: RawFace[]; gray: Uint8Array; letterbox: LetterboxMeta }> {
  const session = await getSession();
  const canvas = document.createElement('canvas');
  canvas.width = INPUT_W;
  canvas.height = INPUT_H;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const fallbackLb: LetterboxMeta = { scale: 1, padX: 0, padY: 0, drawW: INPUT_W, drawH: INPUT_H };
  if (!ctx) return { faces: [], gray: new Uint8Array(INPUT_W * INPUT_H), letterbox: fallbackLb };

  const { tensor, gray, letterbox } = decodeFrameToInput(ctx, source);
  const results = await session.run({ input: tensor });

  const raw: RawFace[] = [];
  for (const stride of STRIDES) {
    const cls = results[`cls_${stride}`]?.data as Float32Array | undefined;
    const obj = results[`obj_${stride}`]?.data as Float32Array | undefined;
    const bbox = results[`bbox_${stride}`]?.data as Float32Array | undefined;
    const kps = results[`kps_${stride}`]?.data as Float32Array | undefined;
    if (!cls || !obj || !bbox || !kps) continue;

    const cols = Math.floor(INPUT_W / stride);
    const rows = Math.floor(INPUT_H / stride);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const idx = r * cols + c;
        const cs = Math.min(1, Math.max(0, cls[idx]));
        const os = Math.min(1, Math.max(0, obj[idx]));
        const score = Math.sqrt(cs * os);
        if (score < scoreThreshold) continue;

        const bOff = idx * 4;
        const cx = (c + bbox[bOff]) * stride;
        const cy = (r + bbox[bOff + 1]) * stride;
        const w = Math.exp(bbox[bOff + 2]) * stride;
        const h = Math.exp(bbox[bOff + 3]) * stride;

        const kOff = idx * 10;
        const rmx = (c + kps[kOff + 6]) * stride;
        const rmy = (r + kps[kOff + 7]) * stride;
        const lmx = (c + kps[kOff + 8]) * stride;
        const lmy = (r + kps[kOff + 9]) * stride;

        raw.push({
          x: Math.max(0, cx - w / 2),
          y: Math.max(0, cy - h / 2),
          w: Math.min(INPUT_W, w),
          h: Math.min(INPUT_H, h),
          score,
          mouth: [rmx, rmy, lmx, lmy],
        });
      }
    }
  }
  return { faces: nms(raw), gray, letterbox };
}

function unletterboxRect(f: RawFace, lb: LetterboxMeta) {
  const nx = Math.max(0, Math.min(1, (f.x - lb.padX) / Math.max(1, lb.drawW)));
  const ny = Math.max(0, Math.min(1, (f.y - lb.padY) / Math.max(1, lb.drawH)));
  const nw = Math.max(0.01, Math.min(1 - nx, f.w / Math.max(1, lb.drawW)));
  const nh = Math.max(0.01, Math.min(1 - ny, f.h / Math.max(1, lb.drawH)));
  return { x: nx, y: ny, w: nw, h: nh };
}

function unletterboxPoint(px: number, py: number, lb: LetterboxMeta): [number, number] {
  return [
    Math.max(0, Math.min(1, (px - lb.padX) / Math.max(1, lb.drawW))),
    Math.max(0, Math.min(1, (py - lb.padY) / Math.max(1, lb.drawH))),
  ];
}

export async function detectCameraRectsInFrame(source: CanvasImageSource): Promise<Rect[]> {
  const { faces, letterbox } = await detectFacesInFrame(source, 0.55);
  return faces
    .sort((a, b) => b.w * b.h - a.w * a.h)
    .slice(0, 4)
    .map((f) => {
      const { x: nx, y: ny, w: nw, h: nh } = unletterboxRect(f, letterbox);
      // Head + shoulders framing matching clipper/framing.py
      const cw = nw * 2.6;
      const ch = nh * 2.4;
      const cx = nx + nw / 2;
      const cy = ny + nh * 0.75;
      const rx = Math.max(0, cx - cw / 2);
      const ry = Math.max(0, cy - ch / 2);
      return {
        x: Number(rx.toFixed(4)),
        y: Number(ry.toFixed(4)),
        w: Number(Math.min(cw, 1 - rx).toFixed(4)),
        h: Number(Math.min(ch, 1 - ry).toFixed(4)),
      };
    });
}

function seekVideo(video: HTMLVideoElement, time: number): Promise<void> {
  return new Promise((resolve) => {
    if (Math.abs(video.currentTime - time) < 0.005 && video.readyState >= 2) {
      resolve();
      return;
    }
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      window.clearTimeout(timer);
      video.removeEventListener('seeked', finish);
      resolve();
    };
    const timer = window.setTimeout(finish, 1500);
    video.addEventListener('seeked', finish, { once: true });
    video.currentTime = time;
  });
}

export async function trackVideoWithYunetOnnx(opts: {
  videoUrl: string;
  start: number;
  end: number;
  aspect: AspectKey;
  sampleInterval?: number;
  onProgress?: (fraction: number) => void;
}): Promise<SpeakerTrack> {
  const { videoUrl, start, end, aspect, sampleInterval = 0.45, onProgress } = opts;
  const t0Perf = performance.now();

  const probe = document.createElement('video');
  probe.src = videoUrl;
  probe.muted = true;
  probe.playsInline = true;
  probe.crossOrigin = 'anonymous';
  probe.preload = 'auto';

  await new Promise<void>((resolve, reject) => {
    probe.onloadeddata = () => resolve();
    probe.onerror = () => reject(new Error('Could not decode video for YuNet tracking'));
  });

  const srcW = probe.videoWidth || 1280;
  const srcH = probe.videoHeight || 720;
  const [tw, th] = ASPECT_SIZES[aspect];
  const targetAspect = tw / th;
  let cropW = Math.round(srcH * targetAspect);
  cropW = Math.min(srcW, Math.max(2, cropW - (cropW % 2)));

  const s0 = Math.max(0, start);
  const s1 = Math.min(probe.duration || end, end > s0 ? end : probe.duration || 8);
  const span = Math.max(0.2, s1 - s0);

  const times: number[] = [];
  for (let t = s0; t <= s1 + 0.001; t += sampleInterval) {
    times.push(Math.min(s1 - 0.02, t));
  }
  if (!times.length) times.push(s0);

  const samples: TrackSample[] = [];
  let prevGray: Uint8Array | null = null;
  let lastXNorm: number | null = null;

  for (let i = 0; i < times.length; i++) {
    const t = times[i];
    await seekVideo(probe, t);
    const { faces, gray, letterbox } = await detectFacesInFrame(probe, 0.55);

    const normBoxes = faces.map((f) => unletterboxRect(f, letterbox));
    const motions = faces.map((f) => mouthMotion(f, gray, prevGray));
    const activeIdx = selectActiveFaceIndex(normBoxes, motions, lastXNorm);

    const trackFaces: TrackFace[] = normBoxes.map((b, idx) => {
      const [rmx, rmy] = unletterboxPoint(faces[idx].mouth[0], faces[idx].mouth[1], letterbox);
      const [lmx, lmy] = unletterboxPoint(faces[idx].mouth[2], faces[idx].mouth[3], letterbox);
      return {
        x: Number(b.x.toFixed(4)),
        y: Number(b.y.toFixed(4)),
        w: Number(b.w.toFixed(4)),
        h: Number(b.h.toFixed(4)),
        active: idx === activeIdx,
        score: Number(faces[idx].score.toFixed(2)),
        motion: Number(motions[idx].toFixed(1)),
        mouth: [
          Number(rmx.toFixed(4)),
          Number(rmy.toFixed(4)),
          Number(lmx.toFixed(4)),
          Number(lmy.toFixed(4)),
        ],
      };
    });

    if (activeIdx >= 0) {
      lastXNorm = normBoxes[activeIdx].x + normBoxes[activeIdx].w * 0.5;
    }

    samples.push({
      t: Number((t - s0).toFixed(2)),
      x_norm: Number((lastXNorm ?? 0.5).toFixed(4)),
      faces: trackFaces,
    });
    prevGray = gray;
    onProgress?.(Math.min(1, (i + 1) / times.length));
  }

  probe.src = '';
  const detections: Array<[number, number]> = samples.map((s) => [s.t, s.x_norm]);
  const keyframes = smoothCameraKeyframes(detections, cropW, srcW);

  return {
    start: Number(s0.toFixed(3)),
    end: Number((s0 + span).toFixed(3)),
    src_width: srcW,
    src_height: srcH,
    target_width: tw,
    target_height: th,
    crop_width: cropW,
    crop_height: srcH,
    pan_duration: 0.45,
    keyframes,
    samples,
    engine: 'yunet-onnx-web',
    inference_ms: Math.round(performance.now() - t0Perf),
  };
}
