import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Pause, Play, Repeat, Scissors } from 'lucide-react';
import type { Copy } from '../i18n';
import type { WordItem } from '../types';
import { clamp } from '../engine/framing';

export function fmtTime(sec: number): string {
  const s = Math.max(0, Number.isFinite(sec) ? sec : 0);
  const m = Math.floor(s / 60);
  const rem = s - m * 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

interface TimelineDeckProps {
  duration: number;
  currentTime: number;
  start: number;
  end: number;
  playing: boolean;
  loopRange: boolean;
  snapWords: boolean;
  wave: number[];
  words: WordItem[];
  onSeek: (t: number) => void;
  onTogglePlay: () => void;
  onPlayRange: () => void;
  onChangeRange: (start: number, end: number) => void;
  onToggleLoop: () => void;
  onToggleSnap: () => void;
  onSnapToSentences: () => void;
  copy: Copy;
}

export const TimelineDeck: React.FC<TimelineDeckProps> = ({
  duration,
  currentTime,
  start,
  end,
  playing,
  loopRange,
  snapWords,
  wave,
  words,
  onSeek,
  onTogglePlay,
  onPlayRange,
  onChangeRange,
  onToggleLoop,
  onToggleSnap,
  onSnapToSentences,
  copy,
}) => {
  const ovCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const zoomCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [zoomDrag, setZoomDrag] = useState<'none' | 'playhead' | 'start' | 'end'>('none');
  const [hoverInfo, setHoverInfo] = useState<{ x: number; text: string; time: number } | null>(null);

  const viewWindow = useMemo(() => {
    const dur = Math.max(1, duration);
    if (dur <= 28) return { start: 0, end: dur };
    const span = clamp((end - start) * 2.2, 16, Math.min(90, dur));
    const center = (start + end) / 2;
    let s = center - span / 2;
    let e = center + span / 2;
    if (s < 0) {
      e -= s;
      s = 0;
    }
    if (e > dur) {
      s = Math.max(0, s - (e - dur));
      e = dur;
    }
    return { start: s, end: e };
  }, [duration, start, end]);

  const snapTime = (t: number, edge: 'start' | 'end'): number => {
    if (!snapWords || !words.length) return t;
    let best = t;
    let bestD = 0.25;
    for (const w of words) {
      const target = edge === 'start' ? w.start : w.end;
      const d = Math.abs(target - t);
      if (d < bestD) {
        bestD = d;
        best = target;
      }
    }
    return best;
  };

  // Overview waveform
  useEffect(() => {
    const c = ovCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.clientWidth || 640;
    const h = c.clientHeight || 22;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = w * dpr;
    c.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const mid = h / 2;
    const n = wave.length || 1;
    const barW = Math.max(1, w / n);
    for (let i = 0; i < n; i++) {
      const t = (i / n) * duration;
      const inRange = t >= start && t <= end;
      const amp = (wave[i] ?? 0.1) * (h * 0.44);
      ctx.fillStyle = inRange ? 'rgba(244, 245, 247, 0.72)' : 'rgba(154, 164, 178, 0.24)';
      ctx.fillRect(i * barW, mid - amp, Math.max(1, barW - 0.5), Math.max(1.5, amp * 2));
    }
  }, [wave, duration, start, end]);

  // Zoomed magnetic waveform + word chips + IN/OUT blades + playhead
  useEffect(() => {
    const c = zoomCanvasRef.current;
    if (!c) return;
    const ctx = c.getContext('2d');
    if (!ctx) return;
    const w = c.clientWidth || 640;
    const h = c.clientHeight || 76;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    c.width = w * dpr;
    c.height = h * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const span = Math.max(0.1, viewWindow.end - viewWindow.start);
    const tToX = (t: number) => ((t - viewWindow.start) / span) * w;

    const xIn = tToX(start);
    const xOut = tToX(end);

    ctx.fillStyle = 'rgba(4, 6, 10, 0.44)';
    ctx.fillRect(0, 0, Math.max(0, xIn), h);
    ctx.fillRect(Math.min(w, xOut), 0, Math.max(0, w - xOut), h);

    ctx.fillStyle = 'rgba(244, 245, 247, 0.08)';
    ctx.fillRect(Math.max(0, xIn), 0, Math.max(0, Math.min(w, xOut) - Math.max(0, xIn)), h);

    // Word cadence pills along top rail
    ctx.font = '600 10.5px "Archivo", sans-serif';
    for (const word of words) {
      if (word.end < viewWindow.start || word.start > viewWindow.end) continue;
      const wx = tToX(word.start);
      const ww = Math.max(2, tToX(word.end) - wx);
      const isSpoken = currentTime >= word.start && currentTime <= word.end;
      ctx.fillStyle = isSpoken
        ? 'rgba(244, 245, 247, 0.28)'
        : 'rgba(242, 244, 247, 0.045)';
      ctx.beginPath();
      ctx.roundRect(wx + 1, 5, Math.max(2, ww - 2), 18, 4);
      ctx.fill();
      if (ww > 26) {
        ctx.fillStyle = isSpoken ? '#ffffff' : '#9aa4b2';
        ctx.fillText(word.word.slice(0, Math.floor(ww / 6.2)), wx + 5, 17);
      }
    }

    // Center waveform band
    const waveTop = 27;
    const waveH = h - 32;
    const mid = waveTop + waveH / 2;
    const cols = Math.floor(w / 3);
    for (let i = 0; i < cols; i++) {
      const t = viewWindow.start + (i / cols) * span;
      const pIdx = clamp(Math.floor((t / Math.max(0.1, duration)) * wave.length), 0, Math.max(0, wave.length - 1));
      const v = wave[pIdx] ?? 0.1;
      const inRange = t >= start && t <= end;
      const passed = t <= currentTime && inRange;
      const amp = Math.max(2, v * (waveH * 0.45));
      ctx.fillStyle = passed
        ? '#f4f5f7'
        : inRange
          ? 'rgba(244, 245, 247, 0.46)'
          : 'rgba(154, 164, 178, 0.22)';
      ctx.beginPath();
      ctx.roundRect(i * 3, mid - amp, 2, amp * 2, 1);
      ctx.fill();
    }

    // IN handle (Signal emerald)
    ctx.fillStyle = '#34d399';
    ctx.fillRect(xIn - 1, 0, 2.5, h);
    ctx.beginPath();
    ctx.roundRect(xIn - 1, h - 18, 16, 15, [0, 4, 4, 0]);
    ctx.fill();
    ctx.fillStyle = '#05150e';
    ctx.font = '700 9px "JetBrains Mono", monospace';
    ctx.fillText('IN', xIn + 1.5, h - 7.5);

    // OUT handle (Cut coral)
    ctx.fillStyle = '#f2645a';
    ctx.fillRect(xOut - 1.5, 0, 2.5, h);
    ctx.beginPath();
    ctx.roundRect(xOut - 21, h - 18, 21, 15, [4, 0, 0, 4]);
    ctx.fill();
    ctx.fillStyle = '#1b0706';
    ctx.fillText('OUT', xOut - 19, h - 7.5);

    // Playhead laser
    const px = tToX(currentTime);
    ctx.fillStyle = '#f2f4f7';
    ctx.fillRect(px - 0.75, 0, 1.5, h);
    ctx.beginPath();
    ctx.moveTo(px - 5, 0);
    ctx.lineTo(px + 5, 0);
    ctx.lineTo(px, 7);
    ctx.closePath();
    ctx.fill();
  }, [wave, words, duration, currentTime, start, end, viewWindow]);

  const xToZoomTime = (clientX: number): number => {
    const c = zoomCanvasRef.current;
    if (!c) return 0;
    const rect = c.getBoundingClientRect();
    const frac = clamp((clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    return viewWindow.start + frac * (viewWindow.end - viewWindow.start);
  };

  const onZoomPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = zoomCanvasRef.current;
    if (!c) return;
    c.setPointerCapture(e.pointerId);
    const rect = c.getBoundingClientRect();
    const x = e.clientX - rect.left;
    const span = Math.max(0.1, viewWindow.end - viewWindow.start);
    const xIn = ((start - viewWindow.start) / span) * rect.width;
    const xOut = ((end - viewWindow.start) / span) * rect.width;

    if (Math.abs(x - xIn) < 16) {
      setZoomDrag('start');
    } else if (Math.abs(x - xOut) < 16) {
      setZoomDrag('end');
    } else {
      setZoomDrag('playhead');
      onSeek(xToZoomTime(e.clientX));
    }
  };

  const onZoomPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const c = zoomCanvasRef.current;
    if (!c) return;
    const rect = c.getBoundingClientRect();
    const t = xToZoomTime(e.clientX);
    const found = words.find((w) => t >= w.start && t <= w.end);
    setHoverInfo({ x: clamp(e.clientX - rect.left, 44, rect.width - 44), text: found?.word ?? '', time: t });

    if (zoomDrag === 'playhead') {
      onSeek(clamp(t, 0, duration));
    } else if (zoomDrag === 'start') {
      const snapped = snapTime(t, 'start');
      onChangeRange(clamp(snapped, 0, Math.max(0, end - 0.5)), end);
    } else if (zoomDrag === 'end') {
      const snapped = snapTime(t, 'end');
      onChangeRange(start, clamp(snapped, Math.min(duration, start + 0.5), duration));
    }
  };

  const onOverviewClick = (e: React.MouseEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = clamp((e.clientX - rect.left) / Math.max(1, rect.width), 0, 1);
    onSeek(frac * duration);
  };

  const clipLen = Math.max(0, end - start);

  return (
    <div className="timeline-deck">
      <div className="transport-row">
        <button
          type="button"
          className="play-orb"
          onClick={onTogglePlay}
          aria-label={playing ? 'Pause' : 'Play'}
          title="Play / Pause (Space)"
        >
          {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" />}
        </button>

        <div className="timecode-readout">
          {fmtTime(currentTime)} <span>/ {fmtTime(duration)}</span>
        </div>

        <button
          type="button"
          className="c-btn sm"
          onClick={() => onChangeRange(snapTime(currentTime, 'start'), end)}
        >
          <span className="dot-in" /> {copy.markIn} <kbd>I</kbd>
        </button>
        <button
          type="button"
          className="c-btn sm"
          onClick={() => onChangeRange(start, snapTime(currentTime, 'end'))}
        >
          <span className="dot-out" /> {copy.markOut} <kbd>O</kbd>
        </button>
        <button type="button" className="c-btn sm" onClick={onPlayRange}>
          <Play size={11} /> {copy.playRange} <kbd>P</kbd>
        </button>
        <button type="button" className="c-btn sm ghost" onClick={onSnapToSentences}>
          <Scissors size={12} /> {copy.snapSentences}
        </button>

        <div style={{ flex: 1 }} />

        <div className="range-footer">
          <span className="mono">
            <span className="dot-in" /> {fmtTime(start)} → <span className="dot-out" /> {fmtTime(end)} ·{' '}
            <strong>{clipLen.toFixed(1)}s</strong>
          </span>
          <label className="check-label">
            <input type="checkbox" checked={loopRange} onChange={onToggleLoop} />
            <Repeat size={11} /> Loop
          </label>
          <label className="check-label">
            <input type="checkbox" checked={snapWords} onChange={onToggleSnap} />
            {copy.snapWords}
          </label>
        </div>
      </div>

      <div className="overview-bar" onClick={onOverviewClick}>
        <canvas ref={ovCanvasRef} />
        {duration > 0 && (
          <>
            <div
              className="ov-range"
              style={{
                left: `${(start / duration) * 100}%`,
                width: `${((end - start) / duration) * 100}%`,
              }}
            />
            <div className="ov-playhead" style={{ left: `${(currentTime / duration) * 100}%` }} />
          </>
        )}
      </div>

      <div className="zoom-timeline">
        <canvas
          ref={zoomCanvasRef}
          onPointerDown={onZoomPointerDown}
          onPointerMove={onZoomPointerMove}
          onPointerUp={() => setZoomDrag('none')}
          onPointerLeave={() => {
            setZoomDrag('none');
            setHoverInfo(null);
          }}
        />
        {hoverInfo && (
          <div className="zoom-tip" style={{ left: hoverInfo.x }}>
            <span>{fmtTime(hoverInfo.time)}</span>
            {hoverInfo.text && <strong>{hoverInfo.text}</strong>}
          </div>
        )}
      </div>
    </div>
  );
};
