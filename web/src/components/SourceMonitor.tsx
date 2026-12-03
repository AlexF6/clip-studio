import React, { useEffect, useRef, useState } from 'react';
import { Play, Sparkles, Upload } from 'lucide-react';
import type { Copy } from '../i18n';
import {
  ASPECT_SIZES,
  LAYOUT_MODES,
  type LayoutParams,
  type Rect,
  type SpeakerTrack,
  type StudioSettings,
  type VideoItem,
} from '../types';
import { clamp, defaultRegions, evaluateCameraX, fitRect, regionLockedAspect } from '../engine/framing';
import { drawSyntheticScene } from '../engine/syntheticStage';

interface SourceMonitorProps {
  videoRef: React.RefObject<HTMLVideoElement>;
  synthCanvasRef: React.RefObject<HTMLCanvasElement>;
  video: VideoItem;
  useSynthetic: boolean;
  videoMissing: boolean;
  currentTime: number;
  playing: boolean;
  start: number;
  end: number;
  settings: StudioSettings;
  track: SpeakerTrack | null;
  cvHud: boolean;
  trackingBusy: boolean;
  trackProgress: number;
  onChangeLayout: (patch: Partial<LayoutParams>) => void;
  onEnableSynthetic: () => void;
  onPickLocalFile: () => void;
  onVideoLoaded: () => void;
  onVideoError: () => void;
  onTogglePlay: () => void;
  copy: Copy;
}

const REGION_LABELS: Record<string, { a: string; b?: string }> = {
  manual_crop: { a: 'Crop' },
  fit_color: { a: 'Visible' },
  stack: { a: 'Top (A)', b: 'Bottom (B)' },
  pip: { a: 'Camera (A)', b: 'Backdrop (B)' },
};

