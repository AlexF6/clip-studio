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
  locale: 'en' | 'es';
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
  locale,
}) => {
  const waveCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [dragMode, setDragMode] = useState<'none' | 'playhead' | 'start' | 'end'>('none');

  const safeDur = Math.max(0.5, duration);

  const snapTime = (t: number, edge: 'start' | 'end'): number => {
    if (!snapWords || !words.length) return t;
    let best = t;
    let bestDist = 0.25;
    for (const w of words) {
      const cand = edge === 'start' ? w.start : w.end;
      const d = Math.abs(cand - t);
      if (d < bestDist) {
        bestDist = d;
        best = cand;
      }
    }
    return best;
  };

  // Draw crisp vertical-bar emerald waveform rail
  useEffect(() => {
    const cv = waveCanvasRef.current;
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;

    const w = cv.clientWidth || 720;
    const h = cv.clientHeight || 34;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    if (cv.width !== Math.round(w * dpr) || cv.height !== Math.round(h * dpr)) {
      cv.width = Math.round(w * dpr);
      cv.height = Math.round(h * dpr);
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const xIn = clamp(start / safeDur, 0, 1) * w;
    const xOut = clamp(end / safeDur, 0, 1) * w;
    const xCur = clamp(currentTime / safeDur, 0, 1) * w;

    // Subtle amber fill inside active cut range
    ctx.fillStyle = 'rgba(233, 180, 76, 0.09)';
    ctx.fillRect(xIn, 0, Math.max(2, xOut - xIn), h);

    // Dense vertical acoustic bars across full width
    const barStep = 4;
    const bars = Math.floor(w / barStep);
    for (let i = 0; i < bars; i++) {
      const frac = i / Math.max(1, bars - 1);
      const t = frac * safeDur;
      const idx = Math.floor(frac * Math.max(0, wave.length - 1));
      const amp = wave.length ? wave[idx] : 0.28 + 0.16 * Math.sin(i * 0.45);
      const bh = Math.max(5, Math.min(h - 6, amp * (h - 6) * 1.15));
      const x = i * barStep + 1;
      const y = (h - bh) / 2;
      const inRange = t >= start && t <= end;
      ctx.fillStyle = inRange ? 'rgba(233, 180, 76, 0.42)' : 'rgba(255, 255, 255, 0.12)';
      ctx.fillRect(x, y, 2, bh);
    }

    // Crisp amber outline around active cut range
    ctx.strokeStyle = '#e9b44c';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.roundRect(xIn + 0.7, 0.7, Math.max(4, xOut - xIn - 1.4), h - 1.4, 5);
    ctx.stroke();

    // Clean white playhead needle
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(xCur - 1, 1, 2, h - 2);
  }, [wave, safeDur, start, end, currentTime]);

  const timeFromClientX = (clientX: number, el: HTMLElement): number => {
    const r = el.getBoundingClientRect();
    return clamp(((clientX - r.left) / Math.max(1, r.width)) * safeDur, 0, safeDur);
  };

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const r = el.getBoundingClientRect();
    const px = e.clientX - r.left;
    const xIn = (start / safeDur) * r.width;
    const xOut = (end / safeDur) * r.width;

    if (Math.abs(px - xIn) < 12) {
      setDragMode('start');
      return;
    }
    if (Math.abs(px - xOut) < 12) {
      setDragMode('end');
      return;
    }
    setDragMode('playhead');
    onSeek(timeFromClientX(e.clientX, el));
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (dragMode === 'none') return;
    const t = timeFromClientX(e.clientX, e.currentTarget);
    if (dragMode === 'playhead') {
      onSeek(t);
    } else if (dragMode === 'start') {
      const snapped = clamp(snapTime(t, 'start'), 0, end - 0.5);
      onChangeRange(snapped, end);
      onSeek(snapped);
    } else if (dragMode === 'end') {
      const snapped = clamp(snapTime(t, 'end'), start + 0.5, safeDur);
      onChangeRange(start, snapped);
      onSeek(snapped);
    }
  };

  const visibleWords = useMemo(() => words.slice(0, 36), [words]);
  const es = locale === 'es';

  return (
    <div className="minimal-timeline">
      {/* Row 1: Play + Timecode + IN/OUT + Play Cut + Loop + Right quick text actions */}
      <div className="tl-top">
        <div className="tl-left">
          <button
            type="button"
            className="tl-play-btn"
            onClick={onTogglePlay}
            aria-label={playing ? 'Pause' : 'Play'}
          >
            {playing ? <Pause size={14} fill="currentColor" /> : <Play size={14} fill="currentColor" style={{ marginLeft: 2 }} />}
          </button>

          <span className="tl-timecode mono">
            {fmtTime(currentTime)} <span>/ {fmtTime(duration)}</span>
          </span>

          <button
            type="button"
            className="tl-mark-btn is-in"
            onClick={() => onChangeRange(clamp(currentTime, 0, end - 0.5), end)}
            title={es ? 'Marcar entrada (I)' : 'Mark in (I)'}
          >
            <span>{es ? 'Entrada' : 'In'}</span>
            <span className="mono tl-mark-val">{fmtTime(start)}</span>
            <kbd>I</kbd>
          </button>

          <button
            type="button"
            className="tl-mark-btn is-out"
            onClick={() => onChangeRange(start, clamp(currentTime, start + 0.5, safeDur))}
            title={es ? 'Marcar salida (O)' : 'Mark out (O)'}
          >
            <span>{es ? 'Salida' : 'Out'}</span>
            <span className="mono tl-mark-val">{fmtTime(end)}</span>
            <kbd>O</kbd>
          </button>

          <button
            type="button"
            className="tl-mark-btn"
            onClick={onPlayRange}
            title={es ? 'Reproducir corte (P)' : 'Play cut (P)'}
          >
            <Scissors size={11} />
            <span>{es ? 'Ver corte' : 'Play cut'}</span>
            <kbd>P</kbd>
          </button>

          <button
            type="button"
            className={`tl-mark-btn ${loopRange ? 'is-loop-on' : ''}`}
            aria-pressed={loopRange}
            onClick={onToggleLoop}
            title={es ? 'Bucle en el corte' : 'Loop cut range'}
          >
            <Repeat size={11} />
            <span>{es ? 'Bucle' : 'Loop'}</span>
          </button>
        </div>

        <div className="tl-right">
          <span className="tl-clip-dur mono">
            {(end - start).toFixed(1)}s
          </span>
          <button type="button" className="tl-text-action" onClick={onSnapToSentences}>
            {es ? 'Frases completas' : 'Full sentences'}
          </button>
          <button
            type="button"
            className={`tl-text-action ${snapWords ? 'is-on' : ''}`}
            aria-pressed={snapWords}
            onClick={onToggleSnap}
          >
            {es ? 'Ajustar a palabras' : 'Snap to words'}
          </button>
        </div>
      </div>

      {/* Row 2: Emerald-bordered acoustic waveform scrubber */}
      <div className="tl-wave-wrap">
        <canvas
          ref={waveCanvasRef}
          className="tl-wave-canvas"
          role="slider"
          tabIndex={0}
          aria-label={es ? 'Línea de tiempo de audio' : 'Audio waveform timeline'}
          aria-valuemin={0}
          aria-valuemax={Number(safeDur.toFixed(1))}
          aria-valuenow={Number(currentTime.toFixed(1))}
          aria-valuetext={`${fmtTime(currentTime)} / ${fmtTime(safeDur)}`}
          onKeyDown={(e) => {
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              onSeek(clamp(currentTime - (e.shiftKey ? 2 : 0.25), 0, safeDur));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              onSeek(clamp(currentTime + (e.shiftKey ? 2 : 0.25), 0, safeDur));
            } else if (e.key === 'Home') {
              e.preventDefault();
              onSeek(0);
            } else if (e.key === 'End') {
              e.preventDefault();
              onSeek(safeDur);
            }
          }}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={() => setDragMode('none')}
          onPointerCancel={() => setDragMode('none')}
        />
      </div>

      {/* Row 3: Interactive clickable word chips */}
      {visibleWords.length > 0 && (
        <div className="tl-words-strip" role="list" aria-label="Transcript words">
          {visibleWords.map((w, idx) => {
            const isCurrent = currentTime >= w.start && currentTime < w.end;
            const inRange = w.end > start + 0.02 && w.start < end - 0.02;
            return (
              <button
                key={`${w.start}-${idx}`}
                type="button"
                className={`tl-word-chip ${inRange ? 'in-range' : ''} ${isCurrent ? 'is-current' : ''}`}
                onClick={(e) => {
                  if (e.shiftKey) {
                    onChangeRange(Math.min(start, w.start), Math.max(end, w.end));
                  } else {
                    onSeek(w.start);
                  }
                }}
              >
                {w.word}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
};
