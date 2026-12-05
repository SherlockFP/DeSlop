// De-essing, effects and export rendering. Everything runs in the browser.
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

export async function renderMix(buffer, settings = {}) {
  const speed = clamp(option(settings.speed, 1.2), 0.5, 2);
  const pitch = clamp(option(settings.pitch, 0), -12, 12);
  const playback = speed * Math.pow(2, pitch / 12);
  const wet = clamp(option(settings.reverb, 0.3), 0, 1);
  const tail = wet > 0 ? 1.8 : 0;
  const rate = buffer.sampleRate;
  const start = clamp(option(settings.start, 0), 0, buffer.duration);
  const end = clamp(option(settings.end, buffer.duration), 0, buffer.duration);
  if (end <= start) throw new Error('The end must be after the start.');
  const length = Math.ceil(((end - start) / playback + tail) * rate);
  if (length > rate * 60 * 45) throw new Error('Çıktı çok uzun; daha kısa bir parça kullan.');
  const audio = new OfflineAudioContext(Math.max(2, buffer.numberOfChannels), length, rate);
  const src = audio.createBufferSource(); src.buffer = buffer; src.playbackRate.value = playback;
  let node = src;
  for (const [type, freq, gain] of [['lowshelf', 140, settings.low], ['peaking', 1100, settings.mid], ['highshelf', 6000, settings.high]]) {
    const filter = audio.createBiquadFilter(); filter.type = type; filter.frequency.value = Math.min(freq, rate * 0.45); filter.gain.value = clamp(option(gain, 0), -12, 12); node.connect(filter); node = filter;
  }
  const dry = audio.createGain(); dry.gain.value = 1 - wet * 0.35; node.connect(dry); dry.connect(audio.destination);
  if (wet > 0) {
    const convolver = audio.createConvolver(); const impulse = audio.createBuffer(2, Math.ceil(rate * tail), rate);
    let seed = 93751;
    for (let c = 0; c < 2; c++) { const channel = impulse.getChannelData(c); for (let i = 0; i < channel.length; i++) { seed = (1664525 * seed + 1013904223) >>> 0; channel[i] = (seed / 2147483648 - 1) * Math.pow(1 - i / channel.length, 2.5); } }
    convolver.buffer = impulse; const gain = audio.createGain(); gain.gain.value = wet * 0.5; node.connect(convolver); convolver.connect(gain); gain.connect(audio.destination);
  }
  src.start(0, start, end - start); return audio.startRendering();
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