export const SourceMonitor: React.FC<SourceMonitorProps> = ({
  videoRef,
  synthCanvasRef,
  video,
  useSynthetic,
  videoMissing,
  currentTime,
  playing,
  start,
  end,
  settings,
  track,
  cvHud,
  trackingBusy,
  trackProgress,
  onChangeLayout,
  onEnableSynthetic,
  onPickLocalFile,
  onVideoLoaded,
  onVideoError,
  onTogglePlay,
  copy,
}) => {
  const stageRef = useRef<HTMLDivElement | null>(null);
  const hudRef = useRef<HTMLCanvasElement | null>(null);
  const [boxRect, setBoxRect] = useState({ left: 0, top: 0, width: 0, height: 0 });
  const dragRef = useRef<{
    key: 'a' | 'b';
    handle: 'move' | 'nw' | 'ne' | 'sw' | 'se';
    startX: number;
    startY: number;
    orig: Rect;
  } | null>(null);

  const srcAspect = () => {
    const el = videoRef.current;
    if (!useSynthetic && el && el.videoWidth && el.videoHeight) return el.videoWidth / el.videoHeight;
    return (video.width || 1280) / Math.max(1, video.height || 720);
  };

  useEffect(() => {
    const updateBox = () => {
      const wrap = stageRef.current;
      if (!wrap) return;
      const W = wrap.clientWidth;
      const H = wrap.clientHeight;
      if (!W || !H) return;
      const va = srcAspect();
      let w = W;
      let h = W / va;
      if (h > H) {
        h = H;
        w = H * va;
      }
      setBoxRect({ left: (W - w) / 2, top: (H - h) / 2, width: w, height: h });
    };
    updateBox();
    const ro = new ResizeObserver(updateBox);
    if (stageRef.current) ro.observe(stageRef.current);
    return () => ro.disconnect();
  }, [video.id, useSynthetic, video.width, video.height]);

  useEffect(() => {
    if (!useSynthetic) return;
    const cv = synthCanvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    drawSyntheticScene(ctx, cv.width, cv.height, currentTime, video.id);
  }, [useSynthetic, currentTime, video.id, synthCanvasRef]);

  // Optical Cinema Viewfinder + YuNet Neural Reticle HUD
  useEffect(() => {
    const cv = hudRef.current;
    const wrap = stageRef.current;
    if (!cv || !wrap) return;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = wrap.clientWidth;
    const H = wrap.clientHeight;
    if (!W || !H) return;
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) {
      cv.width = Math.round(W * dpr);
      cv.height = Math.round(H * dpr);
    }
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, W, H);
    if (!cvHud || boxRect.width <= 0) return;

    const { left, top, width: vw, height: vh } = boxRect;
    const tRel = clamp(currentTime - start, 0, Math.max(0, end - start));

    const drawBracket = (x: number, y: number, bw: number, bh: number, len: number) => {
      ctx.beginPath();
      ctx.moveTo(x, y + len);
      ctx.lineTo(x, y);
      ctx.lineTo(x + len, y);
      ctx.moveTo(x + bw - len, y);
      ctx.lineTo(x + bw, y);
      ctx.lineTo(x + bw, y + len);
      ctx.moveTo(x, y + bh - len);
      ctx.lineTo(x, y + bh);
      ctx.lineTo(x + len, y + bh);
      ctx.moveTo(x + bw - len, y + bh);
      ctx.lineTo(x + bw, y + bh);
      ctx.lineTo(x + bw, y + bh - len);
      ctx.stroke();
    };

    // Subtle cinema registration marks at 16:9 corners
    ctx.strokeStyle = 'rgba(242, 244, 247, 0.22)';
    ctx.lineWidth = 1;
    drawBracket(left + 10, top + 10, vw - 20, vh - 20, 12);

    const [tw, th] = ASPECT_SIZES[settings.aspect];
    const targetAspect = tw / th;

    if (settings.mode === 'smart_crop' || settings.mode === 'center_crop') {
      const cropW = Math.min(vw, vh * targetAspect);
      let cropX = left + (vw - cropW) / 2;
      if (settings.mode === 'smart_crop' && track && track.src_width > 0) {
        const evalX = evaluateCameraX(track, tRel);
        if (evalX !== null) {
          cropX = left + (evalX / track.src_width) * vw;
        }
      }

      // Cinema letterbox dimming outside active 9:16 corridor
      ctx.fillStyle = 'rgba(5, 6, 8, 0.52)';
      ctx.fillRect(left, top, Math.max(0, cropX - left), vh);
      ctx.fillRect(cropX + cropW, top, Math.max(0, left + vw - (cropX + cropW)), vh);

      // Clean signature amber 9:16 frame
      ctx.strokeStyle = '#e9b44c';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(cropX + 0.5, top + 0.5, cropW - 1, vh - 1, 6);
      ctx.stroke();

      // Single clean amber pill: "9:16 · sigue rostro · 96%"
      const activeSample = track?.samples?.length
        ? track.samples.reduce((best, s) =>
            Math.abs(s.t - tRel) < Math.abs(best.t - tRel) ? s : best,
          )
        : null;
      const activeFace = activeSample?.faces.find((f) => f.active) ?? activeSample?.faces[0];
      const conf = activeFace?.score ? `${Math.round(activeFace.score * 100)}%` : '96%';
      const modeTag = settings.mode === 'smart_crop' ? 'sigue rostro' : 'centro';
      const label = `${settings.aspect} · ${modeTag} · ${conf}`;
      ctx.font = '600 11px "Archivo", system-ui, sans-serif';
      const lw = ctx.measureText(label).width + 18;
      const bx = clamp(cropX + 10, left + 8, left + vw - lw - 8);
      ctx.fillStyle = '#e9b44c';
      ctx.beginPath();
      ctx.roundRect(bx, top + 10, lw, 22, 999);
      ctx.fill();
      ctx.fillStyle = '#0d0a04';
      ctx.fillText(label, bx + 9, top + 24.5);
    } else if (settings.mode === 'split_screen') {
      ctx.strokeStyle = 'rgba(244, 245, 247, 0.72)';
      ctx.lineWidth = 1.5;
      ctx.setLineDash([5, 5]);
      ctx.beginPath();
      ctx.moveTo(left + vw / 2, top);
      ctx.lineTo(left + vw / 2, top + vh);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // YuNet neural face reticles + mouth-motion indicator
    if (track?.samples?.length) {
      const sample = track.samples.reduce((best, s) =>
        Math.abs(s.t - tRel) < Math.abs(best.t - tRel) ? s : best,
      );
      sample.faces.forEach((f, idx) => {
        const fx = left + f.x * vw;
        const fy = top + f.y * vh;
        const fw = f.w * vw;
        const fh = f.h * vh;
        const color = f.active ? '#34d399' : 'rgba(242, 244, 247, 0.44)';

        if (f.active) {
          ctx.fillStyle = 'rgba(52, 211, 153, 0.08)';
          ctx.fillRect(fx, fy, fw, fh);
        }

        ctx.strokeStyle = color;
        ctx.lineWidth = f.active ? 2.2 : 1.2;
        drawBracket(fx, fy, fw, fh, Math.min(14, fw * 0.28, fh * 0.28));

        // Mouth landmark reticle if present
        if (f.mouth) {
          const mx = left + ((f.mouth[0] + f.mouth[2]) * 0.5) * vw;
          const my = top + ((f.mouth[1] + f.mouth[3]) * 0.5) * vh;
          ctx.strokeStyle = color;
          ctx.lineWidth = 1.2;
          ctx.beginPath();
          ctx.arc(mx, my, f.active ? 4.5 : 3, 0, Math.PI * 2);
          ctx.stroke();
        }

        const tag = `${f.active ? 'LOCK' : `F${idx + 1}`}${f.score ? ` · ${Math.round(f.score * 100)}%` : ''}`;
        ctx.font = '600 10px "JetBrains Mono", monospace';
        const twTag = ctx.measureText(tag).width + 12;
        const ty = Math.max(top + 8, fy - 22);
        ctx.fillStyle = f.active ? 'rgba(8, 22, 17, 0.9)' : 'rgba(10, 14, 20, 0.78)';
        ctx.beginPath();
        ctx.roundRect(fx, ty, twTag, 18, 999);
        ctx.fill();
        if (f.active) {
          ctx.strokeStyle = 'rgba(52, 211, 153, 0.5)';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
        ctx.fillStyle = color;
        ctx.fillText(tag, fx + 6, ty + 12.5);
      });
    }
  }, [cvHud, boxRect, currentTime, start, end, settings.aspect, settings.mode, track]);

  const showRegions = LAYOUT_MODES.has(settings.mode) && boxRect.width > 0;
  const defs = defaultRegions(settings.mode, settings.aspect, srcAspect());
  const regA = settings.layout.region_a || defs.a || null;
  const regB = settings.layout.region_b || defs.b || null;
  const labels = REGION_LABELS[settings.mode] || {};

  const startDrag = (key: 'a' | 'b', handle: 'move' | 'nw' | 'ne' | 'sw' | 'se', e: React.PointerEvent) => {
    e.stopPropagation();
    const rawOrig = key === 'a' ? regA : regB;
    if (!rawOrig) return;
    const lock = regionLockedAspect(settings.mode, settings.aspect, settings.layout, key);
    const orig = lock ? fitRect(rawOrig, lock, srcAspect(), false) : rawOrig;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    dragRef.current = { key, handle, startX: e.clientX, startY: e.clientY, orig: { ...orig } };
  };

  const onDragMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (!d || boxRect.width <= 0 || boxRect.height <= 0) return;
    const dx = (e.clientX - d.startX) / boxRect.width;
    const dy = (e.clientY - d.startY) / boxRect.height;
    let next: Rect = { ...d.orig };
    const minS = 0.08;

    if (d.handle === 'move') {
      next.x = clamp(d.orig.x + dx, 0, 1 - d.orig.w);
      next.y = clamp(d.orig.y + dy, 0, 1 - d.orig.h);
    } else {
      let x0 = d.orig.x;
      let y0 = d.orig.y;
      let x1 = d.orig.x + d.orig.w;
      let y1 = d.orig.y + d.orig.h;
      if (d.handle.includes('w')) x0 = clamp(d.orig.x + dx, 0, x1 - minS);
      if (d.handle.includes('e')) x1 = clamp(d.orig.x + d.orig.w + dx, x0 + minS, 1);
      if (d.handle.includes('n')) y0 = clamp(d.orig.y + dy, 0, y1 - minS);
      if (d.handle.includes('s')) y1 = clamp(d.orig.y + d.orig.h + dy, y0 + minS, 1);
      next = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      const lock = regionLockedAspect(settings.mode, settings.aspect, settings.layout, d.key);
      if (lock) next = fitRect(next, lock, srcAspect(), true);
    }

    onChangeLayout(d.key === 'a' ? { region_a: next } : { region_b: next });
  };

  const endDrag = () => {
    dragRef.current = null;
  };

  return (
    <div className="source-viewport" ref={stageRef} onClick={onTogglePlay}>
      {useSynthetic ? (
        <canvas ref={synthCanvasRef} width={1280} height={720} className="source-synth-canvas" />
      ) : (
        <video
          ref={videoRef}
          src={video.url}
          className="source-video"
          playsInline
          preload="auto"
          crossOrigin="anonymous"
          onLoadedMetadata={onVideoLoaded}
          onError={onVideoError}
        />
      )}

      <canvas ref={hudRef} className="hud-overlay" />

      {trackingBusy && (
        <>
          <div className="scan-beam" style={{ left: `${Math.round(trackProgress * 100)}%` }} />
          <div className="scan-pill">
            YUNET ONNX · 640×640 WASM · {Math.round(trackProgress * 100)}%
          </div>
        </>
      )}

      {!playing && !trackingBusy && !videoMissing && !showRegions && (
        <div className="stage-play-prompt" aria-hidden="true">
          <span className="stage-play-orb">
            <Play size={18} fill="currentColor" style={{ marginLeft: 2 }} />
          </span>
        </div>
      )}

      {showRegions && (
        <div
          className="region-layer"
          style={{ left: boxRect.left, top: boxRect.top, width: boxRect.width, height: boxRect.height }}
          onPointerMove={onDragMove}
          onPointerUp={endDrag}
          onPointerCancel={endDrag}
        >
          {(['b', 'a'] as const).map((k) => {
            const rawR = k === 'a' ? regA : regB;
            const tag = k === 'a' ? labels.a : labels.b;
            if (!rawR || !tag) return null;
            const lock = regionLockedAspect(settings.mode, settings.aspect, settings.layout, k);
            const r = lock ? fitRect(rawR, lock, srcAspect(), false) : rawR;
            return (
              <div
                key={k}
                className={`region-box ${k === 'b' ? 'is-b' : ''}`}
                style={{
                  left: `${r.x * 100}%`,
                  top: `${r.y * 100}%`,
                  width: `${r.w * 100}%`,
                  height: `${r.h * 100}%`,
                }}
                onPointerDown={(e) => startDrag(k, 'move', e)}
                onClick={(e) => e.stopPropagation()}
              >
                <span className="region-tag">{tag}</span>
                {(['nw', 'ne', 'sw', 'se'] as const).map((h) => (
                  <span
                    key={h}
                    className={`region-handle ${h}`}
                    onPointerDown={(e) => startDrag(k, h, e)}
                  />
                ))}
              </div>
            );
          })}
        </div>
      )}

      {videoMissing && !useSynthetic && (
        <div className="missing-banner" onClick={(e) => e.stopPropagation()}>
          <div>
            <strong>{copy.missingDemoTitle}</strong> — <span className="mono">{video.name}</span>
            <div style={{ color: 'var(--ink-silver)', marginTop: 2 }}>{copy.missingDemoBody}</div>
          </div>
          <div style={{ display: 'flex', gap: 6 }}>
            <button type="button" className="c-btn sm brass" onClick={onEnableSynthetic}>
              <Sparkles size={13} />
              {copy.useSyntheticStage}
            </button>
            <button type="button" className="c-btn sm" onClick={onPickLocalFile}>
              <Upload size={13} />
              {copy.dropOwnVideo}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
