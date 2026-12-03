import {
  ASPECT_SIZES,
  LAYOUT_MODES,
  type AspectKey,
  type FramingMode,
  type LayoutParams,
  type Rect,
  type SafeZonePlatform,
  type SpeakerTrack,
  type StudioSettings,
  type StylePreset,
  type TrackKeyframe,
  type WordItem,
} from '../types';
import { buildSubtitleEvents, isPowerWord } from './subtitles';

export const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

export function selectActiveFaceIndex(
  boxes: Array<{ x: number; y: number; w: number; h: number }>,
  motions: number[],
  lastXNorm: number | null,
): number {
  if (!boxes.length) return -1;
  if (boxes.length === 1) return 0;

  const areas = boxes.map((b) => Math.max(1e-6, b.w * b.h));
  const maxArea = Math.max(...areas);
  const maxMotion = motions.length ? Math.max(...motions) : 0;
  const minMotion = motions.length ? Math.min(...motions) : 0;
  const hasClearMotion = maxMotion >= 3.5 && maxMotion >= minMotion * 1.22 + 0.8;

  let bestIdx = 0;
  let bestScore = -1;
  boxes.forEach((b, idx) => {
    const cx = b.x + b.w * 0.5;
    const areaNorm = areas[idx] / maxArea;
    const nearPrev = lastXNorm !== null && Math.abs(cx - lastXNorm) < 0.16;
    const stickiness = nearPrev ? 0.14 : 0;
    const score = hasClearMotion
      ? 0.58 * (motions[idx] / Math.max(1e-5, maxMotion)) + 0.28 * areaNorm + stickiness
      : 0.65 * areaNorm + (nearPrev ? 0.35 : 0);
    if (score > bestScore) {
      bestScore = score;
      bestIdx = idx;
    }
  });
  return bestIdx;
}

export function medianFilterDetections(detections: Array<[number, number]>): Array<[number, number]> {
  if (detections.length < 3) return [...detections];
  const out: Array<[number, number]> = [detections[0]];
  for (let i = 1; i < detections.length - 1; i++) {
    const sorted = [detections[i - 1][1], detections[i][1], detections[i + 1][1]].sort((a, b) => a - b);
    out.push([detections[i][0], sorted[1]]);
  }
  out.push(detections[detections.length - 1]);
  return out;
}

export function smoothCameraKeyframes(
  detections: Array<[number, number]>,
  cropW: number,
  srcW: number,
  deadbandRatio = 0.08,
  maxKeyframes = 64,
): TrackKeyframe[] {
  const maxX = Math.max(0, srcW - cropW);
  if (!detections.length || maxX === 0) {
    const x = Math.floor(maxX / 2);
    return [{ t: 0, x, x_norm: Number(((x + cropW / 2) / Math.max(1, srcW)).toFixed(4)) }];
  }

  const cleaned = medianFilterDetections(detections);
  let anchor = cleaned[0][1];
  const smoothed: Array<[number, number]> = [[0, anchor]];
  const speakerJumpThreshold = 0.2;
  for (let i = 1; i < cleaned.length; i++) {
    const [t, nx] = cleaned[i];
    const delta = Math.abs(nx - anchor);
    if (delta > speakerJumpThreshold) {
      // Distinct speaker switch: snap target 100% onto the new speaker so faces are never cut in half
      anchor = nx;
      smoothed.push([t, anchor]);
    } else if (delta > deadbandRatio) {
      // Gentle within-speaker head drift
      anchor = 0.3 * anchor + 0.7 * nx;
      smoothed.push([t, anchor]);
    }
  }

  const kfs: TrackKeyframe[] = [];
  const minTimeGap = 0.55;
  const minPxDelta = Math.max(14, Math.round(srcW * 0.01));
  for (const [t, nx] of smoothed) {
    const x = clamp(Math.round(nx * srcW - cropW / 2), 0, maxX);
    const prev = kfs[kfs.length - 1];
    if (!prev || (t - prev.t >= minTimeGap && Math.abs(x - prev.x) > minPxDelta)) {
      kfs.push({
        t: Number(t.toFixed(2)),
        x,
        x_norm: Number(((x + cropW / 2) / Math.max(1, srcW)).toFixed(4)),
      });
    }
  }

  while (kfs.length > maxKeyframes && kfs.length > 2) {
    let dropIdx = 1;
    let bestCost = Infinity;
    for (let i = 1; i < kfs.length - 1; i++) {
      const cost = Math.abs(kfs[i].x - kfs[i - 1].x) + Math.abs(kfs[i + 1].x - kfs[i].x);
      if (cost < bestCost) {
        bestCost = cost;
        dropIdx = i;
      }
    }
    kfs.splice(dropIdx, 1);
  }
  return kfs;
}

