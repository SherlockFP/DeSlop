// Remix engine: one effect chain used by both the live player and the WAV export, so what you hear is what you download.
import { processOffline } from './vendor/soundtouch-offline.js';

const clamp = (n, a, b) => Math.min(b, Math.max(a, Number.isFinite(+n) ? +n : a));
export const ROOMS = { default: [1.5, 0.01], drum: [1, 0], bathroom: [1.2, 0.002], stairwell: [1.8, 0.008], garage: [2.2, 0.046], hall: [2.5, 0.05], cathedral: [3.2, 0.07], assembly: [3, 0.005] };
export const EQ_PRESETS = { flat: [0, 0, 0], bass: [6, 0, 0], bright: [0, 0, 9], warm: [3, 1, -3], vocal: [-3, 3, 2] };
export const DEFAULTS = { speed: 1, pitch: 0, preserve: false, reverb: 0, room: 'default', low: 0, mid: 0, high: 0, rotation: 0, rotDepth: 0.75, width: 1, haas: 0, chorus: 0, wobble: 0, crackle: 0, hiss: 0, crush: 0, volume: 1 };

const impulseCache = new Map();
function impulse(ctx, room) {
  const rate = ctx.sampleRate, key = `${rate}:${room}`;
  if (impulseCache.has(key)) return impulseCache.get(key);
  const [decay] = ROOMS[room] || ROOMS.default, buf = ctx.createBuffer(2, Math.ceil(rate * decay), rate);
  let seed = 93751;
  for (let c = 0; c < 2; c++) { const d = buf.getChannelData(c); for (let i = 0; i < d.length; i++) { seed = (1664525 * seed + 1013904223) >>> 0; d[i] = (seed / 2147483648 - 1) * Math.pow(1 - i / d.length, 2.5); } }
  impulseCache.set(key, buf); return buf;
}
let noiseCache = null;
function noises(ctx) {
  const rate = ctx.sampleRate, key = rate;
  if (noiseCache?.key === key) return noiseCache;
  const hiss = ctx.createBuffer(2, rate * 2, rate), pops = ctx.createBuffer(2, rate * 4, rate);
  let seed = 12345; const rnd = () => { seed = (1664525 * seed + 1013904223) >>> 0; return seed / 2147483648 - 1; };
  for (let c = 0; c < 2; c++) {
    const h = hiss.getChannelData(c); let lp = 0; for (let i = 0; i < h.length; i++) { lp += (rnd() - lp) * 0.6; h[i] = lp * 0.5; }
    const p = pops.getChannelData(c); for (let i = 0; i < p.length; i++) { if (Math.abs(rnd()) > 0.9996) { const len = 40 + (Math.abs(rnd()) * 160 | 0), amp = 0.4 + Math.abs(rnd()) * 0.6, sign = rnd() > 0 ? 1 : -1; for (let j = 0; j < len && i + j < p.length; j++) p[i + j] += sign * amp * Math.pow(1 - j / len, 3) * (j % 2 ? 0.6 : 1); } }
  }
  return (noiseCache = { key, hiss, pops });
}
function crushCurve(amount) {
  const n = 2048, curve = new Float32Array(n), bits = 16 - amount * 12, levels = Math.pow(2, Math.max(2, bits)); // 16 bit .. 4 bit
  for (let i = 0; i < n; i++) { const x = i / (n - 1) * 2 - 1; curve[i] = amount < 0.01 ? x : Math.round(x * levels) / levels; }
  return curve;
}

