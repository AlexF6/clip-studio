export async function extractBrowserWaveform(
  videoUrl: string,
  rate = 25,
): Promise<{ rate: number; peaks: Uint8Array }> {
  const res = await fetch(videoUrl);
  if (!res.ok) throw new Error('Video unavailable');
  const buf = await res.arrayBuffer();
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const ctx = new AC();
  try {
    const audio = await ctx.decodeAudioData(buf);
    const ch = audio.getChannelData(0);
    const win = Math.max(1, Math.floor(audio.sampleRate / rate));
    const n = Math.floor(ch.length / win);
    if (n <= 0) return { rate, peaks: new Uint8Array(0) };

    const raw = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      let peak = 0;
      const base = i * win;
      for (let j = 0; j < win; j++) {
        const v = Math.abs(ch[base + j]);
        if (v > peak) peak = v;
      }
      raw[i] = peak;
    }
    const sorted = Float32Array.from(raw).sort();
    const ref = Math.max(0.02, sorted[Math.floor(sorted.length * 0.99)] || 1);
    const peaks = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      peaks[i] = Math.min(255, Math.round((raw[i] / ref) * 255));
    }
    return { rate, peaks };
  } finally {
    await ctx.close().catch(() => undefined);
  }
}

export function syntheticWaveform(duration: number, rate = 25): { rate: number; peaks: Uint8Array } {
  const n = Math.max(25, Math.round(duration * rate));
  const peaks = new Uint8Array(n);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    const phrase = Math.sin(t * 2.1) * 0.5 + 0.5;
    const syllable = Math.abs(Math.sin(t * 11.4 + Math.cos(t * 3.7)));
    const pause = Math.abs((t % 4.1) - 3.95) < 0.22 ? 0.12 : 1;
    peaks[i] = Math.min(255, Math.round((0.18 + phrase * 0.45 + syllable * 0.37) * pause * 225));
  }
  return { rate, peaks };
}