export function evaluateCameraX(track: SpeakerTrack | null, tRel: number): number | null {
  if (!track?.keyframes?.length) return null;
  const kfs = track.keyframes;
  if (kfs.length === 1 || tRel <= kfs[0].t) return kfs[0].x;
  const panDur = track.pan_duration || 0.45;
  for (let i = 0; i < kfs.length - 1; i++) {
    const a = kfs[i];
    const b = kfs[i + 1];
    if (tRel < b.t) {
      const panStart = Math.max(a.t, Number((b.t - panDur).toFixed(2)));
      if (tRel < panStart || panStart >= b.t || a.x === b.x) return a.x;
      return a.x + (b.x - a.x) * ((tRel - panStart) / (b.t - panStart));
    }
  }
  return kfs[kfs.length - 1].x;
}

export function lockedAspect(mode: FramingMode, aspect: AspectKey, pipShape: 'circle' | 'square'): number | null {
  const [tw, th] = ASPECT_SIZES[aspect];
  if (mode === 'manual_crop') return tw / th;
  if (mode === 'pip' && pipShape === 'circle') return 1;
  return null;
}

export function regionLockedAspect(
  mode: FramingMode,
  aspect: AspectKey,
  layout: LayoutParams,
  key: 'a' | 'b',
): number | null {
  const [tw, th] = ASPECT_SIZES[aspect];
  if (mode === 'manual_crop' && key === 'a') return tw / th;
  if (mode === 'pip' && key === 'a' && layout.pip_shape === 'circle') return 1;
  if (mode === 'stack') {
    const split = clamp(layout.split, 0.25, 0.75);
    if (key === 'a' && layout.fit_a === 'cover') return tw / (th * split);
    if (key === 'b' && layout.fit_b === 'cover') return tw / (th * (1 - split));
  }
  return null;
}

export function fitRect(r: Rect, aspectPx: number, srcAspect: number, grow = false): Rect {
  const target = aspectPx / srcAspect;
  let { w, h } = r;
  if (grow ? w / h < target : w / h > target) w = h * target;
  else h = w / target;
  if (w > 1) {
    w = 1;
    h = w / target;
  }
  if (h > 1) {
    h = 1;
    w = h * target;
  }
  const cx = r.x + r.w / 2;
  const cy = r.y + r.h / 2;
  return { x: clamp(cx - w / 2, 0, 1 - w), y: clamp(cy - h / 2, 0, 1 - h), w, h };
}

export function defaultRegions(mode: FramingMode, aspect: AspectKey, srcAspect = 16 / 9): { a?: Rect; b?: Rect } {
  const full: Rect = { x: 0, y: 0, w: 1, h: 1 };
  if (mode === 'manual_crop') {
    const [tw, th] = ASPECT_SIZES[aspect];
    return { a: fitRect(full, tw / th, srcAspect) };
  }
  if (mode === 'fit_color') return { a: full };
  if (mode === 'stack') {
    const [tw, th] = ASPECT_SIZES[aspect];
    return {
      a: fitRect({ x: 0.56, y: 0.04, w: 0.42, h: 0.62 }, tw / (th * 0.5), srcAspect),
      b: { x: 0.03, y: 0.12, w: 0.54, h: 0.76 },
    };
  }
  if (mode === 'pip') {
    const w = 0.28;
    return { a: { x: 0.68, y: 0.12, w, h: Math.min(0.84, w * srcAspect) }, b: { x: 0, y: 0, w: 0.68, h: 1 } };
  }
  return {};
}

function cssColor(hex: string): string {
  const c = String(hex || '').replace('#', '');
  if (c.length === 8) {
    const a = 1 - parseInt(c.slice(0, 2), 16) / 255;
    const [r, g, b] = [2, 4, 6].map((i) => parseInt(c.slice(i, i + 2), 16));
    return `rgba(${r},${g},${b},${a.toFixed(3)})`;
  }
  return `#${c}`;
}

function wrapTokens(tokens: string[], widths: number[], space: number, maxW: number) {
  const lines: Array<{ items: number[]; width: number }> = [];
  let items: number[] = [];
  let w = 0;
  tokens.forEach((_, i) => {
    const add = (items.length ? space : 0) + widths[i];
    if (items.length && w + add > maxW) {
      lines.push({ items, width: w });
      items = [];
      w = 0;
    }
    w += (items.length ? space : 0) + widths[i];
    items.push(i);
  });
  if (items.length) lines.push({ items, width: w });
  return lines;
}

