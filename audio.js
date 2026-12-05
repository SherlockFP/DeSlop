// Desuno (de-esser), waveform peaks, loudness normalizer and WAV encoders. Everything runs in the browser.
function option(name, fallback) { const n = Number(name); return Number.isFinite(n) ? n : fallback; }
function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

// Anti-slop treatment: gentle EQ plus a de-esser. The 5-9 kHz band is split off, its loud peaks are pulled down, and it is mixed back.
const TREAT = { light: [0.25, -1.0, -0.5, -1.0, -0.6], medium: [0.48, -2.0, -1.0, -2.0, -1.2], strong: [0.72, -3.2, -1.6, -3.1, -2.0] };
export async function processDesuno(buffer, strength = 'strong') {
  const [amount, shelf, presence, peak, top] = TREAT[strength] || TREAT.strong;
  const rate = buffer.sampleRate, nyq = rate * 0.45, ch = Math.max(1, Math.min(2, buffer.numberOfChannels));
  const render = (build, input = buffer) => { const ctx = new OfflineAudioContext(ch, buffer.length, rate); const src = ctx.createBufferSource(); src.buffer = input; build(ctx, src); src.start(0); return ctx.startRendering(); };
  const dry = await render((ctx, src) => { let node = src; for (const [type, freq, gain, q] of [['peaking', 3500, presence, 0.8], ['peaking', 6300, peak, 1], ['peaking', 10000, top, 1.2], ['highshelf', 7500, shelf, 1], ['highshelf', 14000, 0.35, 1]]) { const f = ctx.createBiquadFilter(); f.type = type; f.frequency.value = Math.min(freq, nyq); f.gain.value = gain; f.Q.value = q; node.connect(f); node = f; } node.connect(ctx.destination); });
  // Measure the band after the EQ so the de-esser can never over-subtract.
  const band = await render((ctx, src) => { const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 5000; hp.Q.value = 0.7; const lp = ctx.createBiquadFilter(); lp.type = 'lowpass'; lp.frequency.value = Math.min(9000, nyq); lp.Q.value = 0.7; src.connect(hp); hp.connect(lp); lp.connect(ctx.destination); }, dry);
  const thresh = -24 - amount * 14, ratio = 2 + amount * 4, slope = 1 - 1 / ratio;
  const atk = Math.exp(-1 / (0.002 * rate)), rel = Math.exp(-1 / (0.06 * rate));
  const d = Array.from({ length: ch }, (_, c) => dry.getChannelData(c)), bd = Array.from({ length: ch }, (_, c) => band.getChannelData(c));
  let env = 0;
  for (let i = 0; i < buffer.length; i++) {
    let level = 0; for (let c = 0; c < ch; c++) { const v = Math.abs(bd[c][i]); if (v > level) level = v; }
    env = level > env ? level + atk * (env - level) : level + rel * (env - level);
    const db = env > 1e-5 ? 20 * Math.log10(env) : -100;
    const gain = db > thresh ? Math.pow(10, -(db - thresh) * slope / 20) : 1;
    if (gain < 1) for (let c = 0; c < ch; c++) d[c][i] += bd[c][i] * (gain - 1);
  }
  return dry;
}

export function encodeWav(buffer) {
  const channels = Math.min(2, buffer.numberOfChannels), frames = buffer.length;
  const bytes = new ArrayBuffer(44 + frames * channels * 2), view = new DataView(bytes);
  function ascii(offset, value) { for (let i = 0; i < value.length; i++) view.setUint8(offset + i, value.charCodeAt(i)); }
  ascii(0, 'RIFF'); view.setUint32(4, bytes.byteLength - 8, true); ascii(8, 'WAVE'); ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, channels, true); view.setUint32(24, buffer.sampleRate, true); view.setUint32(28, buffer.sampleRate * channels * 2, true); view.setUint16(32, channels * 2, true); view.setUint16(34, 16, true); ascii(36, 'data'); view.setUint32(40, frames * channels * 2, true);
  const samples = Array.from({length: channels}, (_, c) => buffer.getChannelData(c));
  let offset = 44;
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) { const n = clamp(samples[c][i], -1, 1); view.setInt16(offset, n < 0 ? n * 32768 : n * 32767, true); offset += 2; }
  return new Blob([bytes], {type:'audio/wav'});
}

export function peaks(buffer, n) {
  const ch = buffer.getChannelData(0), size = Math.max(1, Math.floor(ch.length / n)), step = Math.max(1, Math.floor(size / 80)), out = new Float32Array(n);
  let max = 1e-6;
  for (let i = 0; i < n; i++) { let m = 0; for (let j = i * size, e = Math.min(ch.length, j + size); j < e; j += step) { const v = Math.abs(ch[j]); if (v > m) m = v; } out[i] = m; if (m > max) max = m; }
  for (let i = 0; i < n; i++) out[i] = Math.pow(out[i] / max, 0.75);
  return out;
}

