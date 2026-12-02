import {
  ASPECT_SIZES,
  type SpeakerTrack,
  type StudioSettings,
  type StylePreset,
  type WordItem,
} from '../types';
import { renderCompositeFrame } from './framing';

export interface ExportResult {
  blob: Blob;
  url: string;
  mimeType: string;
  extension: string;
  duration: number;
}

function pickRecorderMime(): { mimeType: string; extension: string } {
  const candidates = [
    { mimeType: 'video/mp4;codecs=avc1.42E01E,mp4a.40.2', extension: 'mp4' },
    { mimeType: 'video/webm;codecs=vp9,opus', extension: 'webm' },
    { mimeType: 'video/webm;codecs=vp8,opus', extension: 'webm' },
    { mimeType: 'video/webm', extension: 'webm' },
  ];
  for (const c of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(c.mimeType)) {
      return c;
    }
  }
  return { mimeType: '', extension: 'webm' };
}

export async function exportClipInBrowser(opts: {
  sourceVideoUrl: string | null;
  syntheticDraw?: (ctx: CanvasRenderingContext2D, w: number, h: number, t: number) => void;
  start: number;
  end: number;
  settings: StudioSettings;
  preset: StylePreset;
  words: WordItem[];
  track: SpeakerTrack | null;
  onProgress?: (fraction: number) => void;
}): Promise<ExportResult> {
  const { sourceVideoUrl, syntheticDraw, start, end, settings, preset, words, track, onProgress } = opts;
  const [tw, th] = ASPECT_SIZES[settings.aspect];
  // 720p vertical output keeps real-time MediaRecorder smooth on all laptops while looking razor-sharp
  const outW = 720;
  const outH = Math.round(outW * (th / tw));
  const duration = Math.max(0.5, end - start);

  const canvas = document.createElement('canvas');
  canvas.width = outW;
  canvas.height = outH;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas 2D unavailable');

  const { mimeType, extension } = pickRecorderMime();
  const stream = canvas.captureStream(30);

  let videoEl: HTMLVideoElement | null = null;
  let audioCtx: AudioContext | null = null;
  let synthCanvas: HTMLCanvasElement | null = null;
  let synthCtx: CanvasRenderingContext2D | null = null;

  if (sourceVideoUrl) {
    videoEl = document.createElement('video');
    videoEl.src = sourceVideoUrl;
    videoEl.crossOrigin = 'anonymous';
    videoEl.playsInline = true;
    videoEl.preload = 'auto';

    await new Promise<void>((resolve, reject) => {
      videoEl!.onloadeddata = () => resolve();
      videoEl!.onerror = () => reject(new Error('Could not load video for export'));
    });

    // Attach original audio track to the recorded stream via Web Audio
    try {
      const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtx = new AC();
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
      const srcNode = audioCtx.createMediaElementSource(videoEl);
      const dest = audioCtx.createMediaStreamDestination();
      srcNode.connect(dest);
      dest.stream.getAudioTracks().forEach((tr) => stream.addTrack(tr));
    } catch {
      // Fallback: video-only export if audio graph cannot attach
      videoEl.muted = true;
    }

    if (Math.abs(videoEl.currentTime - start) >= 0.005) {
      await new Promise<void>((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          window.clearTimeout(timer);
          videoEl!.removeEventListener('seeked', finish);
          resolve();
        };
        const timer = window.setTimeout(finish, 1500);
        videoEl!.addEventListener('seeked', finish, { once: true });
        videoEl!.currentTime = start;
      });
    }
  } else {
    synthCanvas = document.createElement('canvas');
    synthCanvas.width = 1280;
    synthCanvas.height = 720;
    synthCtx = synthCanvas.getContext('2d');
  }

  const chunks: Blob[] = [];
  const recorder = new MediaRecorder(stream, {
    ...(mimeType ? { mimeType } : {}),
    videoBitsPerSecond: 4_500_000,
  });
  recorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) chunks.push(e.data);
  };

  const stopped = new Promise<Blob>((resolve) => {
    recorder.onstop = () => resolve(new Blob(chunks, { type: mimeType || 'video/webm' }));
  });

  recorder.start(150);
  if (videoEl) {
    await videoEl.play();
  }

  const wallStart = performance.now();

  await new Promise<void>((resolve) => {
    const step = () => {
      const curT = videoEl ? videoEl.currentTime : start + (performance.now() - wallStart) / 1000;
      const progress = Math.min(1, Math.max(0, (curT - start) / duration));
      onProgress?.(progress);

      if (videoEl) {
        renderCompositeFrame({
          ctx,
          source: videoEl,
          srcW: videoEl.videoWidth || 1280,
          srcH: videoEl.videoHeight || 720,
          outW,
          outH,
          t: curT,
          start,
          end,
          settings,
          preset,
          words,
          track,
          safeZone: 'off',
        });
      } else if (synthCanvas && synthCtx && syntheticDraw) {
        syntheticDraw(synthCtx, synthCanvas.width, synthCanvas.height, curT);
        renderCompositeFrame({
          ctx,
          source: synthCanvas,
          srcW: synthCanvas.width,
          srcH: synthCanvas.height,
          outW,
          outH,
          t: curT,
          start,
          end,
          settings,
          preset,
          words,
          track,
          safeZone: 'off',
        });
      }

      if (curT >= end - 0.03 || (videoEl && videoEl.ended)) {
        resolve();
        return;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });

  if (videoEl) {
    videoEl.pause();
    videoEl.src = '';
  }
  recorder.stop();
  const blob = await stopped;
  stream.getTracks().forEach((tr) => tr.stop());
  await audioCtx?.close().catch(() => undefined);
  onProgress?.(1);

  return {
    blob,
    url: URL.createObjectURL(blob),
    mimeType: blob.type || mimeType || 'video/webm',
    extension,
    duration,
  };
}
