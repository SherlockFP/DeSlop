// Vocal drift fixer. Suno vocals can slide in timbre (formants) while the pitch stays put.
// 1) learn the reference timbre from the start of the vocal, 2) find how far each second has slid,
// 3) slide the spectral envelope back, leaving the harmonics (the pitch) alone. Runs fully in the browser.
const N = 2048, HOP = 1024, BINS = N / 2 + 1, LIFTER = 36;

function makeFFT(n) {
  const levels = Math.log2(n) | 0, rev = new Uint32Array(n), cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
  return (re, im, inverse = false) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let i = 0; i < n; i += size) for (let j = i, k = 0; j < i + half; j++, k += step) {
        const l = j + half, wr = cos[k], wi = inverse ? sin[k] : -sin[k];
        const tr = re[l] * wr - im[l] * wi, ti = re[l] * wi + im[l] * wr;
        re[l] = re[j] - tr; im[l] = im[j] - ti; re[j] += tr; im[j] += ti;
      }
    }
    if (inverse) for (let i = 0; i < n; i++) { re[i] /= n; im[i] /= n; }
  };
}
const fft = makeFFT(N);
const sqrtHann = new Float64Array(N), hann = new Float64Array(N);
for (let i = 0; i < N; i++) { hann[i] = 0.5 - 0.5 * Math.cos(2 * Math.PI * i / N); sqrtHann[i] = Math.sqrt(hann[i]); }
const tick = () => new Promise(r => setTimeout(r, 0));

// Log spectral envelope (natural log of magnitude) by cepstral smoothing. Fills `env`, returns frame energy.
function envelope(frame, win, env, re, im) {
  let e = 0;
  for (let i = 0; i < N; i++) { const v = frame[i] * win[i]; re[i] = v; im[i] = 0; e += v * v; }
  fft(re, im);
  for (let i = 0; i < N; i++) { re[i] = Math.log(Math.hypot(re[i], im[i]) + 1e-9); im[i] = 0; }
  fft(re, im, true);
  for (let i = LIFTER; i <= N - LIFTER; i++) { re[i] = 0; im[i] = 0; }
  re[0] *= 0.5; // keep the lifter edge smooth
  fft(re, im);
  for (let k = 0; k < BINS; k++) env[k] = re[k];
  return e / N;
}

function sample(arr, x) { // linear interpolation with clamped ends
  if (x <= 0) return arr[0]; if (x >= arr.length - 1) return arr[arr.length - 1];
  const i = x | 0, f = x - i; return arr[i] * (1 - f) + arr[i + 1] * f;
}

export async function analyzeDrift(buffer, onProgress = () => {}) {
  const sr = buffer.sampleRate, ch = buffer.numberOfChannels, len = buffer.length;
  const mono = new Float32Array(len);
  for (let c = 0; c < ch; c++) { const d = buffer.getChannelData(c); for (let i = 0; i < len; i++) mono[i] += d[i] / ch; }
  const frames = Math.max(0, Math.floor((len - N) / (HOP * 2)) + 1), hopA = HOP * 2; // analysis every other frame
  const re = new Float64Array(N), im = new Float64Array(N), env = new Float32Array(BINS), frame = new Float32Array(N);
  const store = [], energies = [];
  for (let f = 0; f < frames; f++) {
    frame.set(mono.subarray(f * hopA, f * hopA + N));
    const e = envelope(frame, hann, env, re, im);
    store.push({ t: (f * hopA + N / 2) / sr, e, env: Float32Array.from(env) }); energies.push(e);
    if ((f & 127) === 0) { onProgress(f / frames * 0.4); await tick(); }
  }
  if (store.length < 40) return { curve: [], reference: null, ok: false, reason: 'The vocal is too short to learn a reference timbre.' };
  const sorted = [...energies].sort((a, b) => a - b), gate = Math.max(sorted[Math.floor(sorted.length * 0.5)] * 0.25, 1e-9);
  const voiced = store.filter(s => s.e > gate);
  if (voiced.length < 30) return { curve: [], reference: null, ok: false, reason: 'I could not find enough voice in this file.' };
  const refCount = Math.max(15, Math.floor(voiced.length * 0.12)), ref = new Float32Array(BINS);
  for (let i = 0; i < refCount; i++) for (let k = 0; k < BINS; k++) ref[k] += voiced[i].env[k] / refCount;
  const lo = Math.round(200 * N / sr), hi = Math.round(4500 * N / sr);
  const segLen = Math.max(8, Math.round(sr / hopA * 1.5)), curve = [];
  for (let s = 0; s < voiced.length; s += segLen) {
    const seg = voiced.slice(s, s + segLen); if (seg.length < 5) continue;
    const mean = new Float32Array(BINS); for (const v of seg) for (let k = 0; k < BINS; k++) mean[k] += v.env[k] / seg.length;
    let base = 0, best = 0, bestCost = Infinity, id = 0;
    const cost = (a) => { let m = 0, c = 0, n = 0; for (let k = lo; k <= hi; k++) { const d = mean[k] - sample(ref, k / a); m += d; n++; } m /= n; for (let k = lo; k <= hi; k++) { const d = mean[k] - sample(ref, k / a) - m; c += d * d; } return c / n; };
    base = cost(1);
    for (let a = 0.7; a <= 1.43; a *= 1.012) { const c = cost(a); if (c < bestCost) { bestCost = c; best = a; } }
    const alpha = bestCost < base * 0.9 ? best : 1; // only trust a clear improvement
    curve.push({ t: seg[Math.floor(seg.length / 2)].t, alpha });
    onProgress(0.4 + 0.1 * (s / voiced.length)); id++;
  }
  // median of 3 to drop single-segment glitches
  const sm = curve.map((p, i) => { const w = [curve[i - 1]?.alpha ?? p.alpha, p.alpha, curve[i + 1]?.alpha ?? p.alpha].sort((a, b) => a - b); return { t: p.t, alpha: w[1] }; });
  return { curve: sm, reference: ref, ok: true };
}