export interface CompositeRenderParams {
  ctx: CanvasRenderingContext2D;
  source: CanvasImageSource;
  srcW: number;
  srcH: number;
  outW: number;
  outH: number;
  t: number;
  start: number;
  end: number;
  settings: StudioSettings;
  preset: StylePreset;
  words: WordItem[];
  track: SpeakerTrack | null;
  safeZone?: SafeZonePlatform;
}

export function renderCompositeFrame(p: CompositeRenderParams): void {
  const { ctx, source, srcW, srcH, outW: CW, outH: CH, t, start, end, settings, preset, words, track, safeZone } = p;
  const [tw, th] = ASPECT_SIZES[settings.aspect];
  const S = CW / 1080;
  const VS = th / 1920;

  ctx.clearRect(0, 0, CW, CH);

  const cover = (sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number) => {
    const sA = sw / sh;
    const dA = dw / dh;
    let cw = sw;
    let ch = sh;
    if (sA > dA) cw = sh * dA;
    else ch = sw / dA;
    ctx.drawImage(source, sx + (sw - cw) / 2, sy + (sh - ch) / 2, cw, ch, dx, dy, dw, dh);
  };
  const srcRect = (r: Rect): [number, number, number, number] => [r.x * srcW, r.y * srcH, r.w * srcW, r.h * srcH];
  const fit = (r: Rect, dx: number, dy: number, dw: number, dh: number) => {
    const [sx, sy, sw, sh] = srcRect(r);
    const k = Math.min(dw / sw, dh / sh);
    ctx.drawImage(source, sx, sy, sw, sh, dx + (dw - sw * k) / 2, dy + (dh - sh * k) / 2, sw * k, sh * k);
  };
  const place = (r: Rect, how: 'cover' | 'fit', dx: number, dy: number, dw: number, dh: number) =>
    how === 'fit' ? fit(r, dx, dy, dw, dh) : cover(...srcRect(r), dx, dy, dw, dh);

  const mode = settings.mode;
  const lay: LayoutParams = settings.layout;

  if (LAYOUT_MODES.has(mode)) {
    const defs = defaultRegions(mode, settings.aspect, srcW / Math.max(1, srcH));
    const A = lay.region_a || defs.a || { x: 0, y: 0, w: 1, h: 1 };
    const B = lay.region_b || defs.b || { x: 0, y: 0, w: 1, h: 1 };

    if (mode === 'manual_crop') {
      cover(...srcRect(A), 0, 0, CW, CH);
    } else if (mode === 'fit_color') {
      ctx.fillStyle = lay.bg_color;
      ctx.fillRect(0, 0, CW, CH);
      fit(A, 0, 0, CW, CH);
    } else if (mode === 'stack') {
      const topH = Math.round(CH * lay.split);
      ctx.fillStyle = lay.bg_color;
      ctx.fillRect(0, 0, CW, CH);
      place(A, lay.fit_a, 0, 0, CW, topH);
      place(B, lay.fit_b, 0, topH, CW, CH - topH);
      ctx.fillStyle = 'rgba(255,255,255,0.12)';
      ctx.fillRect(0, topH - 1, CW, 2);
    } else if (mode === 'pip') {
      if (lay.fit_b === 'fit') {
        ctx.save();
        ctx.filter = 'blur(14px) brightness(0.7)';
        cover(...srcRect(B), -20, -20, CW + 40, CH + 40);
        ctx.restore();
        fit(B, 0, 0, CW, CH);
      } else {
        cover(...srcRect(B), 0, 0, CW, CH);
      }
      const cw = CW * lay.pip_size;
      const ch = lay.pip_shape === 'circle' ? cw : cw * ((A.h * srcH) / Math.max(1, A.w * srcW));
      const x = lay.pip_corner[1] === 'l' ? CW * 0.05 : CW - cw - CW * 0.05;
      const y = lay.pip_corner[0] === 't' ? CH * 0.07 : CH - ch - CH * 0.26;
      ctx.save();
      if (lay.pip_shape === 'circle') {
        ctx.beginPath();
        ctx.arc(x + cw / 2, y + ch / 2, cw / 2, 0, Math.PI * 2);
        ctx.clip();
        cover(...srcRect(A), x, y, cw, ch);
        ctx.restore();
        ctx.save();
        ctx.strokeStyle = 'rgba(255,255,255,0.85)';
        ctx.lineWidth = Math.max(2, 5 * S);
        ctx.beginPath();
        ctx.arc(x + cw / 2, y + ch / 2, cw / 2 - 2 * S, 0, Math.PI * 2);
        ctx.stroke();
      } else {
        const b = Math.max(2, 6 * S);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(x, y, cw, ch);
        ctx.drawImage(source, ...srcRect(A), x + b, y + b, cw - 2 * b, ch - 2 * b);
      }
      ctx.restore();
    }
  } else if (Math.abs(srcW / srcH - tw / th) < 0.05 || mode === 'center_crop') {
    cover(0, 0, srcW, srcH, 0, 0, CW, CH);
  } else if (mode === 'smart_crop') {
    const tRel = clamp(t - start, 0, Math.max(0, end - start));
    const trackX = evaluateCameraX(track, tRel);
    if (trackX !== null && track && track.src_width > 0 && track.crop_width > 0) {
      const sx = (trackX / track.src_width) * srcW;
      const sw = (track.crop_width / track.src_width) * srcW;
      ctx.drawImage(source, clamp(sx, 0, Math.max(0, srcW - sw)), 0, sw, srcH, 0, 0, CW, CH);
    } else {
      cover(0, 0, srcW, srcH, 0, 0, CW, CH);
    }
  } else if (mode === 'blur_bg') {
    ctx.save();
    ctx.filter = 'blur(16px) brightness(0.68) saturate(0.85)';
    cover(0, 0, srcW, srcH, -24, -24, CW + 48, CH + 48);
    ctx.restore();
    const trimW = srcW * 0.88;
    const fh = CW * (srcH / trimW);
    ctx.drawImage(source, (srcW - trimW) / 2, 0, trimW, srcH, 0, (CH - fh) / 2, CW, fh);
  } else if (mode === 'split_screen') {
    cover(0, 0, srcW / 2, srcH, 0, 0, CW, CH / 2);
    cover(srcW / 2, 0, srcW / 2, srcH, 0, CH / 2, CW, CH / 2);
    ctx.fillStyle = 'rgba(0,0,0,0.45)';
    ctx.fillRect(0, CH / 2 - 1, CW, 2);
  }

  // Overlays: progress bar, hook, watermark, word-by-word captions
  const clipDur = Math.max(0.1, end - start);
  const rel = t - start;

  if (settings.progress_bar) {
    ctx.fillStyle = 'rgba(255,255,255,0.16)';
    ctx.fillRect(0, 0, CW, 14 * S);
    ctx.fillStyle = '#F5B82E';
    ctx.fillRect(0, 0, clamp(rel / clipDur, 0, 1) * CW, 14 * S);
  }

  if (settings.hook.trim() && (!settings.hook_duration || rel < settings.hook_duration)) {
    const size = 54 * S;
    const pad = 20 * S;
    ctx.font = `800 ${size}px "Montserrat", "${preset.font_name}", sans-serif`;
    const tokens = settings.hook.trim().split(/\s+/);
    const widths = tokens.map((w) => ctx.measureText(w).width);
    const lines = wrapTokens(tokens, widths, ctx.measureText(' ').width, CW - 160 * S - pad * 2);
    const lh = size * 1.18;
    let y = 205 * S * VS;
    ctx.textBaseline = 'top';
    for (const line of lines) {
      const text = line.items.map((i) => tokens[i]).join(' ');
      const x = (CW - line.width) / 2;
      ctx.fillStyle = 'rgba(12,14,18,0.88)';
      ctx.beginPath();
      ctx.roundRect(x - pad, y - pad * 0.7, line.width + pad * 2, lh + pad * 1.2, 12 * S);
      ctx.fill();
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, x, y);
      y += lh + pad * 1.45;
    }
  }

  if (settings.watermark.trim()) {
    ctx.font = `700 ${36 * S}px "Plus Jakarta Sans", sans-serif`;
    ctx.textBaseline = 'alphabetic';
    ctx.textAlign = 'center';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4 * S;
    ctx.strokeStyle = 'rgba(0,0,0,0.45)';
    ctx.strokeText(settings.watermark.trim(), CW / 2, CH - 155 * S * VS);
    ctx.fillStyle = 'rgba(255,255,255,0.68)';
    ctx.fillText(settings.watermark.trim(), CW / 2, CH - 155 * S * VS);
    ctx.textAlign = 'left';
  }

  // Word-by-word captions
  const relWords = words
    .filter((w) => w.end > start && w.start < end)
    .map((w) => ({
      word: w.word.trim(),
      start: Math.max(0, w.start - start),
      end: Math.min(end - start, w.end - start),
    }))
    .filter((w) => w.word);

  const events = buildSubtitleEvents(relWords, preset, clipDur);
  const ev = events.find((e) => rel >= e.t0 && rel < e.t1) || null;
  if (ev) {
    const size = preset.font_size * S;
    const fontFamily = preset.name === 'minimal' ? '"Inter", sans-serif' : '"Montserrat", "Inter", sans-serif';
    ctx.font = `${preset.bold ? 900 : 600} ${size}px ${fontFamily}`;
    const tokens = ev.chunk.map((w) => (preset.uppercase ? w.word.toUpperCase() : w.word));
    const widths = tokens.map((w) => ctx.measureText(w).width);
    const space = ctx.measureText(' ').width + 2 * S;
    const lines = wrapTokens(tokens, widths, space, CW - 120 * S);
    const lh = size * 1.14;

    let scale = 1;
    const pop = preset.pop_scale / 100;
    if (ev.idx === 0 && pop > 1 && rel >= ev.t0 && rel - ev.t0 < 0.09) {
      scale = pop - (pop - 1) * ((rel - ev.t0) / 0.09);
    }

    const bottom = CH - preset.margin_v * S * VS;
    const blockH = lines.length * lh;
    ctx.save();
    ctx.translate(CW / 2, bottom - blockH / 2);
    ctx.scale(scale, scale);
    ctx.translate(-CW / 2, -(bottom - blockH / 2));
    ctx.textBaseline = 'alphabetic';
    ctx.lineJoin = 'round';

    for (const pass of ['shadow', 'outline', 'fill'] as const) {
      lines.forEach((line, li) => {
        let x = (CW - line.width) / 2;
        const y = bottom - (lines.length - 1 - li) * lh - size * 0.16;
        for (const i of line.items) {
          const active = i === ev.idx;
          const bord = (preset.outline_width + (active ? 1.5 : 0)) * S * 2;
          if (pass === 'shadow' && preset.shadow_depth > 0) {
            const d = preset.shadow_depth * S;
            ctx.strokeStyle = ctx.fillStyle = cssColor(preset.back_color);
            ctx.lineWidth = bord;
            ctx.strokeText(tokens[i], x + d, y + d);
            ctx.fillText(tokens[i], x + d, y + d);
          } else if (pass === 'outline') {
            ctx.strokeStyle = cssColor(preset.outline_color);
            ctx.lineWidth = bord;
            ctx.strokeText(tokens[i], x, y);
          } else if (pass === 'fill') {
            ctx.fillStyle = active
              ? isPowerWord(tokens[i])
                ? preset.secondary_highlight_color
                : preset.highlight_color
              : preset.primary_color;
            ctx.fillText(tokens[i], x, y);
          }
          x += widths[i] + space;
        }
      });
    }
    ctx.restore();
  }

  // Optional Platform Safe Zones HUD (never baked into exports unless explicitly passed)
  if (safeZone && safeZone !== 'off' && settings.aspect === '9:16') {
    drawSafeZones(ctx, CW, CH, safeZone);
  }
}

