export type Locale = 'en' | 'es';

export type AspectKey = '9:16' | '4:5' | '1:1';

export type FramingMode =
  | 'smart_crop'
  | 'blur_bg'
  | 'split_screen'
  | 'center_crop'
  | 'manual_crop'
  | 'fit_color'
  | 'stack'
  | 'pip';

export type SafeZonePlatform = 'off' | 'tiktok' | 'reels' | 'shorts';

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface LayoutParams {
  region_a: Rect | null;
  region_b: Rect | null;
  fit_a: 'cover' | 'fit';
  fit_b: 'cover' | 'fit';
  split: number;
  pip_size: number;
  pip_corner: 'tl' | 'tr' | 'bl' | 'br';
  pip_shape: 'circle' | 'square';
  bg_color: string;
}

export interface WordItem {
  word: string;
  start: number;
  end: number;
  probability?: number;
}

export interface SegmentItem {
  id: number;
  start: number;
  end: number;
  text: string;
  words: WordItem[];
}

export interface TranscriptResult {
  video_path: string;
  language: string;
  duration: number;
  segments: SegmentItem[];
}

export interface HighlightCandidate {
  start: number;
  end: number;
  duration: number;
  score: number;
  hook_suggestion: string;
  preview_text: string;
  reasons: string[];
}

export interface StylePreset {
  name: string;
  description: string;
  font_name: string;
  font_size: number;
  bold: boolean;
  uppercase: boolean;
  primary_color: string;
  highlight_color: string;
  secondary_highlight_color: string;
  outline_color: string;
  back_color: string;
  outline_width: number;
  shadow_depth: number;
  margin_v: number;
  alignment: number;
  max_words_per_chunk: number;
  max_chars_per_chunk: number;
  pop_scale: number;
}

export interface TrackFace {
  x: number;
  y: number;
  w: number;
  h: number;
  active: boolean;
  score?: number;
  motion?: number;
  mouth?: [number, number, number, number];
}

export interface TrackSample {
  t: number;
  x_norm: number;
  faces: TrackFace[];
}

export interface TrackKeyframe {
  t: number;
  x: number;
  x_norm: number;
}

export interface SpeakerTrack {
  start: number;
  end: number;
  src_width: number;
  src_height: number;
  target_width: number;
  target_height: number;
  crop_width: number;
  crop_height: number;
  pan_duration: number;
  keyframes: TrackKeyframe[];
  samples: TrackSample[];
  engine?: 'yunet-onnx-web' | 'yunet-opencv' | 'preset';
  inference_ms?: number;
}

export interface VideoItem {
  id: string;
  name: string;
  title: string;
  subtitle?: string;
  badge?: string;
  url: string;
  size: number;
  mtime: number;
  width: number;
  height: number;
  fps: number;
  duration: number;
  isDemo?: boolean;
  isLocalUpload?: boolean;
  recommendedMode?: FramingMode;
  recommendedStyle?: string;
  recommendedHook?: string;
  recommendedLayout?: Partial<LayoutParams>;
}

export interface ExportedClip {
  id: string;
  name: string;
  url: string;
  size: number;
  duration: number;
  aspect: AspectKey;
  mode: FramingMode;
  style: string;
  createdAt: number;
  mimeType?: string;
}

export interface StudioSettings {
  aspect: AspectKey;
  mode: FramingMode;
  style: string;
  hook: string;
  hook_duration: number | null;
  watermark: string;
  progress_bar: boolean;
  language: string;
  model: string;
  engine: 'auto' | 'gpu' | 'cpu';
  layout: LayoutParams;
}

export interface SystemCapabilities {
  runtime: 'local-api' | 'browser-demo';
  gpuAvailable: boolean;
  gpuName: string | null;
  onnxReady: boolean;
}

export const ASPECT_SIZES: Record<AspectKey, [number, number]> = {
  '9:16': [1080, 1920],
  '4:5': [1080, 1350],
  '1:1': [1080, 1080],
};

export const LAYOUT_MODES = new Set<FramingMode>(['manual_crop', 'fit_color', 'stack', 'pip']);
