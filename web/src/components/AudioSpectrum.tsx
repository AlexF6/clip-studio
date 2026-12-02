import React, { useEffect, useRef } from 'react';

interface AudioSpectrumProps {
  currentTime: number;
  duration: number;
  isPlaying: boolean;
  peaks: number[];
  analyser: AnalyserNode | null;
}

export const AudioSpectrum: React.FC<AudioSpectrumProps> = ({
  currentTime,
  duration,
  isPlaying,
  peaks,
  analyser,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const smoothedRef = useRef<Float32Array>(new Float32Array(32));

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const W = 286;
    const H = 22;
    canvas.width = W * dpr;
    canvas.height = H * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    let rafId = 0;
    const freqData = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

    const draw = () => {
      ctx.clearRect(0, 0, W, H);
      const bars = 32;
      const gap = 3;
      const barW = (W - gap * (bars - 1)) / bars;
      const smoothed = smoothedRef.current;

      let hasLiveAudio = false;
      if (analyser && freqData && isPlaying) {
        analyser.getByteFrequencyData(freqData);
        let sum = 0;
        for (let i = 0; i < 40; i++) sum += freqData[i] || 0;
        hasLiveAudio = sum > 20;
      }

      const normT = duration > 0 ? Math.max(0, Math.min(1, currentTime / duration)) : 0;
      const peakIdx = Math.floor(normT * Math.max(0, peaks.length - 1));
      const localPeak = peaks[peakIdx] ?? 0.2;

      for (let i = 0; i < bars; i++) {
        let target = 0.07;
        if (hasLiveAudio && freqData) {
          const bin = Math.min(freqData.length - 1, Math.floor((i / bars) * (freqData.length * 0.45)));
          target = Math.max(0.08, freqData[bin] / 255);
        } else if (isPlaying) {
          // Speech-envelope harmonic fallback synced to real extracted waveform peaks
          const centerDist = Math.abs(i / (bars - 1) - 0.5) * 2;
          const arch = Math.pow(1 - centerDist * 0.72, 1.3);
          const ripple = 0.58 + 0.42 * Math.sin(currentTime * 19 + i * 0.75);
          target = Math.max(0.08, Math.min(1, localPeak * arch * ripple * 1.25));
        } else {
          // Resting subtle calibration trace
          const p = peaks[Math.floor((i / bars) * Math.max(1, peaks.length - 1))] ?? 0.15;
          target = 0.08 + p * 0.22;
        }

        smoothed[i] += (target - smoothed[i]) * (isPlaying ? 0.34 : 0.14);
        const h = Math.max(2, smoothed[i] * (H - 2));
        const x = i * (barW + gap);
        const y = (H - h) / 2;

        const isHot = smoothed[i] > 0.72;
        ctx.fillStyle = isHot
          ? '#34d399'
          : isPlaying
            ? `rgba(244, 245, 247, ${0.35 + smoothed[i] * 0.65})`
            : 'rgba(154, 164, 178, 0.28)';
        ctx.beginPath();
        ctx.roundRect(x, y, barW, h, 1.5);
        ctx.fill();
      }

      if (isPlaying) {
        rafId = requestAnimationFrame(draw);
      }
    };

    draw();
    return () => {
      if (rafId) cancelAnimationFrame(rafId);
    };
  }, [currentTime, duration, isPlaying, peaks, analyser]);

  return <canvas ref={canvasRef} className="audio-meter-canvas" aria-hidden="true" />;
};
