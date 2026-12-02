import type {
  HighlightCandidate,
  Rect,
  StudioSettings,
  StylePreset,
  TranscriptResult,
  WordItem,
} from '../types';

export const POWER_WORDS = new Set([
  'nunca', 'siempre', 'secreto', 'error', 'dinero', 'gratis', 'importante', 'increíble',
  'mejor', 'peor', 'clave', 'éxito', '100', 'millones', 'cero', 'rápido', 'privado', 'local',
  'never', 'always', 'secret', 'mistake', 'money', 'free', 'important', 'incredible', 'insane',
  'best', 'worst', 'key', 'success', 'million', 'millions', 'zero', 'faster', 'private',
  'stop', 'gpu', 'ai', 'ten', 'three', 'eight', 'seconds',
]);

const HOOK_KEYWORDS_ES = new Set([
  'secreto', 'error', 'importante', 'nunca', 'siempre', 'verdad', 'problema', 'solución',
  'dinero', 'clave', 'increíble', 'consejo', 'truco', 'cómo', 'nadie', 'mejor', 'peor',
  'cuidado', 'atención', 'ejemplo', 'paso', 'estrategia', 'futuro', 'ia', 'éxito', 'rápido', 'gratis', 'privado',
]);

const HOOK_KEYWORDS_EN = new Set([
  'secret', 'mistake', 'important', 'never', 'always', 'truth', 'problem', 'solution',
  'money', 'key', 'incredible', 'insane', 'tip', 'trick', 'nobody', 'best', 'worst',
  'stop', 'wait', 'example', 'step', 'strategy', 'future', 'ai', 'gpu', 'local', 'private',
  'faster', 'free', 'zero', 'success', 'seconds', 'hours',
]);

const HOOK_PHRASES = [
  'por qué', 'nadie te cuenta', 'el error', 'la clave', 'sin pagar',
  'biggest mistake', 'best part', 'stop paying', 'here is the secret', 'nobody tells',
];

export interface SubtitleEvent {
  t0: number;
  t1: number;
  chunk: WordItem[];
  idx: number;
}

export function isPowerWord(word: string): boolean {
  if (/[!?$%]|\d/.test(word)) return true;
  const clean = word.replace(/[^\p{L}\p{N}_]+/gu, '').toLowerCase();
  return POWER_WORDS.has(clean);
}

function normWord(token: string): string {
  return token.replace(/[^\p{L}\p{N}_]+/gu, '').toLowerCase();
}

export function applyCorrections(words: WordItem[], rules: Record<string, string>): WordItem[] {
  const entries = Object.entries(rules)
    .map(([src, dst]) => ({
      key: src.split(/\s+/).map(normWord).filter(Boolean),
      dst: dst.trim() ? dst.trim().split(/\s+/) : [],
    }))
    .filter((r) => r.key.length > 0)
    .sort((a, b) => b.key.length - a.key.length);

  if (!entries.length || !words.length) return [...words];
  const norms = words.map((w) => normWord(w.word));
  const out: WordItem[] = [];
  let i = 0;

  while (i < words.length) {
    let matched = false;
    for (const { key, dst } of entries) {
      const n = key.length;
      if (i + n > words.length) continue;
      let ok = true;
      for (let k = 0; k < n; k++) {
        if (norms[i + k] !== key[k]) {
          ok = false;
          break;
        }
      }
      if (!ok) continue;
      const first = words[i];
      const last = words[i + n - 1];
      const lead = (first.word.match(/^[^\p{L}\p{N}_]*/u) || [''])[0];
      const trail = (last.word.match(/[^\p{L}\p{N}_]*$/u) || [''])[0];
      const step = (last.end - first.start) / Math.max(1, dst.length);
      dst.forEach((tok, k) => {
        const text = (k === 0 ? lead : '') + tok + (k === dst.length - 1 ? trail : '');
        out.push({
          word: text,
          start: Number((first.start + k * step).toFixed(3)),
          end: Number((first.start + (k + 1) * step).toFixed(3)),
          probability: first.probability ?? 1,
        });
      });
      i += n;
      matched = true;
      break;
    }
    if (!matched) {
      out.push(words[i]);
      i += 1;
    }
  }
  return out;
}