function drawSafeZones(ctx: CanvasRenderingContext2D, W: number, H: number, platform: SafeZonePlatform): void {
  ctx.save();
  const topH = platform === 'tiktok' ? H * 0.11 : H * 0.095;
  const botH = platform === 'shorts' ? H * 0.20 : H * 0.24;
  const rightW = W * 0.16;

  // Masked UI chrome zones
  ctx.fillStyle = 'rgba(242, 95, 92, 0.14)';
  ctx.fillRect(0, 0, W, topH);
  ctx.fillRect(0, H - botH, W, botH);
  ctx.fillRect(W - rightW, H * 0.42, rightW, H - H * 0.42 - botH);

  // Dashed safe boundary
  ctx.strokeStyle = 'rgba(242, 95, 92, 0.65)';
  ctx.lineWidth = Math.max(1.5, W * 0.003);
  ctx.setLineDash([6, 5]);
  ctx.strokeRect(W * 0.04, topH, W * 0.92 - rightW * 0.7, H - topH - botH);
  ctx.setLineDash([]);

  // Minimal icon silhouettes on right rail so creator immediately sees overlap
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  const rx = W - rightW * 0.5;
  [0.52, 0.60, 0.68, 0.75].forEach((fy) => {
    ctx.beginPath();
    ctx.arc(rx, H * fy, W * 0.036, 0, Math.PI * 2);
    ctx.fill();
  });

  // Label
  ctx.font = `600 ${Math.max(10, W * 0.024)}px "JetBrains Mono", monospace`;
  ctx.fillStyle = 'rgba(255,255,255,0.72)';
  ctx.fillText(`${platform.toUpperCase()} SAFE ZONE`, W * 0.05, topH - 8);
  ctx.restore();
}
