import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlignLeft,
  ArrowUpDown,
  BookOpen,
  Check,
  Clapperboard,
  Copy as CopyIcon,
  Disc,
  Download,
  Edit3,
  Eye,
  EyeOff,
  LayoutGrid,
  Play,
  RotateCcw,
  ScanFace,
  Scissors,
  Sparkles,
  Trash2,
  Upload,
  Zap,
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
import { DEFAULT_PRESETS, DEMO_TRACKS, DEMO_TRANSCRIPTS, DEMO_VIDEOS } from './data/demoCatalog';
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

  const [activeTool, setActiveTool] = useState<'framing' | 'style' | 'highlights' | 'transcript' | 'exports'>('framing');
  const [focusMode, setFocusMode] = useState<boolean>(false);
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

  const [transcript, setTranscript] = useState<TranscriptResult | null>(
    () => DEMO_TRANSCRIPTS[DEMO_VIDEOS[0].name] ?? null,
  );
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

  const [track, setTrack] = useState<SpeakerTrack | null>(
    () => DEMO_TRACKS[DEMO_VIDEOS[0].name] ?? null,
  );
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

    // Hydrate demo transcript & speaker track synchronously so the first frame
    // immediately locks onto the active speaker with zero center-to-face jump.
    const instantTranscript = activeVideo.isDemo ? DEMO_TRANSCRIPTS[activeVideo.name] ?? null : null;
    const instantTrack = activeVideo.isDemo ? DEMO_TRACKS[activeVideo.name] ?? null : null;
    if (instantTranscript) {
      setTranscript(instantTranscript);
      setHighlights(findBestHighlights(instantTranscript, 3, Math.min(3.5, Math.max(2, baseDur * 0.35)), 58));
    }
    if (instantTrack) {
      setTrack(instantTrack);
    }

    // Fetch transcript, track, and waveform independently so audio decoding
    // never delays face tracking or word chips.
    (async () => {
      const tr = await fetchTranscript(caps.runtime, activeVideo, settings.model, settings.language);
      if (cancelled) return;
      setTranscript(tr);
      if (tr) {
        setHighlights(findBestHighlights(tr, 3, Math.min(3.5, Math.max(2, baseDur * 0.35)), 58));
      } else {
        setHighlights([]);
      }
    })();

    (async () => {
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
        if (!cancelled && !instantTrack) setTrack(null);
      }
    })();

    (async () => {
      const wf = await fetchWaveform(caps.runtime, activeVideo);
      if (cancelled) return;
      setWave(wf.peaks);
      setWaveRate(wf.rate);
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
        setFocusMode((v) => !v);
      } else if (e.key === 'ArrowLeft') {
        e.preventDefault();
        seekTo(currentTime - (e.shiftKey ? 2 : 0.25));
      } else if (e.key === 'ArrowRight') {
        e.preventDefault();
        seekTo(currentTime + (e.shiftKey ? 2 : 0.25));
      } else if (e.key === 'Escape') {
        setShowDict(false);
        setFocusMode(false);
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
          onClick: () => setActiveTool('exports'),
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

  const selectTool = (tool: 'framing' | 'style' | 'highlights' | 'transcript' | 'exports') => {
    setActiveTool(tool);
  };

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
    el.style.setProperty('--tilt-y', `${(px * 8).toFixed(2)}deg`);
    el.style.setProperty('--tilt-x', `${(-py * 6).toFixed(2)}deg`);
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
    setFocusMode(false);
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

  const aspectCardClass =
    settings.aspect === '4:5' ? 'is-4-5' : settings.aspect === '1:1' ? 'is-1-1' : '';

  const shortSceneLabel = (v: VideoItem) => {
    if (v.id === 'demo-podcast') return 'Podcast · 2 Hosts';
    if (v.id === 'demo-creator') return 'Creator · Solo';
    if (v.id === 'demo-tutorial') return 'Tutorial · Cam';
    return v.title.slice(0, 18);
  };

  const es = locale === 'es';
  const presetLabel = activePreset.name.charAt(0).toUpperCase() + activePreset.name.slice(1);

  return (
    <div className={`studio-root ${focusMode ? 'is-focus' : ''}`}>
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

      {focusMode && (
        <button
          type="button"
          className="focus-exit-pill"
          onClick={() => setFocusMode(false)}
        >
          <span>{es ? 'Salir modo foco' : 'Exit focus'}</span>
          <kbd>F</kbd>
        </button>
      )}

      {/* Full-Width Glass Cinema Top Bar */}
      <div className="top-shell">
        <header className="top-bar">
          <div className="brand-wrap">
            <span className="brand-cube" aria-hidden="true" />
            <div className="brand-text">
              <div className="brand-title-row">
                <span className="brand-name">{copy.appName}</span>
                <span className="runtime-pill">
                  <span className="status-pulse" />
                  {caps.runtime === 'local-api'
                    ? `${copy.localModeBadge}${caps.gpuName ? ` · ${caps.gpuName}` : ''}`
                    : copy.demoModeBadge}
                </span>
              </div>
              <span className="brand-sub mono">
                {activeVideo.title} · {activeVideo.width}×{activeVideo.height} · {engineTelemetry}
              </span>
            </div>
          </div>

          <div className="scene-seg" role="tablist" aria-label="Demo clips">
            {videos.map((v, idx) => (
              <button
                key={v.id}
                type="button"
                role="tab"
                aria-selected={v.id === activeVideo.id}
                className={v.id === activeVideo.id ? 'is-active' : ''}
                onClick={() => setActiveVideoId(v.id)}
              >
                <span className="scene-idx mono">{String(idx + 1).padStart(2, '0')}</span>
                <span>{shortSceneLabel(v)}</span>
              </button>
            ))}
            <button
              type="button"
              className={`scene-upload ${dragOverUpload ? 'is-over' : ''}`}
              title={copy.uploadHint}
              aria-label={copy.uploadVideo}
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
              <span>{es ? 'Subir' : 'Upload'}</span>
            </button>
          </div>

          <div className="top-actions">
            <div className="lang-seg" role="group" aria-label="Language">
              <button
                type="button"
                className={locale === 'es' ? 'is-active' : ''}
                onClick={() => setLocale('es')}
              >
                ES
              </button>
              <button
                type="button"
                className={locale === 'en' ? 'is-active' : ''}
                onClick={() => setLocale('en')}
              >
                EN
              </button>
            </div>

            <button
              type="button"
              className="m-btn"
              aria-pressed={focusMode}
              onClick={() => setFocusMode((v) => !v)}
              title={es ? 'Modo foco (F)' : 'Focus mode (F)'}
            >
              <span>{es ? 'Foco' : 'Focus'}</span>
              <kbd>F</kbd>
            </button>

            <button
              type="button"
              className="m-btn primary"
              disabled={exporting}
              onClick={handleExportBrowserClip}
            >
              {exporting
                ? `${copy.exportingClip} ${Math.round(exportProgress * 100)}%`
                : `${es ? 'Exportar clip' : 'Export clip'} · ${(end - start).toFixed(1)} s`}
            </button>
          </div>
        </header>
      </div>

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

      {/* Main 3-Column Full-Viewport Studio Cockpit */}
      <main className="studio-stage-wrap">
        {!focusMode && (
          <aside className="inspector-dock" aria-label="Studio inspector">
            <nav className="inspector-tabs" role="tablist" aria-label="Studio tools">
              <button
                type="button"
                role="tab"
                aria-selected={activeTool === 'framing'}
                className={`dock-tab ${activeTool === 'framing' ? 'is-active' : ''}`}
                onClick={() => selectTool('framing')}
              >
                <Disc size={16} />
                <span>{es ? 'Encuadre' : 'Framing'}</span>
                {trackingBusy && <span className="dock-dot" />}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTool === 'style'}
                className={`dock-tab ${activeTool === 'style' ? 'is-active' : ''}`}
                onClick={() => selectTool('style')}
              >
                <AlignLeft size={16} />
                <span>{es ? 'Estilo' : 'Style'}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTool === 'highlights'}
                className={`dock-tab ${activeTool === 'highlights' ? 'is-active' : ''}`}
                onClick={() => selectTool('highlights')}
              >
                <Zap size={16} />
                <span>{es ? 'Clips' : 'Viral'}</span>
                {highlights.length > 0 && <span className="dock-badge mono">{highlights.length}</span>}
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTool === 'transcript'}
                className={`dock-tab ${activeTool === 'transcript' ? 'is-active' : ''}`}
                onClick={() => selectTool('transcript')}
              >
                <Scissors size={16} />
                <span>{es ? 'Guion' : 'Script'}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={activeTool === 'exports'}
                className={`dock-tab ${activeTool === 'exports' ? 'is-active' : ''}`}
                onClick={() => selectTool('exports')}
              >
                <LayoutGrid size={16} />
                <span>Export</span>
                {exportsList.length > 0 && <span className="dock-badge mono">{exportsList.length}</span>}
              </button>
            </nav>

            <div className="inspector-body" role="tabpanel" aria-label={activeTool}>
              {activeTool === 'framing' && (
                <>
                  <div className="inspector-cv-card">
                    <div className="cv-card-top">
                      <span className="cv-card-label">
                        <span className="status-pulse" />
                        {engineTelemetry}
                      </span>
                      <button
                        type="button"
                        className={`m-btn sm ${cvHud ? 'live' : ''}`}
                        aria-pressed={cvHud}
                        onClick={() => setCvHud((v) => !v)}
                        title={es ? 'Mostrar/ocultar retícula CV' : 'Toggle CV HUD overlay'}
                      >
                        {cvHud ? <Eye size={12} /> : <EyeOff size={12} />}
                        HUD
                      </button>
                    </div>
                    <button
                      type="button"
                      className={`m-btn sm ${trackingBusy ? 'live' : 'primary'}`}
                      style={{ width: '100%' }}
                      disabled={trackingBusy || useSynthetic || videoMissing}
                      onClick={handleRunYunet}
                    >
                      <ScanFace size={13} />
                      <span>
                        {trackingBusy
                          ? `${es ? 'Escaneando rostros…' : 'Scanning faces…'} ${Math.round(trackProgress * 100)}%`
                          : copy.runYunet}
                      </span>
                    </button>
                  </div>

                      <div>
                        <div className="pop-section-label">{copy.aspectSection}</div>
                        <div className="pop-seg">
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
                      </div>

                      <div>
                        <div className="pop-section-label">{copy.safeZonesLabel}</div>
                        <div className="pop-seg">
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

                      <div>
                        <div className="pop-section-label">{copy.framingSection}</div>
                        <div className="pop-mode-grid">
                          {ALL_MODES.map((m) => (
                            <button
                              key={m}
                              type="button"
                              className={`pop-mode-btn ${settings.mode === m ? 'is-active' : ''}`}
                              onClick={() => setSettings((s) => ({ ...s, mode: m }))}
                            >
                              <strong>{copy.modeNames[m].title}</strong>
                              <small>{copy.modeNames[m].short}</small>
                            </button>
                          ))}
                        </div>
                      </div>

                      {LAYOUT_MODES.has(settings.mode) && (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                            <button type="button" className="m-btn sm" onClick={handleDetectFacesForLayout}>
                              <ScanFace size={12} />
                              {settings.mode === 'stack' ? copy.detectTwoPeople : copy.detectCamera}
                            </button>
                            {(settings.mode === 'stack' || settings.mode === 'pip') && (
                              <button type="button" className="m-btn sm" onClick={handleSwapZones}>
                                <ArrowUpDown size={12} />
                                {copy.swapZones}
                              </button>
                            )}
                            <button
                              type="button"
                              className="m-btn sm ghost"
                              aria-label={es ? 'Restablecer diseño' : 'Reset layout'}
                              title={es ? 'Restablecer diseño' : 'Reset layout'}
                              onClick={handleResetLayout}
                            >
                              <RotateCcw size={12} />
                            </button>
                          </div>

                          {settings.mode === 'stack' && (
                            <label className="field-group">
                              <span>
                                {copy.splitRatio}: {Math.round(settings.layout.split * 100)}%
                              </span>
                              <input
                                type="range"
                                min={0.25}
                                max={0.75}
                                step={0.02}
                                value={settings.layout.split}
                                onChange={(e) => updateLayout({ split: Number(e.target.value) })}
                              />
                            </label>
                          )}

                          {settings.mode === 'pip' && (
                            <>
                              <label className="field-group">
                                <span>
                                  {copy.pipSize}: {Math.round(settings.layout.pip_size * 100)}%
                                </span>
                                <input
                                  type="range"
                                  min={0.2}
                                  max={0.5}
                                  step={0.02}
                                  value={settings.layout.pip_size}
                                  onChange={(e) => updateLayout({ pip_size: Number(e.target.value) })}
                                />
                              </label>
                              <div className="field-pair">
                                <div className="field-group">
                                  <span>{copy.pipCorner}</span>
                                  <div className="corner-grid">
                                    {(['tl', 'tr', 'bl', 'br'] as const).map((c) => (
                                      <button
                                        key={c}
                                        type="button"
                                        className={`corner-dot ${settings.layout.pip_corner === c ? 'is-active' : ''}`}
                                        aria-label={`${copy.pipCorner}: ${c.toUpperCase()}`}
                                        aria-pressed={settings.layout.pip_corner === c}
                                        onClick={() => updateLayout({ pip_corner: c })}
                                      />
                                    ))}
                                  </div>
                                </div>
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
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </>
                  )}

                  {activeTool === 'style' && (
                    <>
                      <div>
                        <div className="pop-section-label">{copy.captionsSection}</div>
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
                                <strong style={{ display: 'block', fontSize: 14.5, textTransform: 'capitalize' }}>
                                  {p.name}
                                </strong>
                                <small style={{ color: 'var(--ink-secondary)', fontSize: 13 }}>{p.description}</small>
                              </span>
                            </button>
                          ))}
                        </div>
                      </div>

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
                            placeholder="@clips.studio"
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
                    </>
                  )}

                  {activeTool === 'highlights' && (
                    <>
                      <button
                        type="button"
                        className="m-btn primary"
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

                      {highlights.map((hl, idx) => (
                        <div key={`${hl.start}-${idx}`} className="hl-item">
                          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
                            <strong style={{ fontSize: 14.5 }}>{hl.hook_suggestion}</strong>
                            <span className="mono" style={{ fontSize: 13, color: 'var(--live)' }}>
                              {hl.score.toFixed(1)}
                            </span>
                          </div>
                          <div style={{ fontSize: 13.5, color: 'var(--ink-secondary)' }}>{hl.preview_text}</div>
                          <div className="hl-tags">
                            {hl.reasons.map((r) => (
                              <span key={r} className="hl-tag">
                                {r}
                              </span>
                            ))}
                          </div>
                          <div style={{ display: 'flex', gap: 6 }}>
                            <button
                              type="button"
                              className="m-btn sm"
                              onClick={() => {
                                setCutRange(hl.start, hl.end);
                                setLoopRange(true);
                                seekTo(hl.start);
                              }}
                            >
                              <Play size={11} />
                              {copy.previewHighlight}
                            </button>
                            <button
                              type="button"
                              className="m-btn sm primary"
                              onClick={() => {
                                setCutRange(hl.start, hl.end);
                                setSettings((s) => ({ ...s, hook: hl.hook_suggestion.toUpperCase() }));
                                seekTo(hl.start);
                              }}
                            >
                              {copy.applyHighlight}
                            </button>
                          </div>
                        </div>
                      ))}
                    </>
                  )}

                  {activeTool === 'transcript' && (
                    <>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <input
                          type="text"
                          className="c-input"
                          placeholder={copy.searchTranscript}
                          value={searchTerm}
                          onChange={(e) => setSearchTerm(e.target.value)}
                        />
                        <button
                          type="button"
                          className="m-btn sm"
                          aria-label={es ? 'Abrir diccionario de correcciones' : 'Open corrections dictionary'}
                          title={es ? 'Diccionario de correcciones' : 'Corrections dictionary'}
                          onClick={() => setShowDict(true)}
                        >
                          <BookOpen size={12} />
                        </button>
                      </div>

                      <div className="pop-seg">
                        <button
                          type="button"
                          className={locale === 'es' ? 'is-active' : ''}
                          onClick={() => setLocale('es')}
                        >
                          Español
                        </button>
                        <button
                          type="button"
                          className={locale === 'en' ? 'is-active' : ''}
                          onClick={() => setLocale('en')}
                        >
                          English
                        </button>
                      </div>

                      <div className="seg-list">
                        {filteredSegments.map((seg) => {
                          const isCurrent = seg.id === activeSegId;
                          const inRange = seg.end > start + 0.05 && seg.start < end - 0.05;
                          const isEditing = editingSegId === seg.id;
                          return (
                            <div
                              key={seg.id}
                              ref={isCurrent ? activeSegRowRef : undefined}
                              role="button"
                              tabIndex={isEditing ? -1 : 0}
                              className={`seg-item ${inRange ? 'in-range' : ''} ${isCurrent ? 'is-current' : ''}`}
                              onClick={() => !isEditing && seekTo(seg.start)}
                              onKeyDown={(e) => {
                                if (!isEditing && (e.key === 'Enter' || e.key === ' ')) {
                                  e.preventDefault();
                                  seekTo(seg.start);
                                }
                              }}
                            >
                              <span className="mono" style={{ fontSize: 12.5, color: 'var(--ink-muted)' }}>
                                {fmtTime(seg.start)}
                              </span>
                              {isEditing ? (
                                <form
                                  style={{ display: 'flex', gap: 4 }}
                                  onClick={(e) => e.stopPropagation()}
                                  onSubmit={(e) => {
                                    e.preventDefault();
                                    handleSaveSegmentEdit(seg.id);
                                  }}
                                >
                                  <input
                                    className="c-input"
                                    style={{ padding: '4px 6px' }}
                                    value={editingText}
                                    autoFocus
                                    onChange={(e) => setEditingText(e.target.value)}
                                  />
                                  <button type="submit" className="m-btn sm primary">
                                    OK
                                  </button>
                                </form>
                              ) : (
                                <span style={{ fontSize: 14 }}>{seg.text}</span>
                              )}
                              {!isEditing && (
                                <button
                                  type="button"
                                  className="m-btn sm ghost"
                                  aria-label={es ? 'Editar subtítulo' : 'Edit caption'}
                                  title={es ? 'Editar subtítulo' : 'Edit caption'}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    setEditingSegId(seg.id);
                                    setEditingText(seg.text);
                                  }}
                                >
                                  <Edit3 size={11} />
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </>
                  )}

                  {activeTool === 'exports' && (
                    <>
                      <div style={{ display: 'flex', gap: 6 }}>
                        <button type="button" className="m-btn sm" style={{ flex: 1 }} onClick={handleCopyCli}>
                          {copiedCli ? <Check size={12} /> : <CopyIcon size={12} />}
                          {copiedCli ? copy.copied : copy.copyCli}
                        </button>
                        <button type="button" className="m-btn sm" style={{ flex: 1 }} onClick={handleDownloadAss}>
                          <Download size={12} />
                          .ASS
                        </button>
                      </div>

                      {caps.runtime === 'local-api' && !activeVideo.isLocalUpload && !activeVideo.isDemo && (
                        <button type="button" className="m-btn sm" onClick={handleQueueLocalRender}>
                          <Clapperboard size={12} />
                          {copy.renderLocal}
                        </button>
                      )}

                      <pre className="code-block">{cliCommand}</pre>

                      <div className="pop-section-label">
                        {copy.exportsTab} ({exportsList.length})
                      </div>
                      {exportsList.length === 0 ? (
                        <div style={{ fontSize: 13, color: 'var(--ink-muted)' }}>{copy.exportsEmptyBody}</div>
                      ) : (
                        <div className="exports-mini-list">
                          {exportsList.map((clip) => (
                            <div key={clip.id} className="export-mini-card">
                              <video src={clip.url} controls playsInline />
                              <div style={{ padding: 10, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                                <span className="mono" style={{ fontSize: 12, color: 'var(--ink-secondary)' }}>
                                  {clip.duration.toFixed(1)}s · {fmtBytes(clip.size)}
                                </span>
                                <div style={{ display: 'flex', gap: 4 }}>
                                  <a
                                    className="m-btn sm primary"
                                    style={{ textDecoration: 'none' }}
                                    href={clip.url}
                                    download={clip.name}
                                    aria-label={es ? `Descargar ${clip.name}` : `Download ${clip.name}`}
                                  >
                                    <Download size={11} />
                                  </a>
                                  <button
                                    type="button"
                                    className="m-btn sm ghost danger"
                                    aria-label={es ? `Eliminar ${clip.name}` : `Delete ${clip.name}`}
                                    onClick={() => handleRemoveExport(clip.id)}
                                  >
                                    <Trash2 size={11} />
                                  </button>
                                </div>
                              </div>
                            </div>
                          ))}
                        </div>
                      )}
                    </>
              )}
            </div>
          </aside>
        )}

        {/* Center Column: Source Telemetry + 16:9 Source + Camera Trajectory Oscilloscope + Timeline */}
        <section className="center-col">
          {!focusMode && (
            <div className="stage-bar">
              <div className="stage-bar-left">
                <span className="stage-tag is-amber">{copy.modeNames[settings.mode].title}</span>
                <span className="stage-tag mono">
                  {activeVideo.width}×{activeVideo.height} · 16:9
                </span>
                <span className="stage-tag is-live mono">{engineTelemetry}</span>
              </div>
              <div className="stage-bar-right">
                <button
                  type="button"
                  className={`m-btn sm ${trackingBusy ? 'live' : ''}`}
                  disabled={trackingBusy || useSynthetic || videoMissing}
                  onClick={handleRunYunet}
                >
                  <ScanFace size={12} />
                  <span>
                    {trackingBusy ? `${Math.round(trackProgress * 100)}%` : 'YuNet ONNX'}
                  </span>
                </button>
                <button
                  type="button"
                  className={`m-btn sm ${cvHud ? 'live' : ''}`}
                  aria-pressed={cvHud}
                  onClick={() => setCvHud((v) => !v)}
                >
                  {cvHud ? <Eye size={12} /> : <EyeOff size={12} />}
                  HUD
                </button>
              </div>
            </div>
          )}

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

          {!focusMode && (
            <CameraTelemetryStrip
              track={track}
              mode={settings.mode}
              currentTime={currentTime}
              start={start}
              end={end}
              onSeek={seekTo}
              locale={locale}
            />
          )}

          <div className="timeline-shell">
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
              locale={locale}
            />
          </div>

          {!focusMode && (
            <div className="shortcut-footer">
              <span>
                {es
                  ? 'Espacio reproducir · I entrada · O salida · P ver corte · F foco'
                  : 'Space play · I mark in · O mark out · P play cut · F focus'}
              </span>
              <span>
                {es
                  ? 'Shift + clic en palabra extiende el rango · Clic en onda o trayectoria salta'
                  : 'Shift + click word extends range · Click waveform or trajectory to scrub'}
              </span>
            </div>
          )}
        </section>

        {/* Right Column: Master 9:16 Vertical Monitor + Audio Spectrum + Quick Style/Hook Deck */}
        <aside className="preview-col">
          <div className="master-head">
            <span className="master-title">
              <span className="status-pulse" />
              MASTER · {settings.aspect}
            </span>
            <span className="master-preset mono">
              {presetLabel}
              {safeZone !== 'off' ? ` · ${safeZone.toUpperCase()}` : ''}
            </span>
          </div>

          <div
            ref={masterChassisRef}
            className={`preview-card ${aspectCardClass}`}
            onMouseMove={handleMasterPointerMove}
            onMouseLeave={handleMasterPointerLeave}
          >
            <canvas
              ref={outputCanvasRef}
              width={540}
              height={960}
              role="img"
              aria-label={es ? `Vista previa vertical ${settings.aspect}` : `Vertical preview ${settings.aspect}`}
            />
            <div className="preview-glare" aria-hidden="true" />
            {outsideCut && <span className="outside-flag">OUTSIDE CUT</span>}
          </div>

          <div className="audio-strip-box">
            <AudioSpectrum
              currentTime={currentTime}
              duration={duration}
              isPlaying={playing}
              peaks={wavePeaks}
              analyser={null}
            />
          </div>

          {!focusMode && (
            <div className="preview-quick-panel">
              <div className="quick-row-head">
                <span>{es ? 'Estilo rápido' : 'Quick style'}</span>
                <button
                  type="button"
                  className="quick-link"
                  onClick={() => selectTool('style')}
                >
                  {es ? 'Más ajustes →' : 'More →'}
                </button>
              </div>
              <div className="quick-preset-pills">
                {Object.values(presets).map((p) => (
                  <button
                    key={p.name}
                    type="button"
                    className={`quick-pill ${settings.style === p.name ? 'is-active' : ''}`}
                    onClick={() => setSettings((s) => ({ ...s, style: p.name }))}
                  >
                    <span className="quick-swatch" style={{ background: p.highlight_color }} />
                    <span>{p.name}</span>
                  </button>
                ))}
              </div>

              <label className="field-group" style={{ marginTop: 4 }}>
                <span>{copy.hookLabel}</span>
                <input
                  className="c-input"
                  type="text"
                  placeholder={copy.hookPlaceholder}
                  value={settings.hook}
                  onChange={(e) => setSettings((s) => ({ ...s, hook: e.target.value }))}
                />
              </label>

              <div className="quick-meta-row">
                <div className="pop-seg">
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
                <div className="pop-seg">
                  {(
                    [
                      ['off', 'Off'],
                      ['tiktok', 'TT'],
                      ['reels', 'IG'],
                      ['shorts', 'YT'],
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
            </div>
          )}
        </aside>
      </main>

      {/* Scrollable Clean Monochrome Editorial Experience below the studio */}
      {!focusMode && (
        <EditorialShowcase
          locale={locale}
          track={track}
          activeVideoTitle={activeVideo.title}
          onLaunchPreset={handleLaunchShowcasePreset}
          onScrollToStudio={() => window.scrollTo({ top: 0, behavior: 'smooth' })}
        />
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
                <button type="button" className="m-btn sm primary" onClick={t.onAction}>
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