export function buildSubtitleEvents(
  words: WordItem[],
  preset: StylePreset,
  clipDur: number,
): SubtitleEvent[] {
  const chunks: WordItem[][] = [];
  let cur: WordItem[] = [];
  let chars = 0;

  for (const w of words) {
    if (cur.length) {
      const last = cur[cur.length - 1];
      const gap = w.start - last.end;
      if (
        gap > 0.42 ||
        /[.!?:;]$/.test(last.word) ||
        cur.length >= preset.max_words_per_chunk ||
        chars + 1 + w.word.length > preset.max_chars_per_chunk
      ) {
        chunks.push(cur);
        cur = [];
        chars = 0;
      }
    }
    cur.push(w);
    chars += w.word.length + (chars > 0 ? 1 : 0);
  }
  if (cur.length) chunks.push(cur);

  const events: SubtitleEvent[] = [];
  chunks.forEach((chunk, ci) => {
    chunk.forEach((w, idx) => {
      let t1: number;
      if (idx < chunk.length - 1) {
        t1 = Math.max(w.end, chunk[idx + 1].start);
      } else {
        const next = ci + 1 < chunks.length ? chunks[ci + 1][0].start : clipDur;
        t1 = Math.min(next, Math.max(w.end, w.start + 0.22) + 0.1);
      }
      if (t1 <= w.start) t1 = w.start + 0.12;
      events.push({ t0: w.start, t1, chunk, idx });
    });
  });
  return events;
}

export function hexToAssColor(hex: string, includeAlpha = false): string {
  const clean = hex.trim().replace(/^#/, '');
  if (clean.length === 6) {
    const [r, g, b] = [clean.slice(0, 2), clean.slice(2, 4), clean.slice(4, 6)];
    return (includeAlpha ? `&H00${b}${g}${r}&` : `&H${b}${g}${r}&`).toUpperCase();
  }
  if (clean.length === 8) {
    const [a, r, g, b] = [clean.slice(0, 2), clean.slice(2, 4), clean.slice(4, 6), clean.slice(6, 8)];
    return `&H${a}${b}${g}${r}&`.toUpperCase();
  }
  return '&H00FFFFFF&';
}

export function formatAssTime(sec: number): string {
  const s = Math.max(0, sec);
  let hours = Math.floor(s / 3600);
  let mins = Math.floor((s % 3600) / 60);
  let secs = Math.floor(s % 60);
  let centis = Math.round((s - Math.floor(s)) * 100);
  if (centis >= 100) {
    secs += 1;
    centis -= 100;
  }
  if (secs >= 60) {
    mins += 1;
    secs -= 60;
  }
  if (mins >= 60) {
    hours += 1;
    mins -= 60;
  }
  return `${hours}:${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}.${String(centis).padStart(2, '0')}`;
}

function escapeAss(t: string): string {
  return t.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}');
}

