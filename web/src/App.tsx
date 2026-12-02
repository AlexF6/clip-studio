import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowUpDown,
  BookOpen,
  Check,
  Clapperboard,
  Copy as CopyIcon,
  Download,
  Edit3,
  Eye,
  EyeOff,
  Film,
  Flame,
  Play,
  RotateCcw,
  ScanFace,
  SlidersHorizontal,
  Sparkles,
  Terminal,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  computeTrack,
  detectFacesAtFrame,
  detectRuntime,
  fetchPresets,
  fetchTranscript,
  fetchVideos,
  fetchWaveform,
  loadCorrections,
  queueLocalRender,
  saveCorrections,
} from './adapters/studioAdapter';
import { AudioSpectrum } from './components/AudioSpectrum';
import { CameraTelemetryStrip } from './components/CameraTelemetryStrip';
import { DictionaryModal } from './components/DictionaryModal';
import { EditorialShowcase } from './components/EditorialShowcase';
import { SourceMonitor } from './components/SourceMonitor';
import { TimelineDeck, fmtTime } from './components/TimelineDeck';
import { DEFAULT_PRESETS, DEMO_VIDEOS } from './data/demoCatalog';
import { exportClipInBrowser } from './engine/exporter';
import { clamp, defaultRegions, renderCompositeFrame } from './engine/framing';
import {
  applyCorrections,
  buildCliCommand,
  findBestHighlights,
  generateAssText,
} from './engine/subtitles';
import { drawSyntheticScene } from './engine/syntheticStage';
import { COPY } from './i18n';
import {
  ASPECT_SIZES,
  LAYOUT_MODES,
  type AspectKey,
  type ExportedClip,
  type FramingMode,
  type HighlightCandidate,
  type LayoutParams,
  type Locale,
  type SafeZonePlatform,
  type SpeakerTrack,
  type StudioSettings,
  type StylePreset,
  type SystemCapabilities,
  type TranscriptResult,
  type VideoItem,
  type WordItem,
} from './types';

interface ToastItem {
  id: number;
  text: string;
  kind?: 'info' | 'success' | 'error';
  actionLabel?: string;
  onAction?: () => void;
}

const DEFAULT_LAYOUT: LayoutParams = {
  region_a: null,
  region_b: null,
  fit_a: 'cover',
  fit_b: 'cover',
  split: 0.5,
  pip_size: 0.34,
  pip_corner: 'tr',
  pip_shape: 'circle',
  bg_color: '#0e1015',
};

const DEFAULT_SETTINGS: StudioSettings = {
  aspect: '9:16',
  mode: 'smart_crop',
  style: 'hormozi',
  hook: '',
  hook_duration: 3.5,
  watermark: '@clips.studio',
  progress_bar: true,
  language: 'en',
  model: 'small',
  engine: 'auto',
  layout: { ...DEFAULT_LAYOUT },
};

const ALL_MODES: FramingMode[] = [
  'smart_crop',
  'split_screen',
  'blur_bg',
  'center_crop',
  'manual_crop',
  'fit_color',
  'stack',
  'pip',
];

const ASPECT_META: Array<{ key: AspectKey; sub: string }> = [
  { key: '9:16', sub: 'Reels · TikTok' },
  { key: '4:5', sub: 'Feed · IG' },
  { key: '1:1', sub: 'Square' },
];

function fmtBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export const App: React.FC = () => {
  const [locale, setLocale] = useState<Locale>(() =>
    navigator.language?.toLowerCase().startsWith('es') ? 'es' : 'en',
  );
  const copy = COPY[locale];

  const [tab, setTab] = useState<'editor' | 'exports'>('editor');
  const [drawerOpen, setDrawerOpen] = useState<boolean>(false);
  const [drawerTab, setDrawerTab] = useState<'style' | 'transcript' | 'highlights' | 'cli'>('style');
  const [caps, setCaps] = useState<SystemCapabilities>({
    runtime: 'browser-demo',
    gpuAvailable: false,
    gpuName: null,
    onnxReady: true,
  });

  const [presets, setPresets] = useState<Record<string, StylePreset>>(DEFAULT_PRESETS);
  const [videos, setVideos] = useState<VideoItem[]>(DEMO_VIDEOS);
  const [activeVideoId, setActiveVideoId] = useState<string>(DEMO_VIDEOS[0].id);
  const [videoMissing, setVideoMissing] = useState(false);
  const [useSynthetic, setUseSynthetic] = useState(false);

  const [duration, setDuration] = useState<number>(DEMO_VIDEOS[0].duration);
  const [currentTime, setCurrentTime] = useState<number>(0);
  const [playing, setPlaying] = useState<boolean>(false);
  const [loopRange, setLoopRange] = useState<boolean>(false);
  const [start, setStart] = useState<number>(0);
  const [end, setEnd] = useState<number>(DEMO_VIDEOS[0].duration);
  const [snapToWords, setSnapToWords] = useState<boolean>(true);

  const [settings, setSettings] = useState<StudioSettings>(() => ({
    ...DEFAULT_SETTINGS,
    mode: DEMO_VIDEOS[0].recommendedMode || 'smart_crop',
    style: DEMO_VIDEOS[0].recommendedStyle || 'hormozi',
    hook: DEMO_VIDEOS[0].recommendedHook || '',
    layout: { ...DEFAULT_LAYOUT, ...(DEMO_VIDEOS[0].recommendedLayout || {}) },
  }));

  const [cvHud, setCvHud] = useState<boolean>(true);
  const [safeZone, setSafeZone] = useState<SafeZonePlatform>('off');

  const [transcript, setTranscript] = useState<TranscriptResult | null>(null);
  const [corrections, setCorrections] = useState<Record<string, string>>({});
  const [showDict, setShowDict] = useState<boolean>(false);
  const [searchTerm, setSearchTerm] = useState<string>('');
  const [followPlayhead, setFollowPlayhead] = useState<boolean>(true);
  const [editingSegId, setEditingSegId] = useState<number | null>(null);
  const [editingText, setEditingText] = useState<string>('');

  const [wave, setWave] = useState<Uint8Array | null>(null);
  const [, setWaveRate] = useState<number>(25);

  const wavePeaks = useMemo(() => {
    if (!wave || !wave.length) return [];
    const out = new Array<number>(wave.length);
    for (let i = 0; i < wave.length; i++) out[i] = wave[i] / 255;
    return out;
  }, [wave]);

  const [track, setTrack] = useState<SpeakerTrack | null>(null);
  const [trackingBusy, setTrackingBusy] = useState<boolean>(false);
  const [trackProgress, setTrackProgress] = useState<number>(0);

  const [highlights, setHighlights] = useState<HighlightCandidate[]>([]);
  const [copiedCli, setCopiedCli] = useState<boolean>(false);
  const [dragOverUpload, setDragOverUpload] = useState<boolean>(false);

  const [exporting, setExporting] = useState<boolean>(false);
  const [exportProgress, setExportProgress] = useState<number>(0);
  const [exportsList, setExportsList] = useState<ExportedClip[]>([]);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const synthCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const outputCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ambilightCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const ambilightFrameRef = useRef(0);
  const masterChassisRef = useRef<HTMLDivElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const activeSegRowRef = useRef<HTMLDivElement | null>(null);
  const toastIdRef = useRef(1);
  const lastSynthTsRef = useRef<number | null>(null);

  const activeVideo = useMemo(
    () => videos.find((v) => v.id === activeVideoId) || videos[0],
    [videos, activeVideoId],
  );

  const activePreset = useMemo<StylePreset>(
    () => presets[settings.style] || DEFAULT_PRESETS.hormozi,
    [presets, settings.style],
  );

  const addToast = useCallback(
    (text: string, kind: ToastItem['kind'] = 'info', action?: { label: string; onClick: () => void }) => {
      const id = toastIdRef.current++;
      setToasts((prev) => [
        ...prev,
        { id, text, kind, actionLabel: action?.label, onAction: action?.onClick },
      ]);
      window.setTimeout(() => {
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 4800);
    },
    [],
  );

  // Detect Local FastAPI vs Browser Demo on mount
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const detected = await detectRuntime();
      if (cancelled) return;
      setCaps(detected);
      const [loadedPresets, loadedVideos, loadedRules] = await Promise.all([
        fetchPresets(detected.runtime),
        fetchVideos(detected.runtime),
        loadCorrections(detected.runtime),
      ]);
      if (cancelled) return;
      setPresets(loadedPresets);
      if (loadedVideos.length) {
        setVideos(loadedVideos);
        setActiveVideoId(loadedVideos[0].id);
      }
      setCorrections(loadedRules);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // Load transcript, waveform, and initial track whenever activeVideo changes
  useEffect(() => {
    let cancelled = false;
    setVideoMissing(false);
    setUseSynthetic(false);
    setPlaying(false);
    setLoopRange(false);
    setCurrentTime(0);
    setEditingSegId(null);

    const baseDur = activeVideo.duration || 8;
    setDuration(baseDur);
    setStart(0);
    setEnd(baseDur);

    setSettings((prev) => ({
      ...prev,
      mode: activeVideo.recommendedMode || prev.mode,
      style: activeVideo.recommendedStyle || prev.style,
      hook: activeVideo.recommendedHook ?? prev.hook,
      layout: {
        ...DEFAULT_LAYOUT,
        ...(activeVideo.recommendedLayout || {}),
      },
    }));

    (async () => {
      const [tr, wf] = await Promise.all([
        fetchTranscript(caps.runtime, activeVideo, settings.model, settings.language),
        fetchWaveform(caps.runtime, activeVideo),
      ]);
      if (cancelled) return;
      setTranscript(tr);
      setWave(wf.peaks);
      setWaveRate(wf.rate);
      if (tr) {
        setHighlights(findBestHighlights(tr, 3, Math.min(3.5, Math.max(2, baseDur * 0.35)), 58));
      } else {
        setHighlights([]);
      }

      try {
        const initialTrack = await computeTrack({
          runtime: caps.runtime,
          video: activeVideo,
          start: 0,
          end: baseDur,
          aspect: settings.aspect,
          forceOnnx: false,
        });
        if (!cancelled) setTrack(initialTrack);
      } catch {
        if (!cancelled) setTrack(null);
      }
    })();

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeVideo.id, caps.runtime]);

  // All words across the transcript (with dictionary corrections applied)
  const allWords = useMemo<WordItem[]>(() => {
    if (!transcript) return [];
    const raw: WordItem[] = [];
    for (const seg of transcript.segments) {
      if (seg.words?.length) {
        raw.push(...seg.words);
      } else {
        const toks = seg.text.trim().split(/\s+/).filter(Boolean);
        const step = (seg.end - seg.start) / Math.max(1, toks.length);
        toks.forEach((tok, idx) => {
          raw.push({
            word: tok,
            start: seg.start + idx * step,
            end: seg.start + (idx + 1) * step,
          });
        });
      }
    }
    return applyCorrections(raw, corrections);
  }, [transcript, corrections]);

  // Words inside the selected [start, end] clip shifted to clip-relative time
  const clipWords = useMemo<WordItem[]>(() => {
    const out: WordItem[] = [];
    for (const w of allWords) {
      if (w.end <= start || w.start >= end) continue;
      out.push({
        ...w,
        start: Math.max(0, w.start - start),
        end: Math.min(end - start, w.end - start),
      });
    }
    return out;
  }, [allWords, start, end]);

  const seekTo = useCallback(
    (t: number) => {
      const clamped = clamp(t, 0, Math.max(0.1, duration));
      setCurrentTime(clamped);
      if (!useSynthetic && videoRef.current && videoRef.current.readyState >= 1) {
        videoRef.current.currentTime = clamped;
      }
    },
    [duration, useSynthetic],
  );

  const togglePlay = useCallback(() => {
    if (useSynthetic) {
      setPlaying((p) => {
        if (!p && currentTime >= duration - 0.05) {
          setCurrentTime(loopRange ? start : 0);
        }
        return !p;
      });
      return;
    }
    const el = videoRef.current;
    if (!el || videoMissing) return;
    if (el.paused) {
      if (el.currentTime >= duration - 0.05) {
        el.currentTime = loopRange ? start : 0;
      }
      el.play().then(() => setPlaying(true)).catch(() => setPlaying(false));
    } else {
      el.pause();
      setPlaying(false);
    }
  }, [useSynthetic, videoMissing, currentTime, duration, loopRange, start]);

  const playCutRange = useCallback(() => {
    setLoopRange(true);
    seekTo(start);
    if (useSynthetic) {
      setPlaying(true);
    } else if (videoRef.current && !videoMissing) {
      videoRef.current.currentTime = start;
      videoRef.current.play().then(() => setPlaying(true)).catch(() => undefined);
    }
  }, [seekTo, start, useSynthetic, videoMissing]);

  const setCutRange = useCallback(
    (nextStart: number, nextEnd: number) => {
      const s = clamp(nextStart, 0, Math.max(0, duration - 0.5));
      const e = clamp(nextEnd, s + 0.5, Math.max(0.5, duration));
      setStart(Number(s.toFixed(2)));
      setEnd(Number(e.toFixed(2)));
    },
    [duration],
  );

  const snapRangeToSentences = useCallback(() => {
    if (!transcript?.segments.length) return;
    const overlapping = transcript.segments.filter((s) => s.end > start + 0.1 && s.start < end - 0.1);
    if (!overlapping.length) return;
    setCutRange(overlapping[0].start, overlapping[overlapping.length - 1].end);
    addToast(
      locale === 'es' ? 'Corte ajustado a frases completas' : 'Snapped range to full sentences',
      'info',
    );
  }, [transcript, start, end, setCutRange, addToast, locale]);

  // Master rAF loop: sync playback time + render live vertical Output Monitor canvas
  useEffect(() => {
    let raf = 0;

    const tick = (now: number) => {
      let curT = currentTime;

      if (useSynthetic) {
        if (playing) {
          if (lastSynthTsRef.current !== null) {
            const dt = Math.min(0.1, (now - lastSynthTsRef.current) / 1000);
            curT = currentTime + dt;
            if (loopRange && curT >= end) {
              curT = start;
            } else if (curT >= duration) {
              curT = 0;
            }
            setCurrentTime(curT);
          }
          lastSynthTsRef.current = now;
        } else {
          lastSynthTsRef.current = null;
        }
      } else if (videoRef.current) {
        const el = videoRef.current;
        if (!el.paused && !el.ended) {
          curT = el.currentTime;
          if (loopRange && curT >= end) {
            el.currentTime = start;
            curT = start;
          }
          setCurrentTime(curT);
        }
      }

      // Render Output Monitor canvas
      const outCanvas = outputCanvasRef.current;
      if (outCanvas) {
        const [tw, th] = ASPECT_SIZES[settings.aspect];
        const outW = 540;
        const outH = Math.round(outW * (th / tw));
        if (outCanvas.width !== outW || outCanvas.height !== outH) {
          outCanvas.width = outW;
          outCanvas.height = outH;
        }
        const ctx = outCanvas.getContext('2d');
        if (ctx) {
          if (useSynthetic && synthCanvasRef.current) {
            const sCtx = synthCanvasRef.current.getContext('2d');
            if (sCtx) {
              drawSyntheticScene(
                sCtx,
                synthCanvasRef.current.width,
                synthCanvasRef.current.height,
                curT,
                activeVideo.id,
              );
            }
            renderCompositeFrame({
              ctx,
              source: synthCanvasRef.current,
              srcW: synthCanvasRef.current.width,
              srcH: synthCanvasRef.current.height,
              outW,
              outH,
              t: curT,
              start,
              end,
              settings,
              preset: activePreset,
              words: allWords,
              track,
              safeZone,
            });
          } else if (videoRef.current && videoRef.current.readyState >= 2 && videoRef.current.videoWidth > 0) {
            renderCompositeFrame({
              ctx,
              source: videoRef.current,
              srcW: videoRef.current.videoWidth,
              srcH: videoRef.current.videoHeight,
              outW,
              outH,
              t: curT,
              start,
              end,
              settings,
              preset: activePreset,
              words: allWords,
              track,
              safeZone,
            });
          } else {
            ctx.fillStyle = '#07090d';
            ctx.fillRect(0, 0, outW, outH);
          }

          // Paint subtle ambient cinema backlight onto 48x27 blurred canvas (immediately on first frame, then ~10fps)
          const shouldPaintAmbilight = ambilightFrameRef.current === 0;
          ambilightFrameRef.current = (ambilightFrameRef.current + 1) % 6;
          if (shouldPaintAmbilight && ambilightCanvasRef.current) {
            const aCtx = ambilightCanvasRef.current.getContext('2d');
            if (aCtx) {
              const srcEl =
                useSynthetic && synthCanvasRef.current
                  ? synthCanvasRef.current
                  : videoRef.current && videoRef.current.readyState >= 2
                    ? videoRef.current
                    : null;
              if (srcEl) {
                aCtx.drawImage(srcEl, 0, 0, 48, 27);
              }
            }
          }
        }
      }

      raf = requestAnimationFrame(tick);
    };

    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [
    useSynthetic,
    playing,
    currentTime,
    duration,
    loopRange,
    start,
    end,
    settings,
    activePreset,
    allWords,
    track,
    safeZone,
    activeVideo.id,
  ]);

  // Keyboard shortcuts (Space, I, O, P, F, ArrowLeft, ArrowRight)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      ) {
        return;
      }
      if (e.code === 'Space') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'i') {
        e.preventDefault();
        setCutRange(currentTime, Math.max(end, currentTime + 0.6));
      } else if (e.key.toLowerCase() === 'o') {
        e.preventDefault();
        setCutRange(Math.min(start, currentTime - 0.6), currentTime);
      } else if (e.key.toLowerCase() === 'p') {
        e.preventDefault();
        playCutRange();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        snapRangeToSentences();
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekTo(currentTime - (e.shiftKey ? 2 : 0.25));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekTo(currentTime + (e.shiftKey ? 2 : 0.25));
      } else if (e.key === 'Escape') {
        setDrawerOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [togglePlay, currentTime, start, end, setCutRange, playCutRange, snapRangeToSentences, seekTo]);

  // Auto-scroll active transcript segment
  const activeSegId = useMemo(() => {
    if (!transcript) return null;
    const hit = transcript.segments.find((s) => currentTime >= s.start && currentTime < s.end);
    return hit ? hit.id : null;
  }, [transcript, currentTime]);

  useEffect(() => {
    if (followPlayhead && activeSegRowRef.current) {
      activeSegRowRef.current.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeSegId, followPlayhead]);

  // Run real YuNet ONNX tracking on the loaded video
  const handleRunYunet = async () => {
    if (trackingBusy || useSynthetic || videoMissing) return;
    setTrackingBusy(true);
    setTrackProgress(0);
    try {
      const nextTrack = await computeTrack({
        runtime: caps.runtime,
        video: activeVideo,
        start,
        end,
        aspect: settings.aspect,
        forceOnnx: true,
        onProgress: setTrackProgress,
      });
      setTrack(nextTrack);
      setSettings((s) => ({ ...s, mode: 'smart_crop' }));
      setCvHud(true);
      addToast(
        locale === 'es'
          ? `YuNet ONNX completado (${nextTrack.keyframes.length} keyframes · ${nextTrack.inference_ms ?? 0}ms)`
          : `YuNet ONNX finished (${nextTrack.keyframes.length} keyframes · ${nextTrack.inference_ms ?? 0}ms)`,
        'success',
      );
    } catch (err) {
      addToast(
        err instanceof Error ? err.message : 'YuNet ONNX tracking failed',
        'error',
      );
    } finally {
      setTrackingBusy(false);
    }
  };

  // Detect faces at current frame for layout boxes (manual_crop / stack / pip)
  const handleDetectFacesForLayout = async () => {
    try {
      const rects = await detectFacesAtFrame(caps.runtime, activeVideo, videoRef.current, currentTime);
      if (!rects.length) {
        addToast(locale === 'es' ? 'No se detectaron rostros en este frame' : 'No faces detected in this frame');
        return;
      }
      if (settings.mode === 'stack' && rects.length >= 2) {
        const sorted = [...rects].sort((a, b) => a.x - b.x);
        setSettings((s) => ({
          ...s,
          layout: { ...s.layout, region_a: sorted[0], region_b: sorted[1] },
        }));
      } else {
        setSettings((s) => ({
          ...s,
          layout: { ...s.layout, region_a: rects[0] },
        }));
      }
      addToast(
        locale === 'es'
          ? `${rects.length} rostro(s) detectado(s)`
          : `Detected ${rects.length} face(s)`,
        'success',
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Face detection error', 'error');
    }
  };

  const handleLoadLocalFile = async (file: File) => {
    const objectUrl = URL.createObjectURL(file);
    const id = `local-${Date.now()}`;
    const cleanTitle = file.name.replace(/\.[^.]+$/, '');
    const newItem: VideoItem = {
      id,
      name: file.name,
      title: cleanTitle.slice(0, 26),
      subtitle: `${fmtBytes(file.size)} · Local`,
      badge: 'LOCAL',
      url: objectUrl,
      size: file.size,
      mtime: Date.now(),
      width: 1280,
      height: 720,
      fps: 30,
      duration: 10,
      isLocalUpload: true,
      recommendedMode: 'smart_crop',
    };
    setVideos((prev) => [newItem, ...prev]);
    setActiveVideoId(id);
    addToast(
      locale === 'es' ? `Cargado: ${file.name}` : `Loaded: ${file.name}`,
      'success',
    );
  };

  const handleVideoLoaded = () => {
    const el = videoRef.current;
    if (!el) return;
    setVideoMissing(false);
    setUseSynthetic(false);
    const dur = Number.isFinite(el.duration) && el.duration > 0 ? el.duration : activeVideo.duration || 8;
    const vw = el.videoWidth || activeVideo.width || 1280;
    const vh = el.videoHeight || activeVideo.height || 720;
    setDuration(dur);
    setEnd((prevEnd) => (prevEnd <= 0.5 || prevEnd > dur ? Number(dur.toFixed(2)) : prevEnd));
    setVideos((prev) =>
      prev.map((v) => (v.id === activeVideo.id ? { ...v, width: vw, height: vh, duration: dur } : v)),
    );
  };

  const handleVideoError = () => {
    setVideoMissing(true);
  };

  const updateLayout = (patch: Partial<LayoutParams>) => {
    setSettings((s) => ({ ...s, layout: { ...s.layout, ...patch } }));
  };

  const handleResetLayout = () => {
    const el = videoRef.current;
    const srcA =
      !useSynthetic && el && el.videoWidth && el.videoHeight
        ? el.videoWidth / el.videoHeight
        : (activeVideo.width || 1280) / Math.max(1, activeVideo.height || 720);
    const defs = defaultRegions(settings.mode, settings.aspect, srcA);
    updateLayout({ region_a: defs.a || null, region_b: defs.b || null });
  };

  const handleSwapZones = () => {
    const el = videoRef.current;
    const srcA =
      !useSynthetic && el && el.videoWidth && el.videoHeight
        ? el.videoWidth / el.videoHeight
        : (activeVideo.width || 1280) / Math.max(1, activeVideo.height || 720);
    const defs = defaultRegions(settings.mode, settings.aspect, srcA);
    const a = settings.layout.region_a || defs.a || null;
    const b = settings.layout.region_b || defs.b || null;
    updateLayout({ region_a: b, region_b: a });
  };

  const handleSaveSegmentEdit = (segId: number) => {
    if (!transcript) return;
    const trimmed = editingText.trim();
    if (!trimmed) {
      setEditingSegId(null);
      return;
    }
    const nextSegs = transcript.segments.map((seg) => {
      if (seg.id !== segId) return seg;
      const toks = trimmed.split(/\s+/).filter(Boolean);
      const step = (seg.end - seg.start) / Math.max(1, toks.length);
      return {
        ...seg,
        text: trimmed,
        words: toks.map((w, i) => ({
          word: w,
          start: Number((seg.start + i * step).toFixed(3)),
          end: Number((seg.start + (i + 1) * step).toFixed(3)),
          probability: 1,
        })),
      };
    });
    const updated = { ...transcript, segments: nextSegs };
    setTranscript(updated);
    setEditingSegId(null);
    addToast(locale === 'es' ? 'Subtítulo actualizado' : 'Caption updated', 'success');
  };

  const handleSaveCorrections = async (nextRules: Record<string, string>) => {
    const saved = await saveCorrections(caps.runtime, nextRules);
    setCorrections(saved);
    addToast(
      locale === 'es' ? 'Diccionario guardado' : 'Corrections dictionary saved',
      'success',
    );
  };

  const assPreview = useMemo(() => {
    const [tw, th] = ASPECT_SIZES[settings.aspect];
    return generateAssText({
      words: clipWords,
      preset: activePreset,
      clipDuration: Math.max(0.5, end - start),
      hookText: settings.hook,
      hookDuration: settings.hook_duration,
      watermarkText: settings.watermark,
      progressBar: settings.progress_bar,
      playResX: tw,
      playResY: th,
    });
  }, [clipWords, activePreset, start, end, settings]);

  const cliCommand = useMemo(
    () => buildCliCommand(activeVideo.name, start, end, settings),
    [activeVideo.name, start, end, settings],
  );

  const handleDownloadAss = () => {
    const blob = new Blob([assPreview], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeVideo.title.replace(/\s+/g, '_')}_${settings.style}.ass`;
    a.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleCopyCli = async () => {
    try {
      await navigator.clipboard.writeText(cliCommand);
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 1800);
    } catch {
      addToast('Clipboard unavailable', 'error');
    }
  };

  const handleExportBrowserClip = async () => {
    if (exporting) return;
    if (videoMissing && !useSynthetic) {
      setUseSynthetic(true);
    }
    setExporting(true);
    setExportProgress(0);
    setPlaying(false);
    if (videoRef.current && !videoRef.current.paused) {
      videoRef.current.pause();
    }

    try {
      const res = await exportClipInBrowser({
        sourceVideoUrl: useSynthetic || videoMissing ? null : activeVideo.url,
        syntheticDraw: (ctx, w, h, t) => drawSyntheticScene(ctx, w, h, t, activeVideo.id),
        start,
        end,
        settings,
        preset: activePreset,
        words: allWords,
        track,
        onProgress: setExportProgress,
      });

      const clip: ExportedClip = {
        id: `exp-${Date.now()}`,
        name: `${activeVideo.title.replace(/\s+/g, '_')}_${settings.aspect.replace(':', 'x')}_${settings.mode}.${res.extension}`,
        url: res.url,
        size: res.blob.size,
        duration: res.duration,
        aspect: settings.aspect,
        mode: settings.mode,
        style: settings.style,
        createdAt: Date.now(),
        mimeType: res.mimeType,
      };
      setExportsList((prev) => [clip, ...prev]);
      addToast(
        locale === 'es'
          ? `Clip listo (${fmtBytes(clip.size)})`
          : `Clip exported (${fmtBytes(clip.size)})`,
        'success',
        {
          label: copy.exportsTab,
          onClick: () => setTab('exports'),
        },
      );
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Browser export failed', 'error');
    } finally {
      setExporting(false);
      setExportProgress(0);
    }
  };

  const handleQueueLocalRender = async () => {
    try {
      const job = await queueLocalRender(activeVideo, start, end, settings);
      addToast(`FFmpeg job #${job.id} queued`, 'success');
    } catch (err) {
      addToast(err instanceof Error ? err.message : 'Failed to queue FFmpeg job', 'error');
    }
  };

  const handleRemoveExport = (id: string) => {
    setExportsList((prev) => {
      const target = prev.find((c) => c.id === id);
      if (target) URL.revokeObjectURL(target.url);
      return prev.filter((c) => c.id !== id);
    });
  };

  const filteredSegments = useMemo(() => {
    if (!transcript) return [];
    const q = searchTerm.trim().toLowerCase();
    if (!q) return transcript.segments;
    return transcript.segments.filter((s) => s.text.toLowerCase().includes(q));
  }, [transcript, searchTerm]);

  const outsideCut = currentTime < start - 0.05 || currentTime > end + 0.05;

  const openDrawer = (target: 'style' | 'transcript' | 'highlights' | 'cli') => {
    if (drawerOpen && drawerTab === target) {
      setDrawerOpen(false);
    } else {
      setDrawerTab(target);
      setDrawerOpen(true);
    }
  };

  const aspectBezelClass =
    settings.aspect === '4:5' ? 'is-4-5' : settings.aspect === '1:1' ? 'is-1-1' : '';

  const engineTelemetry =
    track?.engine === 'yunet-onnx-web'
      ? `YuNet ONNX · ${track.inference_ms ?? 0}ms · ${track.keyframes.length} kf`
      : track?.engine === 'yunet-opencv'
        ? `YuNet OpenCV · ${track.keyframes.length} kf`
        : 'YuNet Ready';

  const handleMasterPointerMove = (e: React.MouseEvent<HTMLDivElement>) => {
    const el = masterChassisRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = (e.clientX - rect.left) / Math.max(1, rect.width) - 0.5;
    const py = (e.clientY - rect.top) / Math.max(1, rect.height) - 0.5;
    el.style.setProperty('--tilt-y', `${(px * 11).toFixed(2)}deg`);
    el.style.setProperty('--tilt-x', `${(-py * 9).toFixed(2)}deg`);
    el.style.setProperty('--glare-x', `${((px + 0.5) * 100).toFixed(1)}%`);
    el.style.setProperty('--glare-y', `${((py + 0.5) * 100).toFixed(1)}%`);
  };

  const handleMasterPointerLeave = () => {
    const el = masterChassisRef.current;
    if (!el) return;
    el.style.setProperty('--tilt-y', '0deg');
    el.style.setProperty('--tilt-x', '0deg');
    el.style.setProperty('--glare-x', '50%');
    el.style.setProperty('--glare-y', '18%');
  };

  const handleLaunchShowcasePreset = (opts: {
    videoId: string;
    mode: FramingMode;
    style: string;
    runYunet?: boolean;
  }) => {
    setTab('editor');
    setActiveVideoId(opts.videoId);
    window.setTimeout(() => {
      setSettings((s) => ({ ...s, mode: opts.mode, style: opts.style }));
      setCvHud(true);
    }, 60);
    window.scrollTo({ top: 0, behavior: 'smooth' });
    if (opts.runYunet) {
      window.setTimeout(() => {
        handleRunYunet();
      }, 450);
    }
  };

  return (
    <div className="cinema-shell">
      {/* Dynamic Video-Reactive Ambilight Backdrop + Optical Calibration Grid + Film Grain */}
      <canvas ref={ambilightCanvasRef} width={48} height={27} className="ambilight-layer" aria-hidden="true" />
      <div className="ambilight-vignette" aria-hidden="true" />
      <div className="studio-grid-veil" aria-hidden="true" />
      <div className="film-grain-veil" aria-hidden="true" />

      {exporting && (
        <div className="global-export-bar" role="progressbar" aria-valuenow={Math.round(exportProgress * 100)}>
          <div style={{ width: `${Math.round(exportProgress * 100)}%` }} />
        </div>
      )}

      {/* Floating Glass Cinema Header */}
      <header className="cinema-nav">
        <div className="brand-lockup">
          <span className="brand-aperture" aria-hidden="true" />
          <span className="brand-title">{copy.appName}</span>
          <span className="brand-status">
            <span className="status-pulse" />
            {caps.runtime === 'local-api'
              ? `${copy.localModeBadge}${caps.gpuName ? ` · ${caps.gpuName}` : ''}`
              : copy.demoModeBadge}
          </span>
        </div>

        {/* Inline Swiss-Editorial Reel Index Switcher + Drag/Drop Video Upload */}
        <div className="reel-strip" role="tablist" aria-label="Demo reels">
          {videos.map((v, idx) => (
            <button
              key={v.id}
              type="button"
              role="tab"
              aria-selected={v.id === activeVideo.id}
              className={`reel-pill ${v.id === activeVideo.id ? 'is-active' : ''}`}
              onClick={() => {
                setTab('editor');
                setActiveVideoId(v.id);
              }}
            >
              <span className="reel-idx">{String(idx + 1).padStart(2, '0')}</span>
              <span>{v.title}</span>
            </button>
          ))}

          <button
            type="button"
            className={`reel-pill reel-upload ${dragOverUpload ? 'is-over' : ''}`}
            title={copy.uploadHint}
            onClick={() => fileInputRef.current?.click()}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOverUpload(true);
            }}
            onDragLeave={() => setDragOverUpload(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOverUpload(false);
              const f = e.dataTransfer.files?.[0];
              if (f && f.type.startsWith('video/')) handleLoadLocalFile(f);
            }}
          >
            <Upload size={13} />
            <span>{copy.uploadVideo}</span>
          </button>
        </div>

        {/* Right Utility Actions: Experience Story, Screening Room, Language, Export CTA */}
        <div className="nav-actions">
          {tab === 'editor' && (
            <button
              type="button"
              className="c-btn sm ghost"
              onClick={() => {
                document.getElementById('experience-story')?.scrollIntoView({ behavior: 'smooth' });
              }}
            >
              <Sparkles size={12} />
              <span>{locale === 'es' ? 'Experiencia' : 'Story'}</span>
            </button>
          )}
          <button
            type="button"
            className={`c-btn sm ${tab === 'exports' ? 'brass' : ''}`}
            onClick={() => setTab((t) => (t === 'editor' ? 'exports' : 'editor'))}
          >
            {tab === 'exports' ? <Clapperboard size={13} /> : <Film size={13} />}
            <span>{tab === 'exports' ? copy.editorTab : copy.exportsTab}</span>
            {exportsList.length > 0 && tab === 'editor' && (
              <span className="count-dot mono">{exportsList.length}</span>
            )}
          </button>

          <div className="lang-pill" role="group" aria-label="Language">
            <button
              type="button"
              className={locale === 'en' ? 'is-active' : ''}
              onClick={() => setLocale('en')}
            >
              EN
            </button>
            <button
              type="button"
              className={locale === 'es' ? 'is-active' : ''}
              onClick={() => setLocale('es')}
            >
              ES
            </button>
          </div>

          <button
            type="button"
            className="c-btn brass"
            disabled={exporting}
            onClick={handleExportBrowserClip}
          >
            <Download size={13} />
            <span>
              {exporting
                ? `${copy.exportingClip} ${Math.round(exportProgress * 100)}%`
                : `${copy.exportClip} · ${(end - start).toFixed(1)}s`}
            </span>
          </button>
        </div>
      </header>

      <input
        ref={fileInputRef}
        type="file"
        accept="video/*"
        style={{ display: 'none' }}
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) handleLoadLocalFile(f);
          e.currentTarget.value = '';
        }}
      />

      {tab === 'editor' ? (
        <main className="cinema-main">
          {/* Dual-Monitor Spatial Cinema Stage */}
          <section className="dual-stage">
            {/* Left: 16:9 Cinema Source Plate + Optical CV Viewfinder */}
            <div className="source-theater">
              <div className="plate-meta-bar">
                <div className="plate-title-group">
                  <h1 className="plate-heading">{activeVideo.title}</h1>
                  <span className="plate-telemetry">
                    <span>
                      {activeVideo.width}×{activeVideo.height}
                    </span>
                    <span>·</span>
                    <span>{engineTelemetry}</span>
                  </span>
                </div>

                <div className="plate-controls">
                  <button
                    type="button"
                    className={`c-btn sm ${cvHud ? 'live-on' : 'ghost'}`}
                    onClick={() => setCvHud((v) => !v)}
                  >
                    {cvHud ? <Eye size={13} /> : <EyeOff size={13} />}
                    <span>{copy.cvHudLabel}</span>
                  </button>
                  <button
                    type="button"
                    className={`c-btn sm ${trackingBusy ? 'live-on' : ''}`}
                    disabled={trackingBusy || useSynthetic || videoMissing}
                    onClick={handleRunYunet}
                    title="Run 228 KB YuNet ONNX face & mouth-motion tracking directly in browser"
                  >
                    <ScanFace size={13} />
                    <span>
                      {trackingBusy
                        ? `${copy.runningYunet} ${Math.round(trackProgress * 100)}%`
                        : copy.runYunet}
                    </span>
                  </button>
                </div>
              </div>

              <SourceMonitor
                videoRef={videoRef}
                synthCanvasRef={synthCanvasRef}
                video={activeVideo}
                useSynthetic={useSynthetic}
                videoMissing={videoMissing}
                currentTime={currentTime}
                playing={playing}
                start={start}
                end={end}
                settings={settings}
                track={track}
                cvHud={cvHud}
                trackingBusy={trackingBusy}
                trackProgress={trackProgress}
                onChangeLayout={updateLayout}
                onEnableSynthetic={() => {
                  setUseSynthetic(true);
                  setVideoMissing(false);
                  setPlaying(true);
                }}
                onPickLocalFile={() => fileInputRef.current?.click()}
                onVideoLoaded={handleVideoLoaded}
                onVideoError={handleVideoError}
                onTogglePlay={togglePlay}
                copy={copy}
              />

              {/* Live Camera Trajectory Oscilloscope & Neural Telemetry */}
              <CameraTelemetryStrip
                track={track}
                mode={settings.mode}
                currentTime={currentTime}
                start={start}
                end={end}
                onSeek={seekTo}
                locale={locale}
              />

              {/* Contextual Interactive Layout Bar when dragging A/B regions */}
              {LAYOUT_MODES.has(settings.mode) && (
                <div className="floating-layout-bar">
                  <button type="button" className="c-btn sm" onClick={handleDetectFacesForLayout}>
                    <ScanFace size={12} />
                    {settings.mode === 'stack' ? copy.detectTwoPeople : copy.detectCamera}
                  </button>

                  {(settings.mode === 'stack' || settings.mode === 'pip') && (
                    <button type="button" className="c-btn sm ghost" onClick={handleSwapZones}>
                      <ArrowUpDown size={12} />
                      {copy.swapZones}
                    </button>
                  )}

                  {settings.mode === 'stack' && (
                    <label className="inline-ctrl">
                      <span>{copy.splitRatio}</span>
                      <input
                        type="range"
                        min={0.25}
                        max={0.75}
                        step={0.02}
                        value={settings.layout.split}
                        onChange={(e) => updateLayout({ split: Number(e.target.value) })}
                      />
                      <span className="mono">{Math.round(settings.layout.split * 100)}%</span>
                    </label>
                  )}

                  {settings.mode === 'pip' && (
                    <>
                      <label className="inline-ctrl">
                        <span>{copy.pipSize}</span>
                        <input
                          type="range"
                          min={0.2}
                          max={0.5}
                          step={0.02}
                          value={settings.layout.pip_size}
                          onChange={(e) => updateLayout({ pip_size: Number(e.target.value) })}
                        />
                        <span className="mono">{Math.round(settings.layout.pip_size * 100)}%</span>
                      </label>
                      <div className="corner-grid" role="group" aria-label={copy.pipCorner}>
                        {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
                          <button
                            key={c}
                            type="button"
                            className={`corner-dot ${settings.layout.pip_corner === c ? 'is-active' : ''}`}
                            aria-label={c}
                            onClick={() => updateLayout({ pip_corner: c })}
                          />
                        ))}
                      </div>
                    </>
                  )}

                  <div style={{ flex: 1 }} />
                  <button type="button" className="c-btn sm ghost" onClick={handleResetLayout}>
                    <RotateCcw size={12} />
                    {copy.resetZones}
                  </button>
                </div>
              )}
            </div>

            {/* Spatial Optical Pipeline Bridge (16:9 -> Neural Engine -> 9:16) */}
            <div className="signal-bridge" aria-hidden="true">
              <div className={`signal-rail ${playing || trackingBusy ? 'is-live' : ''}`} />
              <div className={`signal-node ${trackingBusy ? 'is-tracking' : ''}`}>
                <ScanFace size={15} />
                <span>{trackingBusy ? `${Math.round(trackProgress * 100)}%` : 'AI'}</span>
              </div>
              <div className={`signal-rail ${playing || trackingBusy ? 'is-live' : ''}`} />
            </div>

            {/* Right: Sculptural Titanium Vertical Master Monitor + Audio Spectrum + Quick Controls */}
            <aside className="master-theater">
              <div className="master-tally">
                <span className={`tally-led ${playing ? 'is-live' : ''}`} />
                <span>
                  {playing ? 'ON AIR' : 'STANDBY'} · {settings.aspect} MASTER
                </span>
              </div>

              <div className="master-frame-wrap">
                <div
                  ref={masterChassisRef}
                  className="master-chassis is-3d"
                  onMouseMove={handleMasterPointerMove}
                  onMouseLeave={handleMasterPointerLeave}
                >
                  <div className={`master-bezel ${aspectBezelClass}`}>
                    <div className="master-glare" aria-hidden="true" />
                    {settings.aspect === '9:16' && <div className="master-island" aria-hidden="true" />}
                    <canvas ref={outputCanvasRef} width={540} height={960} />
                    {outsideCut && <span className="outside-flag">OUTSIDE CUT</span>}
                  </div>
                </div>

                <AudioSpectrum
                  currentTime={currentTime}
                  duration={duration}
                  isPlaying={playing}
                  peaks={wavePeaks}
                  analyser={null}
                />
              </div>

              {/* 1-Click Live Caption Style Switcher */}
              <div className="quick-preset-row" role="group" aria-label={copy.captionsSection}>
                {Object.values(presets).map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    className={`quick-preset-chip ${settings.style === p.name ? 'is-active' : ''}`}
                    onClick={() => setSettings((s) => ({ ...s, style: p.name }))}
                  >
                    <span className="preset-dot" style={{ background: p.highlight_color }} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>

              <div className="master-controls-row">
                {/* Aspect Ratio Quick Switcher */}
                <div className="seg-pill" role="group" aria-label={copy.aspectSection}>
                  {ASPECT_META.map(({ key }) => (
                    <button
                      key={key}
                      type="button"
                      className={settings.aspect === key ? 'is-active' : ''}
                      onClick={() => setSettings((s) => ({ ...s, aspect: key }))}
                    >
                      {key}
                    </button>
                  ))}
                </div>

                {/* Safe Zone Quick Switcher */}
                <div className="seg-pill" role="group" aria-label={copy.safeZonesLabel}>
                  {(
                    [
                      ['off', copy.safeOff],
                      ['tiktok', 'TikTok'],
                      ['reels', 'Reels'],
                      ['shorts', 'Shorts'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      className={safeZone === val ? 'is-active' : ''}
                      onClick={() => setSafeZone(val)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </aside>
          </section>

          {/* Unified Floating Bottom Cutting Console */}
          <section className="console-dock">
            <div className="console-top-row">
              {/* All 8 Framing Modes as tactile console keys */}
              <div className="mode-ribbon" role="group" aria-label={copy.framingSection}>
                {ALL_MODES.map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`mode-key ${settings.mode === m ? 'is-active' : ''}`}
                    onClick={() => setSettings((s) => ({ ...s, mode: m }))}
                    title={copy.modeNames[m].short}
                  >
                    {copy.modeNames[m].title}
                  </button>
                ))}
              </div>

              {/* Studio Slide-Over Drawer Triggers */}
              <div className="drawer-triggers">
                <button
                  type="button"
                  className={`drawer-tab ${drawerOpen && drawerTab === 'style' ? 'is-open' : ''}`}
                  onClick={() => openDrawer('style')}
                >
                  <SlidersHorizontal size={12} />
                  <span>{locale === 'es' ? 'Estilo & Hook' : 'Style & Hook'}</span>
                </button>
                <button
                  type="button"
                  className={`drawer-tab ${drawerOpen && drawerTab === 'transcript' ? 'is-open' : ''}`}
                  onClick={() => openDrawer('transcript')}
                >
                  <BookOpen size={12} />
                  <span>{copy.transcriptTab}</span>
                </button>
                <button
                  type="button"
                  className={`drawer-tab ${drawerOpen && drawerTab === 'highlights' ? 'is-open' : ''}`}
                  onClick={() => openDrawer('highlights')}
                >
                  <Flame size={12} />
                  <span>{copy.highlightsTab}</span>
                  {highlights.length > 0 && <span className="count-dot mono">{highlights.length}</span>}
                </button>
                <button
                  type="button"
                  className={`drawer-tab ${drawerOpen && drawerTab === 'cli' ? 'is-open' : ''}`}
                  onClick={() => openDrawer('cli')}
                >
                  <Terminal size={12} />
                  <span>{copy.cliTab}</span>
                </button>
              </div>
            </div>

            {/* Full-Width Magnetic Waveform & Word-Snap Timeline */}
            <TimelineDeck
              duration={duration}
              currentTime={currentTime}
              start={start}
              end={end}
              playing={playing}
              loopRange={loopRange}
              snapWords={snapToWords}
              wave={wavePeaks}
              words={allWords}
              onSeek={seekTo}
              onTogglePlay={togglePlay}
              onPlayRange={playCutRange}
              onChangeRange={setCutRange}
              onToggleLoop={() => setLoopRange((v) => !v)}
              onToggleSnap={() => setSnapToWords((v) => !v)}
              onSnapToSentences={snapRangeToSentences}
              copy={copy}
            />
          </section>

          <EditorialShowcase
            locale={locale}
            track={track}
            activeVideoTitle={activeVideo.title}
            onLaunchPreset={handleLaunchShowcasePreset}
            onScrollToStudio={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
          />
        </main>
      ) : (
        /* Exports Screening Room */
        <main className="exports-theater">
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
            <div>
              <h2 style={{ margin: 0, fontSize: 22, letterSpacing: '-0.02em' }}>{copy.exportsTab}</h2>
              <p style={{ margin: '4px 0 0', fontSize: 13, color: 'var(--ink-silver)' }}>
                {exportsList.length > 0
                  ? `${exportsList.length} rendered clip(s) ready for screening & download`
                  : copy.exportsEmptyBody}
              </p>
            </div>
            <button type="button" className="c-btn" onClick={() => setTab('editor')}>
              <Clapperboard size={14} />
              {copy.editorTab}
            </button>
          </div>

          {exportsList.length === 0 ? (
            <div className="empty-screening">
              <strong style={{ display: 'block', color: 'var(--ink-bone)', fontSize: 15, marginBottom: 6 }}>
                {copy.exportsEmptyTitle}
              </strong>
              <div>{copy.exportsEmptyBody}</div>
            </div>
          ) : (
            <div className="exports-grid">
              {exportsList.map((clip) => (
                <div key={clip.id} className="export-reel">
                  <video src={clip.url} controls playsInline />
                  <div className="export-reel-meta">
                    <strong style={{ fontSize: 12.5, wordBreak: 'break-all' }}>{clip.name}</strong>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                      {clip.aspect} · {clip.mode} · {clip.duration.toFixed(1)}s · {fmtBytes(clip.size)}
                    </div>
                    <div style={{ display: 'flex', gap: 6, marginTop: 4 }}>
                      <a
                        className="c-btn sm brass"
                        style={{ flex: 1, textDecoration: 'none' }}
                        href={clip.url}
                        download={clip.name}
                      >
                        <Download size={12} />
                        {copy.download}
                      </a>
                      <button
                        type="button"
                        className="c-btn sm ghost danger"
                        onClick={() => handleRemoveExport(clip.id)}
                      >
                        <Trash2 size={12} />
                        {copy.deleteClip}
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </main>
      )}

      {/* Slide-Over Glass Studio Drawer */}
      {drawerOpen && (
        <>
          <div className="drawer-scrim" onClick={() => setDrawerOpen(false)} />
          <aside className="studio-drawer" role="dialog" aria-label="Studio Inspector">
            <div className="drawer-header">
              <div className="drawer-nav" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'style'}
                  className={`drawer-tab ${drawerTab === 'style' ? 'is-open' : ''}`}
                  onClick={() => setDrawerTab('style')}
                >
                  <SlidersHorizontal size={12} />
                  {locale === 'es' ? 'Estilo' : 'Style'}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'transcript'}
                  className={`drawer-tab ${drawerTab === 'transcript' ? 'is-open' : ''}`}
                  onClick={() => setDrawerTab('transcript')}
                >
                  <BookOpen size={12} />
                  {copy.transcriptTab}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'highlights'}
                  className={`drawer-tab ${drawerTab === 'highlights' ? 'is-open' : ''}`}
                  onClick={() => setDrawerTab('highlights')}
                >
                  <Flame size={12} />
                  {copy.highlightsTab}
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={drawerTab === 'cli'}
                  className={`drawer-tab ${drawerTab === 'cli' ? 'is-open' : ''}`}
                  onClick={() => setDrawerTab('cli')}
                >
                  <Terminal size={12} />
                  CLI
                </button>
              </div>
              <button
                type="button"
                className="c-btn sm ghost"
                onClick={() => setDrawerOpen(false)}
                aria-label="Close drawer"
              >
                <X size={15} />
              </button>
            </div>

            <div className="drawer-content">
              {drawerTab === 'style' && (
                <>
                  <div>
                    <div className="drawer-section-title">{copy.captionsSection}</div>
                    <div className="preset-stack">
                      {Object.values(presets).map((p) => (
                        <button
                          key={p.name}
                          type="button"
                          className={`preset-row ${settings.style === p.name ? 'is-active' : ''}`}
                          onClick={() => setSettings((s) => ({ ...s, style: p.name }))}
                        >
                          <span
                            className="preset-swatch"
                            style={{
                              color: p.highlight_color,
                              textShadow: `0 1px 0 ${p.outline_color}`,
                            }}
                          >
                            {p.uppercase ? 'WORD!' : 'Word'}
                          </span>
                          <span>
                            <strong style={{ display: 'block', fontSize: 12.5, textTransform: 'capitalize' }}>
                              {p.name}
                            </strong>
                            <small style={{ color: 'var(--ink-silver)', fontSize: 11.5 }}>{p.description}</small>
                          </span>
                        </button>
                      ))}
                    </div>
                  </div>

                  <div>
                    <div className="drawer-section-title">{copy.overlaysSection}</div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <label className="field-group">
                        <span>{copy.hookLabel}</span>
                        <input
                          className="c-input"
                          type="text"
                          placeholder={copy.hookPlaceholder}
                          value={settings.hook}
                          onChange={(e) => setSettings((s) => ({ ...s, hook: e.target.value }))}
                        />
                      </label>

                      <div className="field-pair">
                        <label className="field-group">
                          <span>{copy.hookDurationLabel}</span>
                          <select
                            className="c-input"
                            value={settings.hook_duration === null ? 'all' : String(settings.hook_duration)}
                            onChange={(e) =>
                              setSettings((s) => ({
                                ...s,
                                hook_duration: e.target.value === 'all' ? null : Number(e.target.value),
                              }))
                            }
                          >
                            <option value="2.5">2.5 s</option>
                            <option value="3.5">3.5 s</option>
                            <option value="5">5.0 s</option>
                            <option value="all">{copy.hookEntireClip}</option>
                          </select>
                        </label>
                        <label className="field-group">
                          <span>{copy.watermarkLabel}</span>
                          <input
                            className="c-input"
                            type="text"
                            placeholder="@channel"
                            value={settings.watermark}
                            onChange={(e) => setSettings((s) => ({ ...s, watermark: e.target.value }))}
                          />
                        </label>
                      </div>

                      <label className="check-label">
                        <input
                          type="checkbox"
                          checked={settings.progress_bar}
                          onChange={(e) => setSettings((s) => ({ ...s, progress_bar: e.target.checked }))}
                        />
                        {copy.progressBarLabel}
                      </label>
                    </div>
                  </div>

                  {LAYOUT_MODES.has(settings.mode) && (
                    <div>
                      <div className="drawer-section-title">
                        {copy.modeNames[settings.mode].title} · {locale === 'es' ? 'Ajustes finos' : 'Fine-Tune'}
                      </div>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                        {settings.mode === 'stack' && (
                          <div className="field-pair">
                            <label className="field-group">
                              <span>{copy.topFit}</span>
                              <select
                                className="c-input"
                                value={settings.layout.fit_a}
                                onChange={(e) => updateLayout({ fit_a: e.target.value as 'cover' | 'fit' })}
                              >
                                <option value="cover">{copy.fitCover}</option>
                                <option value="fit">{copy.fitContain}</option>
                              </select>
                            </label>
                            <label className="field-group">
                              <span>{copy.bottomFit}</span>
                              <select
                                className="c-input"
                                value={settings.layout.fit_b}
                                onChange={(e) => updateLayout({ fit_b: e.target.value as 'cover' | 'fit' })}
                              >
                                <option value="cover">{copy.fitCover}</option>
                                <option value="fit">{copy.fitContain}</option>
                              </select>
                            </label>
                          </div>
                        )}

                        {settings.mode === 'pip' && (
                          <div className="field-pair">
                            <label className="field-group">
                              <span>{copy.pipShape}</span>
                              <select
                                className="c-input"
                                value={settings.layout.pip_shape}
                                onChange={(e) =>
                                  updateLayout({ pip_shape: e.target.value as 'circle' | 'square' })
                                }
                              >
                                <option value="circle">{copy.pipCircle}</option>
                                <option value="square">{copy.pipRect}</option>
                              </select>
                            </label>
                            <label className="field-group">
                              <span>{copy.pipBg}</span>
                              <select
                                className="c-input"
                                value={settings.layout.fit_b}
                                onChange={(e) => updateLayout({ fit_b: e.target.value as 'cover' | 'fit' })}
                              >
                                <option value="cover">{copy.fitCover}</option>
                                <option value="fit">{copy.pipBgBlur}</option>
                              </select>
                            </label>
                          </div>
                        )}

                        {(settings.mode === 'fit_color' || settings.mode === 'stack') && (
                          <label className="field-group">
                            <span>{copy.bgColor}</span>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <input
                                type="color"
                                value={settings.layout.bg_color}
                                onChange={(e) => updateLayout({ bg_color: e.target.value })}
                                style={{ width: 34, height: 30, padding: 0, border: 0, background: 'transparent' }}
                              />
                              <input
                                className="c-input mono"
                                type="text"
                                value={settings.layout.bg_color}
                                onChange={(e) => updateLayout({ bg_color: e.target.value })}
                                style={{ flex: 1 }}
                              />
                            </div>
                          </label>
                        )}
                      </div>
                    </div>
                  )}

                  {caps.runtime === 'local-api' && !activeVideo.isLocalUpload && !activeVideo.isDemo && (
                    <button type="button" className="c-btn" onClick={handleQueueLocalRender}>
                      <Clapperboard size={13} />
                      {copy.renderLocal}
                    </button>
                  )}
                </>
              )}

              {drawerTab === 'transcript' && (
                <>
                  <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
                    <input
                      type="text"
                      className="c-input"
                      style={{ flex: '1 1 180px' }}
                      placeholder={copy.searchTranscript}
                      value={searchTerm}
                      onChange={(e) => setSearchTerm(e.target.value)}
                    />
                    <button type="button" className="c-btn sm" onClick={() => setShowDict(true)}>
                      <BookOpen size={12} />
                      {copy.dictionary} ({Object.keys(corrections).length})
                    </button>
                  </div>

                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span style={{ fontSize: 11.5, color: 'var(--ink-muted)' }}>{copy.transcriptTip}</span>
                    <label className="check-label" style={{ fontSize: 11.5 }}>
                      <input
                        type="checkbox"
                        checked={followPlayhead}
                        onChange={(e) => setFollowPlayhead(e.target.checked)}
                      />
                      {copy.followPlayhead}
                    </label>
                  </div>

                  {filteredSegments.length > 0 ? (
                    <div className="seg-list">
                      {filteredSegments.map((seg) => {
                        const isCurrent = seg.id === activeSegId;
                        const inRange = seg.end > start + 0.05 && seg.start < end - 0.05;
                        const isEditing = editingSegId === seg.id;

                        return (
                          <div
                            key={seg.id}
                            ref={isCurrent ? activeSegRowRef : undefined}
                            className={`seg-item ${inRange ? 'in-range' : ''} ${isCurrent ? 'is-current' : ''}`}
                            onClick={(e) => {
                              if (isEditing) return;
                              if (e.shiftKey) {
                                setCutRange(Math.min(start, seg.start), Math.max(end, seg.end));
                              } else {
                                seekTo(seg.start);
                              }
                            }}
                            onDoubleClick={() => {
                              setEditingSegId(seg.id);
                              setEditingText(seg.text);
                            }}
                          >
                            <span className="mono" style={{ fontSize: 11, color: 'var(--ink-muted)' }}>
                              {fmtTime(seg.start)}
                            </span>
                            {isEditing ? (
                              <form
                                style={{ display: 'flex', gap: 6 }}
                                onClick={(e) => e.stopPropagation()}
                                onSubmit={(e) => {
                                  e.preventDefault();
                                  handleSaveSegmentEdit(seg.id);
                                }}
                              >
                                <input
                                  className="c-input"
                                  style={{ flex: 1, padding: '4px 8px' }}
                                  value={editingText}
                                  autoFocus
                                  onChange={(e) => setEditingText(e.target.value)}
                                />
                                <button type="submit" className="c-btn sm brass">
                                  {copy.save}
                                </button>
                                <button
                                  type="button"
                                  className="c-btn sm ghost"
                                  onClick={() => setEditingSegId(null)}
                                >
                                  {copy.cancel}
                                </button>
                              </form>
                            ) : (
                              <span style={{ fontSize: 12.5 }}>{seg.text}</span>
                            )}
                            {!isEditing && (
                              <button
                                type="button"
                                className="c-btn ghost sm"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setEditingSegId(seg.id);
                                  setEditingText(seg.text);
                                }}
                                aria-label={copy.editPhrase}
                              >
                                <Edit3 size={12} />
                              </button>
                            )}
                          </div>
                        );
                      })}
                    </div>
                  ) : (
                    <div className="empty-screening" style={{ padding: '26px 16px' }}>
                      {locale === 'es'
                        ? 'Sin transcripción cargada para este video.'
                        : 'No transcript loaded for this video.'}
                    </div>
                  )}
                </>
              )}

              {drawerTab === 'highlights' && (
                <>
                  <button
                    type="button"
                    className="c-btn brass"
                    disabled={!transcript}
                    onClick={() => {
                      if (!transcript) return;
                      setHighlights(
                        findBestHighlights(
                          transcript,
                          4,
                          Math.min(3.5, Math.max(2, duration * 0.3)),
                          58,
                        ),
                      );
                    }}
                  >
                    <Sparkles size={13} />
                    {copy.findHighlights}
                  </button>

                  {highlights.length > 0 ? (
                    highlights.map((hl, idx) => (
                      <div key={`${hl.start}-${idx}`} className="hl-item">
                        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'baseline' }}>
                          <strong style={{ fontSize: 13 }}>{hl.hook_suggestion}</strong>
                          <span className="mono" style={{ fontSize: 11, color: 'var(--amber-soft)' }}>
                            {hl.score.toFixed(1)} · {fmtTime(hl.start)}–{fmtTime(hl.end)}
                          </span>
                        </div>
                        <div style={{ fontSize: 12, color: 'var(--ink-silver)' }}>{hl.preview_text}</div>
                        <div className="hl-tags">
                          {hl.reasons.map((r) => (
                            <span key={r} className="hl-tag">
                              {r}
                            </span>
                          ))}
                        </div>
                        <div style={{ display: 'flex', gap: 6, marginTop: 2 }}>
                          <button
                            type="button"
                            className="c-btn sm"
                            onClick={() => {
                              setCutRange(hl.start, hl.end);
                              setLoopRange(true);
                              seekTo(hl.start);
                              if (useSynthetic) {
                                setPlaying(true);
                              } else if (videoRef.current && !videoMissing) {
                                videoRef.current.currentTime = hl.start;
                                videoRef.current.play().then(() => setPlaying(true)).catch(() => undefined);
                              }
                            }}
                          >
                            <Play size={12} />
                            {copy.previewHighlight}
                          </button>
                          <button
                            type="button"
                            className="c-btn sm brass"
                            onClick={() => {
                              setCutRange(hl.start, hl.end);
                              setSettings((s) => ({ ...s, hook: hl.hook_suggestion.toUpperCase() }));
                              seekTo(hl.start);
                            }}
                          >
                            <Sparkles size={12} />
                            {copy.applyHighlight}
                          </button>
                        </div>
                      </div>
                    ))
                  ) : (
                    <div className="empty-screening" style={{ padding: '26px 16px' }}>
                      {locale === 'es'
                        ? 'Carga un video con transcripción para detectar hooks.'
                        : 'Load a video with a transcript to score viral hooks.'}
                    </div>
                  )}
                </>
              )}

              {drawerTab === 'cli' && (
                <>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                    <span className="drawer-section-title" style={{ margin: 0 }}>
                      CLI reproducible command
                    </span>
                    <div style={{ display: 'flex', gap: 6 }}>
                      <button type="button" className="c-btn sm" onClick={handleCopyCli}>
                        {copiedCli ? <Check size={12} /> : <CopyIcon size={12} />}
                        {copiedCli ? copy.copied : copy.copyCli}
                      </button>
                      <button type="button" className="c-btn sm" onClick={handleDownloadAss}>
                        <Download size={12} />
                        {copy.downloadAss}
                      </button>
                    </div>
                  </div>
                  <pre className="code-block">{cliCommand}</pre>

                  <span className="drawer-section-title">ASS v4+ Subtitle Track</span>
                  <pre className="code-block" style={{ maxHeight: 260, overflowY: 'auto' }}>
                    {assPreview}
                  </pre>
                </>
              )}
            </div>
          </aside>
        </>
      )}

      {showDict && (
        <DictionaryModal
          rules={corrections}
          onSave={handleSaveCorrections}
          onClose={() => setShowDict(false)}
          copy={copy}
        />
      )}

      {toasts.length > 0 && (
        <div className="toast-stack" role="status" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className={`toast-pill ${t.kind || ''}`}>
              <span>{t.text}</span>
              {t.actionLabel && t.onAction && (
                <button type="button" className="c-btn sm brass" onClick={t.onAction}>
                  {t.actionLabel}
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};

export default App;