// Builds the whole chain from `src` (an AudioBufferSourceNode) to `dest`. Returns { update(p) } for live changes.
export function buildChain(ctx, src, p, dest) {
  const T = () => ctx.currentTime;
  const set = (param, v, k = 0.02) => param.setTargetAtTime(v, T(), k);
  // force stereo so mono songs still pan and widen
  const st = ctx.createGain(); st.channelCount = 2; st.channelCountMode = 'explicit'; st.channelInterpretation = 'speakers'; src.connect(st);
  // wobble: slow pitch drift on the source
  const wob = ctx.createOscillator(); wob.frequency.value = 0.7; const wobG = ctx.createGain(); wob.connect(wobG); wobG.connect(src.detune); wob.start();
  // 3-band EQ
  let node = st; const eq = [];
  for (const [type, f] of [['lowshelf', 140], ['peaking', 1100], ['highshelf', 6000]]) { const b = ctx.createBiquadFilter(); b.type = type; b.frequency.value = Math.min(f, ctx.sampleRate * 0.45); node.connect(b); node = b; eq.push(b); }
  // bitcrush (amplitude quantizing)
  const crush = ctx.createWaveShaper(); node.connect(crush); node = crush; let lastCrush = -1;
  // chorus: modulated delay mixed in
  const chorusDry = ctx.createGain(), chorusSum = ctx.createGain(); node.connect(chorusDry); chorusDry.connect(chorusSum);
  const dl = ctx.createDelay(0.05); dl.delayTime.value = 0.02; const lfo = ctx.createOscillator(); lfo.frequency.value = 0.9; const lfoG = ctx.createGain(); lfo.connect(lfoG); lfoG.connect(dl.delayTime); lfo.start();
  const chorusWet = ctx.createGain(); node.connect(dl); dl.connect(chorusWet); chorusWet.connect(chorusSum); node = chorusSum;
  // stereo width (mid/side) + haas delay
  const split = ctx.createChannelSplitter(2), merge = ctx.createChannelMerger(2); node.connect(split);
  const gLL = ctx.createGain(), gRL = ctx.createGain(), gLR = ctx.createGain(), gRR = ctx.createGain();
  split.connect(gLL, 0); split.connect(gRL, 1); split.connect(gLR, 0); split.connect(gRR, 1);
  const outL = ctx.createGain(), outR = ctx.createGain(); gLL.connect(outL); gRL.connect(outL); gLR.connect(outR); gRR.connect(outR);
  const haas = ctx.createDelay(0.05); outL.connect(merge, 0, 0); outR.connect(haas); haas.connect(merge, 0, 1); node = merge;
  // 8D auto-pan
  const pan = ctx.createStereoPanner(), panLfo = ctx.createOscillator(), panG = ctx.createGain(); panLfo.connect(panG); panG.connect(pan.pan); panLfo.start(); node.connect(pan); node = pan;
  // reverb send
  const dry = ctx.createGain(), pre = ctx.createDelay(0.1), conv = ctx.createConvolver(), wet = ctx.createGain(), master = ctx.createGain();
  node.connect(dry); dry.connect(master); node.connect(pre); pre.connect(conv); conv.connect(wet); wet.connect(master);
  // texture beds
  const nz = noises(ctx), hissSrc = ctx.createBufferSource(), popSrc = ctx.createBufferSource(), hissG = ctx.createGain(), popG = ctx.createGain();
  hissSrc.buffer = nz.hiss; hissSrc.loop = true; popSrc.buffer = nz.pops; popSrc.loop = true; hissSrc.connect(hissG); popSrc.connect(popG); hissG.connect(master); popG.connect(master); hissSrc.start(); popSrc.start();
  master.connect(dest);
  let room = null;
  function update(q, now = false) {
    const k = now ? 0.001 : 0.03, x = { ...DEFAULTS, ...q };
    set(wobG.gain, clamp(x.wobble, 0, 1) * 60, k);
    [x.low, x.mid, x.high].forEach((g, i) => set(eq[i].gain, clamp(g, -12, 12), k));
    const c = Math.round(clamp(x.crush, 0, 1) * 20) / 20; if (c !== lastCrush) { crush.curve = crushCurve(c); lastCrush = c; }
    set(chorusWet.gain, clamp(x.chorus, 0, 1) * 0.6, k); set(lfoG.gain, 0.002 + clamp(x.chorus, 0, 1) * 0.004, k);
    const w = clamp(x.width, 0, 2); set(gLL.gain, 0.5 + 0.5 * w, k); set(gRR.gain, 0.5 + 0.5 * w, k); set(gRL.gain, 0.5 - 0.5 * w, k); set(gLR.gain, 0.5 - 0.5 * w, k);
    set(haas.delayTime, clamp(x.haas, 0, 30) / 1000, k);
    const r = clamp(x.rotation, 0, 1); panLfo.frequency.value = 0.1 + r * 0.9; set(panG.gain, r > 0.001 ? clamp(x.rotDepth, 0, 1) : 0, k);
    const wetAmt = clamp(x.reverb, 0, 1); if (room !== x.room) { room = x.room; conv.buffer = impulse(ctx, room); pre.delayTime.value = (ROOMS[room] || ROOMS.default)[1]; }
    set(dry.gain, 1 - wetAmt * 0.35, k); set(wet.gain, wetAmt * 0.5, k);
    set(hissG.gain, clamp(x.hiss, 0, 1) * 0.06, k); set(popG.gain, clamp(x.crackle, 0, 1) * 0.5, k);
    set(master.gain, clamp(x.volume, 0, 1), k);
  }
  update(p, true);
  return { update, stop() { for (const n of [wob, lfo, panLfo, hissSrc, popSrc]) { try { n.stop(); } catch {} } } };
}

export const varispeed = (p) => clamp(p.speed, 0.5, 2) * (p.preserve ? 1 : Math.pow(2, clamp(p.pitch, -12, 12) / 12));

// Time-stretch without changing the key (or with a set number of semitones). Returns a new AudioBuffer.
export function stretch(buffer, speed, semitones = 0) {
  return processOffline({ input: buffer, processorUrl: new URL('./vendor/soundtouch-processor.js', import.meta.url), playbackRate: speed, pitchSemitones: semitones });
}