export function generateAssText(opts: {
  words: WordItem[];
  preset: StylePreset;
  clipDuration: number;
  hookText?: string;
  hookDuration?: number | null;
  watermarkText?: string;
  progressBar?: boolean;
  playResX: number;
  playResY: number;
}): string {
  const { words, preset, clipDuration, hookText, hookDuration, watermarkText, progressBar, playResX, playResY } = opts;
  const primaryAss = hexToAssColor(preset.primary_color, true);
  const highlightC = hexToAssColor(preset.highlight_color, false);
  const secondaryC = hexToAssColor(preset.secondary_highlight_color, false);
  const primaryC = hexToAssColor(preset.primary_color, false);
  const outlineAss = hexToAssColor(preset.outline_color, true);
  const backAss = hexToAssColor(preset.back_color, true);
  const boldFlag = preset.bold ? -1 : 0;
  const vs = playResY / 1920;
  const marginV = Math.round(preset.margin_v * vs);
  const hookMargin = Math.round(210 * vs);
  const wmMargin = Math.round(160 * vs);

  const lines: string[] = [
    '[Script Info]',
    'Title: Clips Studio Dynamic Subtitles',
    'ScriptType: v4.00+',
    'WrapStyle: 0',
    'ScaledBorderAndShadow: yes',
    'YCbCr Matrix: TV.709',
    `PlayResX: ${playResX}`,
    `PlayResY: ${playResY}`,
    '',
    '[V4+ Styles]',
    'Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding',
    `Style: MainSub,${preset.font_name},${preset.font_size},${primaryAss},${primaryAss},${outlineAss},${backAss},${boldFlag},0,0,0,100,100,1,0,1,${preset.outline_width},${preset.shadow_depth},${preset.alignment},60,60,${marginV},1`,
    `Style: HookBox,${preset.font_name},56,&H00FFFFFF&,&H00FFFFFF&,&H18101010&,&H18101010&,-1,0,0,0,100,100,1,0,3,22,0,8,80,80,${hookMargin},1`,
    `Style: Watermark,${preset.font_name},38,&H60FFFFFF&,&H60FFFFFF&,&H90000000&,&H00000000&,-1,0,0,0,100,100,2,0,1,2,1,2,60,60,${wmMargin},1`,
    `Style: ProgressBar,${preset.font_name},20,${hexToAssColor('#F5B82E', true)},${hexToAssColor('#F5B82E', true)},&H00000000&,&H00000000&,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1`,
    '',
    '[Events]',
    'Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text',
  ];

  if (progressBar && clipDuration > 0.5) {
    const steps = Math.min(80, Math.max(20, Math.round(clipDuration * 10)));
    const dt = clipDuration / steps;
    for (let s = 0; s < steps; s++) {
      const wPx = Math.round(((s + 1) / steps) * playResX);
      lines.push(
        `Dialogue: 0,${formatAssTime(s * dt)},${formatAssTime(Math.min(clipDuration, (s + 1) * dt))},ProgressBar,,0,0,0,,{\\pos(0,0)\\p1}m 0 0 l ${wPx} 0 l ${wPx} 14 l 0 14{\\p0}`,
      );
    }
  }
  if (hookText?.trim()) {
    const hEnd = hookDuration ? Math.min(clipDuration, hookDuration) : clipDuration;
    lines.push(`Dialogue: 1,0:00:00.00,${formatAssTime(hEnd)},HookBox,,0,0,0,,{\\fad(180,220)}${escapeAss(hookText.trim())}`);
  }
  if (watermarkText?.trim()) {
    lines.push(`Dialogue: 1,0:00:00.00,${formatAssTime(clipDuration)},Watermark,,0,0,0,,${escapeAss(watermarkText.trim())}`);
  }

  const events = buildSubtitleEvents(words, preset, clipDuration);
  for (const ev of events) {
    const tokens = ev.chunk.map((tokenObj, j) => {
      const raw = preset.uppercase ? tokenObj.word.toUpperCase() : tokenObj.word;
      const esc = escapeAss(raw);
      if (j === ev.idx) {
        const c = isPowerWord(raw) ? secondaryC : highlightC;
        return `{\\1c${c}\\bord${preset.outline_width + 1.5}}${esc}{\\1c${primaryC}\\bord${preset.outline_width}}`;
      }
      return esc;
    });
    let txt = tokens.join(' ');
    if (ev.idx === 0 && preset.pop_scale > 100) {
      txt = `{\\fscx${preset.pop_scale}\\fscy${preset.pop_scale}\\t(0,90,\\fscx100\\fscy100)}${txt}`;
    }
    lines.push(`Dialogue: 2,${formatAssTime(ev.t0)},${formatAssTime(ev.t1)},MainSub,,0,0,0,,${txt}`);
  }

  return lines.join('\n') + '\n';
}

