// De-essing, effects and export rendering. Everything runs in the browser.
import { processOffline } from './vendor/soundtouch-offline.js';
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
  const wet = clamp(option(settings.reverb, 0.3), 0, 1);
  const rooms = {Default:[1.5,.01], 'Drum Room':[1,0], Bathroom:[1.2,.002], Stairwell:[1.8,.008], 'Parking Garage':[2.2,.046], 'Concert Hall':[2.5,.05], Cathedral:[3.2,.07], 'School Assembly':[3,.005]};
  const [decay, preDelay] = rooms[settings.room] || [1.8,.015];
  const tail = wet > 0 ? decay + preDelay : 0;
  const rate = buffer.sampleRate;
  const start = clamp(option(settings.start, 0), 0, buffer.duration);
  const end = clamp(option(settings.end, buffer.duration), 0, buffer.duration);
  if (end <= start) throw new Error('The end must be after the start.');
  const inputLength = Math.max(1, Math.floor((end - start) * rate));
  const cropContext = new OfflineAudioContext(Math.min(2, buffer.numberOfChannels), inputLength, rate);
  const cropped = cropContext.createBuffer(Math.min(2, buffer.numberOfChannels), inputLength, rate);
  for (let c = 0; c < cropped.numberOfChannels; c++) cropped.copyToChannel(buffer.getChannelData(c).subarray(Math.floor(start * rate), Math.floor(start * rate) + inputLength), c);
  let processed = cropped;
  // SoundTouch shifts pitch independently; normal varispeed also raises pitch with speed.
  if (settings.preservePitch || pitch !== 0) {
    processed = await processOffline({input: cropped, processorUrl: new URL('./vendor/soundtouch-processor.js', import.meta.url), playbackRate: speed, pitchSemitones: pitch + (settings.preservePitch ? 0 : 12 * Math.log2(speed))});
  }
  const playback = processed === cropped ? speed : 1;
  const length = Math.ceil((processed.duration / playback + tail) * rate);
  if (length > rate * 60 * 45) throw new Error('The track is too long to render.');
  const audio = new OfflineAudioContext(2, length, rate);
  const src = audio.createBufferSource(); src.buffer = processed; src.playbackRate.value = playback;
  let node = src;
  for (const [type, freq, gain] of [['lowshelf', 140, settings.low], ['peaking', 1100, settings.mid], ['highshelf', 6000, settings.high]]) {
    const filter = audio.createBiquadFilter(); filter.type = type; filter.frequency.value = Math.min(freq, rate * 0.45); filter.gain.value = clamp(option(gain, 0), -12, 12); node.connect(filter); node = filter;
  }
  const dry = audio.createGain(); dry.gain.value = 1 - wet * 0.35; node.connect(dry); dry.connect(audio.destination);
  if (wet > 0) {
    const convolver = audio.createConvolver(); const impulse = audio.createBuffer(2, Math.ceil(rate * decay), rate);
    let seed = 93751;
    for (let c = 0; c < 2; c++) { const channel = impulse.getChannelData(c); for (let i = 0; i < channel.length; i++) { seed = (1664525 * seed + 1013904223) >>> 0; channel[i] = (seed / 2147483648 - 1) * Math.pow(1 - i / channel.length, 2.5); } }
    convolver.buffer = impulse; const gain = audio.createGain(); gain.gain.value = wet * 0.5; const delay = audio.createDelay(.1); delay.delayTime.value = preDelay; node.connect(delay); delay.connect(convolver); convolver.connect(gain); gain.connect(audio.destination);
  }
  src.start();
  const result = await audio.startRendering();
  applyTextureAndSpace(result, settings);
  return result;
}

function applyTextureAndSpace(buffer, settings) {
  const amount = key => clamp(option(settings[key], 0), 0, 1);
  const rotation = clamp(option(settings.rotation, 0), 0, 1), depth = amount('depth');
  const width = clamp(option(settings.width, 1), 0, 2), haas = clamp(option(settings.haas, 0), 0, 30) * buffer.sampleRate / 1000;
  const chorus = amount('chorus'), wobble = amount('wobble'), crackle = amount('crackle'), hiss = amount('hiss'), crush = amount('bitcrush');
  if (!rotation && width === 1 && !haas && !chorus && !wobble && !crackle && !hiss && !crush) return;
  const rate = buffer.sampleRate, left = buffer.getChannelData(0), right = buffer.getChannelData(1);
  const originalL = left.slice(), originalR = right.slice();
  let seed = 68429, lastL = 0, lastR = 0;
  const noise = () => {seed = (1664525 * seed + 1013904223) >>> 0; return seed / 2147483648 - 1;};
  const sample = (a, pos) => {if (pos < 0 || pos >= a.length - 1) return 0; const i = Math.floor(pos), f = pos - i; return a[i] + (a[i+1]-a[i])*f;};
  const step = Math.max(1, Math.round(1 + crush * 32)), levels = Math.pow(2, 16 - crush * 12);
  for (let i = 0; i < left.length; i++) {
    const t = i / rate, drift = wobble ? (1 + Math.sin(t * 2 * Math.PI * .72)) * wobble * rate * .002 : 0;
    let l = sample(originalL, i - drift), r = sample(originalR, i - drift - haas);
    if (chorus) {const mod=(.018 + .005 * Math.sin(t * 2 * Math.PI * .35)) * rate; l = l*(1-chorus*.4)+sample(originalL,i-mod)*chorus*.4; r = r*(1-chorus*.4)+sample(originalR,i-mod-rate*.003)*chorus*.4;}
    let mid = (l+r)*.5, side = (l-r)*.5*width; l=mid+side; r=mid-side;
    if (rotation) {const pan=Math.sin(t * 2 * Math.PI * rotation) * depth; l*=1-Math.max(0,pan); r*=1-Math.max(0,-pan);}
    if (crush) {if (i % step === 0) {lastL=Math.round(l*levels)/levels;lastR=Math.round(r*levels)/levels;} l=lastL;r=lastR;}
    if (hiss) {l+=noise()*hiss*.015;r+=noise()*hiss*.015;}
    if (crackle && noise() > 1-crackle*.0015) {const click=noise()*crackle*.16;l+=click;r+=click;}
    left[i]=l;right[i]=r;
  }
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
