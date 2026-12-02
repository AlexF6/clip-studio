import {
  DEFAULT_CORRECTIONS,
  DEFAULT_PRESETS,
  DEMO_TRACKS,
  DEMO_TRANSCRIPTS,
  DEMO_VIDEOS,
} from '../data/demoCatalog';
import { extractBrowserWaveform, syntheticWaveform } from '../engine/waveform';
import { detectCameraRectsInFrame, trackVideoWithYunetOnnx } from '../engine/yunet';
import type {
  AspectKey,
  Rect,
  SpeakerTrack,
  StudioSettings,
  StylePreset,
  SystemCapabilities,
  TranscriptResult,
  VideoItem,
} from '../types';

const CORRECTIONS_STORAGE_KEY = 'clips.web.corrections.v1';

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: init?.body && !(init.body instanceof FormData) ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
  return res.json() as Promise<T>;
}

export async function detectRuntime(): Promise<SystemCapabilities> {
  try {
    const controller = new AbortController();
    const timer = window.setTimeout(() => controller.abort(), 900);
    const sys = await fetchJson<{ gpu?: { available?: boolean; name?: string } }>('/api/system', {
      signal: controller.signal,
    });
    window.clearTimeout(timer);
    return {
      runtime: 'local-api',
      gpuAvailable: Boolean(sys.gpu?.available),
      gpuName: sys.gpu?.name || null,
      onnxReady: true,
    };
  } catch {
    return {
      runtime: 'browser-demo',
      gpuAvailable: false,
      gpuName: null,
      onnxReady: true,
    };
  }
}

export async function fetchPresets(runtime: SystemCapabilities['runtime']): Promise<Record<string, StylePreset>> {
  if (runtime === 'local-api') {
    try {
      const remote = await fetchJson<Record<string, StylePreset>>('/api/presets');
      if (Object.keys(remote).length > 0) return remote;
    } catch {
      // Fallback to built-in presets
    }
  }
  return DEFAULT_PRESETS;
}

export async function fetchVideos(runtime: SystemCapabilities['runtime']): Promise<VideoItem[]> {
  if (runtime === 'local-api') {
    try {
      const list = await fetchJson<
        Array<{ name: string; size: number; mtime: number; width?: number; height?: number; fps?: number; duration?: number }>
      >('/api/videos');
      if (list.length > 0) {
        return list.map((v) => ({
          id: v.name,
          name: v.name,
          title: v.name.replace(/\.[^.]+$/, ''),
          url: `/media/input/${encodeURIComponent(v.name)}`,
          size: v.size,
          mtime: v.mtime,
          width: v.width || 1280,
          height: v.height || 720,
          fps: v.fps || 30,
          duration: v.duration || 0,
        }));
      }
    } catch {
      // Fallback to demo catalog
    }
  }
  return DEMO_VIDEOS;
}

export async function fetchTranscript(
  runtime: SystemCapabilities['runtime'],
  video: VideoItem,
  model: string,
  language: string,
): Promise<TranscriptResult | null> {
  if (runtime === 'local-api' && !video.isLocalUpload && !video.isDemo) {
    try {
      const res = await fetchJson<{ transcript: TranscriptResult | null }>(
        `/api/transcript?video=${encodeURIComponent(video.name)}&model=${encodeURIComponent(model)}&language=${encodeURIComponent(language)}`,
      );
      return res.transcript;
    } catch {
      return null;
    }
  }
  const preset = DEMO_TRANSCRIPTS[video.name];
  return preset ? structuredClone(preset) : null;
}

export async function fetchWaveform(
  runtime: SystemCapabilities['runtime'],
  video: VideoItem,
): Promise<{ rate: number; peaks: Uint8Array }> {
  if (runtime === 'local-api' && !video.isLocalUpload && !video.isDemo) {
    try {
      const res = await fetchJson<{ rate: number; peaks: string }>(
        `/api/waveform?video=${encodeURIComponent(video.name)}`,
      );
      if (res.peaks) {
        const bytes = Uint8Array.from(atob(res.peaks), (c) => c.charCodeAt(0));
        return { rate: res.rate, peaks: bytes };
      }
    } catch {
      // Fallback to browser audio decode
    }
  }
  try {
    return await extractBrowserWaveform(video.url, 25);
  } catch {
    return syntheticWaveform(video.duration || 10, 25);
  }
}

