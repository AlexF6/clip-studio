import type {
  SegmentItem,
  SpeakerTrack,
  StylePreset,
  TranscriptResult,
  VideoItem,
  WordItem,
} from '../types';

export const DEFAULT_PRESETS: Record<string, StylePreset> = {
  hormozi: {
    name: 'hormozi',
    description: 'Bold uppercase, crisp black stroke, yellow/green word pop',
    font_name: 'Montserrat',
    font_size: 82,
    bold: true,
    uppercase: true,
    primary_color: '#FFFFFF',
    highlight_color: '#FFE600',
    secondary_highlight_color: '#2DD4A0',
    outline_color: '#000000',
    back_color: '#80000000',
    outline_width: 7,
    shadow_depth: 4,
    margin_v: 440,
    alignment: 2,
    max_words_per_chunk: 3,
    max_chars_per_chunk: 20,
    pop_scale: 115,
  },
  tiktok: {
    name: 'tiktok',
    description: 'Modern mixed-case with electric cyan & coral accent',
    font_name: 'Montserrat',
    font_size: 74,
    bold: true,
    uppercase: false,
    primary_color: '#FFFFFF',
    highlight_color: '#00F2FE',
    secondary_highlight_color: '#FF3B6B',
    outline_color: '#000000',
    back_color: '#90000000',
    outline_width: 5,
    shadow_depth: 3,
    margin_v: 420,
    alignment: 2,
    max_words_per_chunk: 4,
    max_chars_per_chunk: 24,
    pop_scale: 110,
  },
  minimal: {
    name: 'minimal',
    description: 'Clean editorial lower-third with warm amber highlight',
    font_name: 'Inter',
    font_size: 62,
    bold: true,
    uppercase: false,
    primary_color: '#F5F5F7',
    highlight_color: '#F5B82E',
    secondary_highlight_color: '#F5B82E',
    outline_color: '#111111',
    back_color: '#60000000',
    outline_width: 4,
    shadow_depth: 2,
    margin_v: 330,
    alignment: 2,
    max_words_per_chunk: 5,
    max_chars_per_chunk: 30,
    pop_scale: 104,
  },
};

function makeTimedSegment(id: number, start: number, end: number, text: string): SegmentItem {
  const tokens = text.split(/\s+/).filter(Boolean);
  const weights = tokens.map((t) => t.length + 2);
  const total = weights.reduce((a, b) => a + b, 0) || 1;
  let acc = 0;
  const words: WordItem[] = tokens.map((word, idx) => {
    const w0 = start + ((end - start) * acc) / total;
    acc += weights[idx];
    const w1 = start + ((end - start) * acc) / total;
    return {
      word,
      start: Number(w0.toFixed(3)),
      end: Number(Math.max(w0 + 0.08, w1 - 0.02).toFixed(3)),
      probability: 0.98,
    };
  });
  return { id, start, end, text, words };
}

export const DEMO_VIDEOS: VideoItem[] = [
  {
    id: 'podcast-2p',
    name: 'podcast-2p.mp4',
    title: 'Podcast · 2 Hosts',
    subtitle: 'Smart Crop & Split Screen',
    badge: '2-Speaker',
    url: '/demo/podcast-2p.mp4',
    size: 9_988_989,
    mtime: Date.now() / 1000,
    width: 1280,
    height: 720,
    fps: 24,
    duration: 10.58,
    isDemo: true,
    recommendedMode: 'smart_crop',
    recommendedStyle: 'hormozi',
    recommendedHook: 'THE BIGGEST CREATOR MISTAKE',
  },
  {
    id: 'creator-solo',
    name: 'creator-solo.mp4',
    title: 'Creator · Solo Pan',
    subtitle: 'Motion Track & Blur BG',
    badge: 'Motion',
    url: '/demo/creator-solo.mp4',
    size: 3_840_409,
    mtime: Date.now() / 1000 - 60,
    width: 1280,
    height: 720,
    fps: 24,
    duration: 12.03,
    isDemo: true,
    recommendedMode: 'smart_crop',
    recommendedStyle: 'tiktok',
    recommendedHook: 'STOP PAYING FOR CLOUD EDITORS',
  },
  {
    id: 'tutorial-pip',
    name: 'tutorial-pip.mp4',
    title: 'Tutorial · Cam + Screen',
    subtitle: 'Stack & Picture-in-Pic',
    badge: 'Stack / PiP',
    url: '/demo/tutorial-pip.mp4',
    size: 3_544_082,
    mtime: Date.now() / 1000 - 120,
    width: 1280,
    height: 720,
    fps: 24,
    duration: 8.04,
    isDemo: true,
    recommendedMode: 'stack',
    recommendedStyle: 'minimal',
    recommendedHook: 'VERTICAL CLIPS IN SECONDS',
    recommendedLayout: {
      region_a: { x: 0.56, y: 0.04, w: 0.42, h: 0.92 },
      region_b: { x: 0.03, y: 0.14, w: 0.52, h: 0.74 },
      split: 0.46,
      fit_a: 'cover',
      fit_b: 'fit',
    },
  },
];

