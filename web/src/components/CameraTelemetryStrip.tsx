import React, { useEffect, useRef } from 'react';
import type { FramingMode, SpeakerTrack } from '../types';
import { clamp, evaluateCameraX } from '../engine/framing';

interface CameraTelemetryStripProps {
  track: SpeakerTrack | null;
  mode: FramingMode;
  currentTime: number;
  start: number;
  end: number;
  onSeek: (t: number) => void;
  locale: 'en' | 'es';
}

/**
 * Interactive real-time Camera Trajectory Oscilloscope + Neural Telemetry bar.
 * Visualizes smoothed cam_x(t) keyframes, active-speaker locks, and mouth-motion energy.
 */
export const CameraTelemetryStrip: React.FC<CameraTelemetryStripProps> = ({
  track,
  mode,
  currentTime,
  start,
  end,
  onSeek,
  locale,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const span = Math.max(0.5, end - start);
  const tRel = clamp(currentTime - start, 0, span);

  const activeSample = track?.samples?.length
    ? track.samples.reduce((best, s) => (Math.abs(s.t - tRel) < Math.abs(best.t - tRel) ? s : best))
    : null;
  const activeFace = activeSample?.faces.find((f) => f.active) ?? activeSample?.faces[0] ?? null;
  const facesCount = activeSample?.faces.length ?? 0;

  const evalX = track ? evaluateCameraX(track, tRel) : null;
  const camNorm =
    evalX !== null && track && track.src_width > 0
      ? clamp((evalX + track.crop_width * 0.5) / track.src_width, 0, 1)
      : 0.5;

  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const w = cv.clientWidth || 360;
    const h = cv.clientHeight || 34;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    // Subtle calibration center-line & L/R rails
    ctx.strokeStyle = 'rgba(242, 244, 247, 0.08)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(0, h / 2);
    ctx.lineTo(w, h / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Draw smoothed cam_x(t) trajectory curve across [0..span]
    if (track && track.src_width > 0) {
      const steps = 96;
      const pts: Array<[number, number]> = [];
      for (let i = 0; i <= steps; i++) {
        const frac = i / steps;
        const t = frac * span;
        const cx = evaluateCameraX(track, t);
        const norm = cx !== null ? clamp((cx + track.crop_width * 0.5) / track.src_width, 0.08, 0.92) : 0.5;
        pts.push([frac * w, h - (norm * (h - 8) + 4)]);
      }

      // Soft amber gradient fill under curve
      const grad = ctx.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, mode === 'smart_crop' ? 'rgba(233, 180, 76, 0.28)' : 'rgba(154, 164, 178, 0.16)');
      grad.addColorStop(1, 'rgba(233, 180, 76, 0.0)');
      ctx.beginPath();
      ctx.moveTo(pts[0][0], h);
      for (const [px, py] of pts) ctx.lineTo(px, py);
      ctx.lineTo(pts[pts.length - 1][0], h);
      ctx.closePath();
      ctx.fillStyle = grad;
      ctx.fill();

      // Main tungsten amber trajectory stroke
      ctx.beginPath();
      pts.forEach(([px, py], idx) => (idx === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
      ctx.strokeStyle = mode === 'smart_crop' ? '#e9b44c' : 'rgba(154, 164, 178, 0.45)';
      ctx.lineWidth = 1.8;
      ctx.stroke();

      // Keyframe nodes along the curve
      for (const kf of track.keyframes) {
        const x = clamp(kf.t / span, 0, 1) * w;
        const norm = clamp((kf.x + track.crop_width * 0.5) / track.src_width, 0.08, 0.92);
        const y = h - (norm * (h - 8) + 4);
        ctx.fillStyle = '#2dd4a0';
        ctx.beginPath();
        ctx.arc(x, y, 2.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    // Current playhead needle + live node
    const curX = clamp(tRel / span, 0, 1) * w;
    const curY = h - (clamp(camNorm, 0.08, 0.92) * (h - 8) + 4);
    ctx.strokeStyle = 'rgba(242, 244, 247, 0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(curX, 0);
    ctx.lineTo(curX, h);
    ctx.stroke();

    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(curX, curY, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#080b10';
    ctx.lineWidth = 1.4;
    ctx.stroke();
  }, [track, mode, tRel, span, camNorm]);

  const handleClick = (e: React.MouseEvent<HTMLCanvasElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    onSeek(start + frac * span);
  };

  return (
    <div className="telemetry-strip">
      <div className="telemetry-metrics">
        <span className="tel-chip is-live">
          <span className="tel-dot" />
          {facesCount > 0
            ? `${facesCount} ${locale === 'es' ? (facesCount === 1 ? 'ROSTRO' : 'ROSTROS') : facesCount === 1 ? 'FACE' : 'FACES'}`
            : 'SCAN'}
        </span>
        <span className="tel-chip">
          PAN <strong>{Math.round(camNorm * 100)}%</strong>
        </span>
        {activeFace?.score ? (
          <span className="tel-chip">
            LOCK <strong>{Math.round(activeFace.score * 100)}%</strong>
          </span>
        ) : null}
        {track?.keyframes?.length ? (
          <span className="tel-chip">
            KF <strong>{track.keyframes.length}</strong>
          </span>
        ) : null}
      </div>

      <div className="telemetry-scope-wrap" title={locale === 'es' ? 'Trayectoria suavizada de cámara (clic para saltar)' : 'Smoothed camera trajectory (click to scrub)'}>
        <span className="scope-axis-label">L</span>
        <canvas
          ref={canvasRef}
          className="telemetry-scope"
          role="img"
          aria-label={locale === 'es' ? 'Osciloscopio de trayectoria de cámara' : 'Camera trajectory oscilloscope'}
          onClick={handleClick}
        />
        <span className="scope-axis-label">R</span>
      </div>
    </div>
  );
};