/* ===== Loudness: BS.1770-style integrated LUFS, true-peak limiter, 24-bit WAV ===== */
async function kWeighted(buffer) {
  const ch = Math.min(2, buffer.numberOfChannels), ctx = new OfflineAudioContext(ch, buffer.length, buffer.sampleRate);
  const src = ctx.createBufferSource(); src.buffer = buffer;
  const hp = ctx.createBiquadFilter(); hp.type = 'highpass'; hp.frequency.value = 38; hp.Q.value = 0.5;
  const sh = ctx.createBiquadFilter(); sh.type = 'highshelf'; sh.frequency.value = Math.min(1500, buffer.sampleRate * 0.45); sh.gain.value = 4;
  src.connect(hp); hp.connect(sh); sh.connect(ctx.destination); src.start(0);
  return ctx.startRendering();
}
export async function measureLufs(buffer) {
  const w = await kWeighted(buffer), sr = w.sampleRate, ch = w.numberOfChannels, data = Array.from({ length: ch }, (_, c) => w.getChannelData(c));
  const block = Math.round(0.4 * sr), hop = Math.round(0.1 * sr), energies = [];
  for (let s = 0; s + block <= w.length; s += hop) { let e = 0; for (let c = 0; c < ch; c++) { const d = data[c]; let sum = 0; for (let i = s; i < s + block; i++) sum += d[i] * d[i]; e += sum / block; } energies.push(e); }
  if (!energies.length) { let e = 0; for (let c = 0; c < ch; c++) { let sum = 0; for (const v of data[c]) sum += v * v; e += sum / Math.max(1, w.length); } energies.push(e); }
  const lu = (e) => -0.691 + 10 * Math.log10(e);
  const abs = energies.filter(e => e > 0 && lu(e) > -70);
  if (!abs.length) return -Infinity;
  const rel = lu(abs.reduce((p, e) => p + e, 0) / abs.length) - 10, kept = abs.filter(e => lu(e) > rel);
  return lu(kept.reduce((p, e) => p + e, 0) / kept.length);
}
export function truePeakDb(buffer) {
  let peak = 0;
  for (let c = 0; c < buffer.numberOfChannels; c++) {
    const x = buffer.getChannelData(c), n = x.length;
    for (let i = 1; i < n - 2; i++) {
      const a = x[i - 1], b = x[i], d = x[i + 1], e = x[i + 2], av = Math.abs(b); if (av > peak) peak = av;
      for (let t = 0.25; t < 1; t += 0.25) { const t2 = t * t, v = 0.5 * ((2 * b) + (-a + d) * t + (2 * a - 5 * b + 4 * d - e) * t2 + (-a + 3 * b - 3 * d + e) * t2 * t); const av2 = Math.abs(v); if (av2 > peak) peak = av2; }
    }
  }
  return peak > 0 ? 20 * Math.log10(peak) : -Infinity;
}
function limit(chs, sr, ceil) {
  const n = chs[0].length, W = Math.max(2, Math.round(0.0015 * sr)), need = new Float32Array(n);
  for (let i = 0; i < n; i++) { let p = 0; for (const c of chs) { const v = Math.abs(c[i]); if (v > p) p = v; if (i + 1 < n) { const m = (v + Math.abs(c[i + 1])) * 0.54; if (m > p) p = m; } } need[i] = p > ceil ? ceil / p : 1; }
  const mn = new Float32Array(n), dq = new Int32Array(n); let head = 0, tail = 0;
  for (let i = 0, j = 0; i < n; i++) { const hi = Math.min(n - 1, i + W); while (j <= hi) { while (tail > head && need[dq[tail - 1]] >= need[j]) tail--; dq[tail++] = j; j++; } while (dq[head] < i - W) head++; mn[i] = need[dq[head]]; }
  const pre = new Float64Array(n + 1); for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + mn[i];
  for (let i = 0; i < n; i++) { const lo = Math.max(0, i - W), hi = Math.min(n - 1, i + W), g = (pre[hi + 1] - pre[lo]) / (hi - lo + 1); for (const c of chs) c[i] *= g; }
}
export async function normalizeBuffer(buffer, target, ceilingDb = -1.5) {
  const before = await measureLufs(buffer);
  if (!Number.isFinite(before)) throw new Error('This track is too quiet to measure.');
  const gainDb = target - before, gain = Math.pow(10, gainDb / 20);
  const out = new AudioBuffer({ length: buffer.length, numberOfChannels: buffer.numberOfChannels, sampleRate: buffer.sampleRate });
  const chs = [];
  for (let c = 0; c < buffer.numberOfChannels; c++) { const src = buffer.getChannelData(c), dst = out.getChannelData(c); for (let i = 0; i < src.length; i++) dst[i] = src[i] * gain; chs.push(dst); }
  limit(chs, buffer.sampleRate, Math.pow(10, ceilingDb / 20));
  return { buffer: out, gainDb, before, beforePeak: truePeakDb(buffer), after: await measureLufs(out), afterPeak: truePeakDb(out) };
}
export async function encodeWav24(buffer, rate) {
  let b = buffer;
  if (rate && rate !== buffer.sampleRate) { const ctx = new OfflineAudioContext(Math.min(2, buffer.numberOfChannels), Math.ceil(buffer.duration * rate), rate); const s = ctx.createBufferSource(); s.buffer = buffer; s.connect(ctx.destination); s.start(0); b = await ctx.startRendering(); }
  const channels = Math.min(2, b.numberOfChannels), frames = b.length, bytes = new ArrayBuffer(44 + frames * channels * 3), v = new DataView(bytes);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, bytes.byteLength - 8, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, channels, true); v.setUint32(24, b.sampleRate, true); v.setUint32(28, b.sampleRate * channels * 3, true); v.setUint16(32, channels * 3, true); v.setUint16(34, 24, true); str(36, 'data'); v.setUint32(40, frames * channels * 3, true);
  const d = Array.from({ length: channels }, (_, c) => b.getChannelData(c)); let o = 44;
  for (let i = 0; i < frames; i++) for (let c = 0; c < channels; c++) { let s = Math.max(-1, Math.min(1, d[c][i])); s = Math.round(s < 0 ? s * 8388608 : s * 8388607); v.setUint8(o, s & 255); v.setUint8(o + 1, (s >> 8) & 255); v.setUint8(o + 2, (s >> 16) & 255); o += 3; }
  return new Blob([bytes], { type: 'audio/wav' });
}