export const DEMO_TRANSCRIPTS: Record<string, TranscriptResult> = {
  'podcast-2p.mp4': {
    video_path: 'demo/podcast-2p.mp4',
    language: 'en',
    duration: 10.58,
    segments: [
      makeTimedSegment(0, 0.05, 3.95, 'The biggest mistake creators make? Spending 3 hours editing one short clip.'),
      makeTimedSegment(1, 4.05, 7.65, 'Exactly! With local AI tracking, you cut that down to 10 seconds.'),
      makeTimedSegment(2, 7.75, 10.45, 'And the best part? Your video never leaves your computer.'),
    ],
  },
  'creator-solo.mp4': {
    video_path: 'demo/creator-solo.mp4',
    language: 'en',
    duration: 12.03,
    segments: [
      makeTimedSegment(0, 0.05, 2.35, 'Wait — stop paying for cloud video editors!'),
      makeTimedSegment(1, 2.45, 6.75, 'You can run face tracking and dynamic subtitles 100% locally on your GPU,'),
      makeTimedSegment(2, 6.85, 10.55, '8 times faster, more secure, and completely free.'),
      makeTimedSegment(3, 10.65, 11.95, 'What are you waiting for?'),
    ],
  },
  'tutorial-pip.mp4': {
    video_path: 'demo/tutorial-pip.mp4',
    language: 'en',
    duration: 8.04,
    segments: [
      makeTimedSegment(0, 0.05, 3.85, 'Now you can create stunning vertical clips without any extra effort.'),
      makeTimedSegment(1, 4.15, 7.9, 'Just use this simple layout and let your content shine.'),
    ],
  },
};

export const DEMO_TRACKS: Record<string, SpeakerTrack> = {
  'podcast-2p.mp4': {
    start: 0,
    end: 10.58,
    src_width: 1280,
    src_height: 720,
    target_width: 1080,
    target_height: 1920,
    crop_width: 406,
    crop_height: 720,
    pan_duration: 0.45,
    engine: 'preset',
    keyframes: [
      { t: 0, x: 96, x_norm: 0.23 },
      { t: 4.0, x: 806, x_norm: 0.79 },
      { t: 7.75, x: 96, x_norm: 0.23 },
    ],
    samples: Array.from({ length: 22 }, (_, i) => {
      const t = Number((i * 0.5).toFixed(2));
      const rightActive = t >= 4.0 && t < 7.75;
      return {
        t,
        x_norm: rightActive ? 0.79 : 0.23,
        faces: [
          { x: 0.17, y: 0.13, w: 0.12, h: 0.28, active: !rightActive, score: 0.96, motion: !rightActive ? 10.4 : 0.9 },
          { x: 0.72, y: 0.17, w: 0.12, h: 0.28, active: rightActive, score: 0.95, motion: rightActive ? 11.2 : 1.1 },
        ],
      };
    }),
  },
  'creator-solo.mp4': {
    start: 0,
    end: 12.03,
    src_width: 1280,
    src_height: 720,
    target_width: 1080,
    target_height: 1920,
    crop_width: 406,
    crop_height: 720,
    pan_duration: 0.45,
    engine: 'preset',
    keyframes: [
      { t: 0, x: 256, x_norm: 0.36 },
      { t: 1.4, x: 512, x_norm: 0.56 },
      { t: 5.0, x: 540, x_norm: 0.58 },
      { t: 10.0, x: 512, x_norm: 0.56 },
    ],
    samples: Array.from({ length: 25 }, (_, i) => {
      const t = Number((i * 0.5).toFixed(2));
      const nx = t < 1.5 ? 0.36 + 0.2 * (t / 1.5) : 0.56 + 0.02 * Math.sin(t * 0.8);
      return {
        t,
        x_norm: Number(nx.toFixed(4)),
        faces: [{ x: Number((nx - 0.06).toFixed(4)), y: 0.1, w: 0.12, h: 0.26, active: true, score: 0.97, motion: 9.2 }],
      };
    }),
  },
  'tutorial-pip.mp4': {
    start: 0,
    end: 8.04,
    src_width: 1280,
    src_height: 720,
    target_width: 1080,
    target_height: 1920,
    crop_width: 406,
    crop_height: 720,
    pan_duration: 0.45,
    engine: 'preset',
    keyframes: [{ t: 0, x: 800, x_norm: 0.78 }],
    samples: Array.from({ length: 17 }, (_, i) => ({
      t: Number((i * 0.5).toFixed(2)),
      x_norm: 0.78,
      faces: [{ x: 0.71, y: 0.11, w: 0.15, h: 0.32, active: true, score: 0.96, motion: 8.5 }],
    })),
  },
};

export const DEFAULT_CORRECTIONS: Record<string, string> = {
  'local ai': 'Local AI',
  'gpu': 'GPU',
  'cpu': 'CPU',
};