export function findBestHighlights(
  transcript: TranscriptResult,
  count = 3,
  minDur = 4,
  maxDur = 58,
): HighlightCandidate[] {
  const segs = transcript.segments;
  if (!segs.length) return [];
  const kwSet = transcript.language?.startsWith('es') ? HOOK_KEYWORDS_ES : HOOK_KEYWORDS_EN;
  const candidates: HighlightCandidate[] = [];

  for (let i = 0; i < segs.length; i++) {
    const startT = segs[i].start;
    const parts: string[] = [];
    let wordCount = 0;
    for (let j = i; j < segs.length; j++) {
      const endT = segs[j].end;
      const dur = endT - startT;
      parts.push(segs[j].text.trim());
      wordCount += segs[j].words?.length || segs[j].text.split(/\s+/).length;
      if (dur < minDur) continue;
      if (dur > maxDur) break;

      const full = parts.join(' ');
      const lower = full.toLowerCase();
      const words = lower.match(/[\p{L}\p{N}_]+/gu) || [];
      let score = 0;
      const reasons: string[] = [];

      const wps = wordCount / Math.max(1, dur);
      if (wps >= 2.0 && wps <= 4.3) {
        score += 3.0;
        reasons.push(`Dynamic pace (${wps.toFixed(1)} w/s)`);
      } else if (wps > 1.4) {
        score += 1.5;
      }

      const q = (full.match(/[?¿]/g) || []).length;
      const ex = (full.match(/[!¡]/g) || []).length;
      if (q) {
        score += Math.min(2.5, q * 1.2);
        reasons.push('Hook question');
      }
      if (ex) {
        score += Math.min(2.0, ex);
        reasons.push('High emphasis');
      }

      const hits = [...new Set(words.filter((w) => kwSet.has(w)))];
      const phraseHits = HOOK_PHRASES.filter((p) => lower.includes(p));
      if (hits.length + phraseHits.length > 0) {
        score += Math.min(3.5, (hits.length + phraseHits.length) * 1.1);
        reasons.push(`Keywords (${[...hits, ...phraseHits].slice(0, 3).join(', ')})`);
      }

      if (/\b\d+\b/.test(full)) {
        score += 1.2;
        reasons.push('Concrete numbers');
      }
      if (/[.!?]$/.test(segs[j].text.trim())) score += 1.0;

      const first = segs[i].text.trim();
      const hook = first.length > 48 ? first.slice(0, 45).replace(/\s+\S*$/, '') + '…' : first;
      candidates.push({
        start: Number(startT.toFixed(2)),
        end: Number(endT.toFixed(2)),
        duration: Number(dur.toFixed(2)),
        score: Number(score.toFixed(2)),
        hook_suggestion: hook,
        preview_text: full.length > 180 ? full.slice(0, 177) + '…' : full,
        reasons: reasons.length ? reasons : ['Clean vocal segment'],
      });
    }
  }

  candidates.sort((a, b) => b.score - a.score);
  const selected: HighlightCandidate[] = [];
  for (const c of candidates) {
    const overlaps = selected.some((s) => !(c.end <= s.start + 1.5 || c.start >= s.end - 1.5));
    if (!overlaps) selected.push(c);
    if (selected.length >= count) break;
  }
  return selected.sort((a, b) => a.start - b.start);
}

function fmtRect(r: Rect): string {
  return `${r.x.toFixed(3)},${r.y.toFixed(3)},${r.w.toFixed(3)},${r.h.toFixed(3)}`;
}

export function buildCliCommand(videoName: string, start: number, end: number, s: StudioSettings): string {
  const parts = [
    `.venv/bin/python clip.py make input/${videoName}`,
    `  --start ${start.toFixed(2)} --end ${end.toFixed(2)}`,
    `  --aspect ${s.aspect} --mode ${s.mode} --style ${s.style}`,
  ];
  if (s.layout.region_a && ['manual_crop', 'fit_color', 'stack', 'pip'].includes(s.mode)) {
    parts.push(`  --region-a ${fmtRect(s.layout.region_a)}`);
  }
  if (s.layout.region_b && ['stack', 'pip'].includes(s.mode)) {
    parts.push(`  --region-b ${fmtRect(s.layout.region_b)}`);
  }
  if (s.mode === 'stack') parts.push(`  --split ${s.layout.split.toFixed(2)}`);
  if (s.mode === 'pip') parts.push(`  --pip-corner ${s.layout.pip_corner} --pip-shape ${s.layout.pip_shape}`);
  if (s.mode === 'fit_color' || s.mode === 'stack') parts.push(`  --bg-color "${s.layout.bg_color}"`);
  if (s.hook.trim()) {
    parts.push(`  --hook "${s.hook.trim().replace(/"/g, '\\"')}"${s.hook_duration ? ` --hook-duration ${s.hook_duration}` : ''}`);
  }
  if (s.watermark.trim()) parts.push(`  --watermark "${s.watermark.trim().replace(/"/g, '\\"')}"`);
  if (!s.progress_bar) parts.push('  --no-progress-bar');
  return parts.join(' \\\n');
}