function alphaAt(curve, t) {
  if (!curve.length) return 1; if (t <= curve[0].t) return curve[0].alpha; const last = curve[curve.length - 1]; if (t >= last.t) return last.alpha;
  let i = 1; while (curve[i].t < t) i++;
  const a = curve[i - 1], b = curve[i], f = (t - a.t) / (b.t - a.t);
  return Math.exp(Math.log(a.alpha) * (1 - f) + Math.log(b.alpha) * f);
}

async function applyCurve(buffer, curve, amount, progress) {
  const sr = buffer.sampleRate, len = buffer.length, ch = buffer.numberOfChannels;
  const out = new AudioBuffer({ length: len, numberOfChannels: ch, sampleRate: sr });
  const re = new Float64Array(N), im = new Float64Array(N), env = new Float32Array(BINS), cre = new Float64Array(N), cim = new Float64Array(N), frame = new Float32Array(N);
  const frames = Math.floor((len - N) / HOP) + 1;
  for (let c = 0; c < ch; c++) {
    const src = buffer.getChannelData(c), dst = out.getChannelData(c);
    for (let f = 0; f < frames; f++) {
      const start = f * HOP, t = (start + N / 2) / sr, a = Math.pow(alphaAt(curve, t), amount);
      if (Math.abs(Math.log(a)) < 0.03) { for (let i = 0; i < N; i++) dst[start + i] += src[start + i] * hann[i]; }
      else {
        frame.set(src.subarray(start, start + N));
        envelope(frame, sqrtHann, env, cre, cim);
        for (let i = 0; i < N; i++) { re[i] = frame[i] * sqrtHann[i]; im[i] = 0; }
        fft(re, im);
        for (let k = 0; k < BINS; k++) {
          let g = Math.exp(Math.max(-2, Math.min(2, sample(env, k * a) - env[k])));
          if (k < 3) g = 1;
          re[k] *= g; im[k] *= g; if (k > 0 && k < N / 2) { re[N - k] *= g; im[N - k] *= g; }
        }
        fft(re, im, true);
        for (let i = 0; i < N; i++) dst[start + i] += re[i] * sqrtHann[i];
      }
      if ((f & 63) === 0) { progress((c + f / frames) / ch); await tick(); }
    }
    for (let i = (frames - 1) * HOP + N; i < len; i++) dst[i] = src[i];
  }
  return out;
}

// Up to 3 passes: the first removes most of the slide, the next ones mop up what is left.
export async function fixVocalDrift(buffer, { amount = 1, onProgress = () => {} } = {}) {
  let current = buffer, first = null, passes = 0;
  for (let p = 0; p < 3; p++) {
    const analysis = await analyzeDrift(current, (x) => onProgress((p + x * 0.5) / 3));
    if (!analysis.ok) return first ? { ...first, buffer: current, fixed: passes > 0 } : { buffer, ...analysis, maxDrift: 0, fixed: false };
    if (!first) first = analysis;
    const maxLog = Math.max(...analysis.curve.map(q => Math.abs(Math.log(q.alpha))));
    if (p === 0) { first.maxDrift = (Math.exp(maxLog) - 1) * 100; if (maxLog < 0.04) return { buffer, ...analysis, maxDrift: first.maxDrift, fixed: false, reason: 'No drift to fix. The timbre stays within 4% of the start.' }; }
    else if (maxLog < 0.04) break;
    current = await applyCurve(current, analysis.curve, amount, (x) => onProgress((p + 0.5 + x * 0.5) / 3)); passes++;
  }
  const final = await analyzeDrift(current);
  const residual = final.ok ? (Math.exp(Math.max(...final.curve.map(q => Math.abs(Math.log(q.alpha))))) - 1) * 100 : 0;
  return { buffer: current, curve: first.curve, after: final.curve || [], ok: true, maxDrift: first.maxDrift, residual, fixed: true, passes };
}

export function mixBuffers(a, b, gain = 0.7) {
  const len = Math.max(a.length, b?.length || 0), ch = Math.max(a.numberOfChannels, b?.numberOfChannels || 1), sr = a.sampleRate;
  const out = new AudioBuffer({ length: len, numberOfChannels: ch, sampleRate: sr });
  for (let c = 0; c < ch; c++) { const d = out.getChannelData(c), x = a.getChannelData(Math.min(c, a.numberOfChannels - 1)); for (let i = 0; i < a.length; i++) d[i] += x[i] * gain; if (b) { const y = b.getChannelData(Math.min(c, b.numberOfChannels - 1)); for (let i = 0; i < b.length; i++) d[i] += y[i] * gain; } }
  return out;
}
