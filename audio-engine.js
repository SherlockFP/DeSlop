// Effect and export rendering after server-side processing.
function option(name, fallback) { const n = Number(name); return Number.isFinite(n) ? n : fallback; }
function clamp(n, min, max) { return Math.min(max, Math.max(min, n)); }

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