export async function computeTrack(opts: {
  runtime: SystemCapabilities['runtime'];
  video: VideoItem;
  start: number;
  end: number;
  aspect: AspectKey;
  forceOnnx?: boolean;
  onProgress?: (f: number) => void;
}): Promise<SpeakerTrack> {
  const { runtime, video, start, end, aspect, forceOnnx, onProgress } = opts;

  if (runtime === 'local-api' && !video.isLocalUpload && !video.isDemo && !forceOnnx) {
    const res = await fetchJson<SpeakerTrack>(
      `/api/track?video=${encodeURIComponent(video.name)}&start=${start}&end=${end}&aspect=${encodeURIComponent(aspect)}`,
    );
    return { ...res, engine: 'yunet-opencv' };
  }

  if (!forceOnnx && DEMO_TRACKS[video.name]) {
    const base = DEMO_TRACKS[video.name];
    return {
      ...base,
      start,
      end,
      keyframes: base.keyframes.map((k) => ({ ...k })),
      samples: base.samples.map((s) => ({ ...s, faces: s.faces.map((f) => ({ ...f })) })),
    };
  }

  return trackVideoWithYunetOnnx({
    videoUrl: video.url,
    start,
    end,
    aspect,
    onProgress,
  });
}

export async function detectFacesAtFrame(
  runtime: SystemCapabilities['runtime'],
  video: VideoItem,
  videoEl: HTMLVideoElement | null,
  t: number,
): Promise<Rect[]> {
  if (runtime === 'local-api' && !video.isLocalUpload && !video.isDemo) {
    try {
      return await fetchJson<Rect[]>(`/api/faces?video=${encodeURIComponent(video.name)}&t=${t.toFixed(2)}`);
    } catch {
      // Fallback to browser ONNX
    }
  }
  if (videoEl && videoEl.readyState >= 2 && videoEl.videoWidth > 0) {
    try {
      const detected = await detectCameraRectsInFrame(videoEl);
      if (detected.length) return detected;
    } catch {
      // Fallback to preset face coordinates if synthetic stage is active
    }
  }
  const fallbackTrack = DEMO_TRACKS[video.name];
  if (fallbackTrack?.samples.length) {
    const nearest = fallbackTrack.samples.reduce((best, s) =>
      Math.abs(s.t - t) < Math.abs(best.t - t) ? s : best,
    );
    return nearest.faces.map((f) => ({
      x: Math.max(0, Number((f.x - f.w * 0.8).toFixed(4))),
      y: Math.max(0, Number((f.y - f.h * 0.4).toFixed(4))),
      w: Math.min(1, Number((f.w * 2.6).toFixed(4))),
      h: Math.min(1, Number((f.h * 2.4).toFixed(4))),
    }));
  }
  return [];
}

export async function loadCorrections(runtime: SystemCapabilities['runtime']): Promise<Record<string, string>> {
  if (runtime === 'local-api') {
    try {
      return await fetchJson<Record<string, string>>('/api/corrections');
    } catch {
      // Fallback
    }
  }
  try {
    const saved = localStorage.getItem(CORRECTIONS_STORAGE_KEY);
    if (saved) return JSON.parse(saved) as Record<string, string>;
  } catch {
    // ignore
  }
  return { ...DEFAULT_CORRECTIONS };
}

export async function saveCorrections(
  runtime: SystemCapabilities['runtime'],
  rules: Record<string, string>,
): Promise<Record<string, string>> {
  if (runtime === 'local-api') {
    try {
      return await fetchJson<Record<string, string>>('/api/corrections', {
        method: 'PUT',
        body: JSON.stringify(rules),
      });
    } catch {
      // Fallback to localStorage
    }
  }
  try {
    localStorage.setItem(CORRECTIONS_STORAGE_KEY, JSON.stringify(rules));
  } catch {
    // ignore
  }
  return rules;
}

export async function queueLocalRender(
  video: VideoItem,
  start: number,
  end: number,
  settings: StudioSettings,
): Promise<{ id: string }> {
  return fetchJson<{ id: string }>('/api/jobs', {
    method: 'POST',
    body: JSON.stringify({
      kind: 'render',
      video: video.name,
      start,
      end,
      mode: settings.mode,
      style: settings.style,
      hook: settings.hook || null,
      hook_duration: settings.hook_duration,
      watermark: settings.watermark || null,
      progress_bar: settings.progress_bar,
      aspect: settings.aspect,
      layout: settings.layout,
      model: settings.model,
      language: settings.language,
      engine: settings.engine,
    }),
  });
}