export async function renderMix(buffer, q = {}) {
  const p = { ...DEFAULTS, ...q }, speed = clamp(p.speed, 0.5, 2), pitch = clamp(p.pitch, -12, 12), rate = buffer.sampleRate;
  const start = clamp(q.start ?? 0, 0, buffer.duration), end = clamp(q.end ?? buffer.duration, 0, buffer.duration);
  if (end <= start) throw new Error('The end must be after the start.');
  const ch = Math.min(2, buffer.numberOfChannels), n = Math.max(1, Math.floor((end - start) * rate)), off = Math.floor(start * rate);
  const crop = new AudioBuffer({ length: n, numberOfChannels: ch, sampleRate: rate });
  for (let c = 0; c < ch; c++) crop.copyToChannel(buffer.getChannelData(c).subarray(off, off + n), c);
  let input = crop, playback = speed * Math.pow(2, pitch / 12);
  if (p.preserve) { input = await stretch(crop, speed, pitch); playback = 1; }
  const wet = clamp(p.reverb, 0, 1), [decay, pre] = ROOMS[p.room] || ROOMS.default, tail = wet > 0 ? decay + pre : 0.05;
  const length = Math.ceil((input.duration / playback + tail) * rate);
  if (length > rate * 60 * 45) throw new Error('The track is too long to render.');
  const ctx = new OfflineAudioContext(2, length, rate), src = ctx.createBufferSource();
  src.buffer = input; src.playbackRate.value = playback;
  buildChain(ctx, src, p, ctx.destination); src.start(0);
  return ctx.startRendering();
}

// Live preview player
export class LivePlayer {
  constructor() { this.ctx = new (window.AudioContext || window.webkitAudioContext)(); this.an = this.ctx.createAnalyser(); this.an.fftSize = 512; this.an.connect(this.ctx.destination); this.buf8 = new Uint8Array(512); this.buffer = null; this.stretched = null; this.pos = 0; this.start = 0; this.end = 0; this.playing = false; this.p = { ...DEFAULTS }; this.last = 0; this.src = null; this.chain = null; this.onend = () => {}; }
  get timeRate() { return this.stretched ? this.stretched.speed : varispeed(this.p); }
  get rate() { return this.timeRate; }
  setBuffer(buffer) { this.buffer = buffer; this.stretched = null; if (!this.end || this.end > buffer.duration) this.end = buffer.duration; this.#restart(); }
  setRange(start, end) { this.start = start; this.end = Math.max(start + 0.1, end); if (this.pos < start || this.pos > this.end) this.pos = start; this.#restart(); }
  // preserve-pitch mode: caller renders the stretched buffer (slow) and hands it in
  useStretched(buffer, speed) { this.stretched = buffer ? { buffer, speed } : null; this.#restart(); }
  #restart() { if (this.playing) { this.tick(); this.#stop(); this.#play(); } }
  #play() {
    const c = this.ctx, src = c.createBufferSource(), s = this.stretched;
    src.buffer = s ? s.buffer : this.buffer; src.playbackRate.value = s ? 1 : varispeed(this.p);
    this.chain = buildChain(c, src, this.p, this.an); this.src = src;
    src.onended = () => { if (this.src === src && this.playing) { this.pos = this.start; this.playing = false; this.src = null; this.onend(); } };
    if (this.pos >= this.end - 0.05 || this.pos < this.start) this.pos = this.start;
    const k = s ? s.speed : 1; src.start(0, this.pos / k, (this.end - this.pos) / k); this.last = c.currentTime;
  }
  #stop() { const s = this.src; this.src = null; if (s) { s.onended = null; try { s.stop(); } catch {} s.disconnect(); } this.chain?.stop(); this.chain = null; }
  set(params) {
    const prev = this.p; this.p = { ...this.p, ...params };
    if (this.src) { this.tick(); if (!this.stretched) this.src.playbackRate.setTargetAtTime(varispeed(this.p), this.ctx.currentTime, 0.03); this.chain.update(this.p); }
    return prev;
  }
  level() { if (!this.playing) return 0; this.an.getByteTimeDomainData(this.buf8); let s = 0; for (let i = 0; i < this.buf8.length; i++) { const v = (this.buf8[i] - 128) / 128; s += v * v; } return Math.min(1, Math.sqrt(s / this.buf8.length) * 3.2); }
  tick() { if (!this.playing) return this.pos; const now = this.ctx.currentTime; this.pos = Math.min(this.end, this.pos + (now - this.last) * this.timeRate); this.last = now; return this.pos; }
  async play() { if (!this.buffer) return; await this.ctx.resume(); this.playing = true; this.#play(); }
  pause() { this.tick(); this.playing = false; this.#stop(); }
  seek(t) { this.pos = clamp(t, this.start, this.end); this.#restart(); }
}
