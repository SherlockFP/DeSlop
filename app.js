import { processDesuno, renderMix, normalizeBuffer, encodeWav24, peaks, Player } from './audio.js?v=10';
import { fixVocalDrift, mixBuffers } from './drift.js?v=10';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];
const body = document.body;
const player = new Player();
const S = { file: null, original: null, treated: null, leveled: null, ab: 'original', stage: 'load', preset: 'nightcore', busy: false, peaks: null };
const STAGES = ['load', 'treat', 'norm', 'remix', 'export'];

const PRESETS = {
  nightcore: { speed: 1.2, pitch: 0, reverb: 30, bass: 0, mid: 0, treble: 3 },
  slowed: { speed: 0.85, pitch: 0, reverb: 45, bass: 2, mid: 0, treble: -1 },
  sped: { speed: 1.3, pitch: 0, reverb: 15, bass: 0, mid: 0, treble: 1 },
  lofi: { speed: 0.92, pitch: 0, reverb: 22, bass: 3, mid: -1, treble: -5 },
  vaporwave: { speed: 0.78, pitch: 0, reverb: 38, bass: 1, mid: 0, treble: -3 },
  slowdown: { speed: 0.8, pitch: 0, reverb: 0, bass: 0, mid: 0, treble: 0 }
};
const INFO = { nightcore: ['#ff84c3', 'Higher, faster, brighter. Pitch climbs with speed, like a record spun too quick.'], slowed: ['#85d0fb', 'Slower, deeper, wrapped in a big reverb tail. Late-night drive energy.'], sped: ['#ffd490', 'A quick lift without going full chipmunk. Great for hooks.'], lofi: ['#83eace', 'Slightly slow, warm bass, soft highs. Dusty cassette feel.'], vaporwave: ['#d3a9ff', 'Way down, hazy and wide. Mall-at-midnight.'], slowdown: ['#ff9a87', 'Just slower. No reverb, no colour.'], custom: ['#c8d3f0', 'Your own mix. Move any fader and it lands here.'] };
const NAMES = { slowed: 'Slowed + reverb', slowdown: 'Slow down', lofi: 'Lo-fi' };
const CONTROLS = [['speed', 'speedOut', v => `${Number(v).toFixed(2)}×`], ['pitch', 'pitchOut', v => `${v > 0 ? '+' : ''}${v} st`], ['reverb', 'reverbOut', v => `${v}%`], ['bass', 'bassOut', v => `${v > 0 ? '+' : ''}${v} dB`], ['mid', 'midOut', v => `${v > 0 ? '+' : ''}${v} dB`], ['treble', 'trebleOut', v => `${v > 0 ? '+' : ''}${v} dB`]];

/* ---------- helpers ---------- */
let toastTimer;
function toast(msg, ms = 4200) { const t = $('#toast'); t.textContent = msg; clearTimeout(toastTimer); if (msg) toastTimer = setTimeout(() => { t.textContent = ''; }, ms); }
const fmt = (s) => { if (!Number.isFinite(s) || s < 0) s = 0; return `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`; };
const fill = (el) => { const min = Number(el.min || 0), max = Number(el.max || 100); el.style.setProperty('--p', `${((Number(el.value) - min) / (max - min)) * 100}%`); };
const base = () => S.fixed || S.original;
const processed = () => S.leveled || S.treated || S.fixed;
const active = () => (S.ab === 'treated' && processed()) || S.original;
const setBusy = (b) => { S.busy = b; body.dataset.busy = String(b); $('#desunoBtn').disabled = b || !S.original; $('#skipDesuno').disabled = b || !S.original; $('#normBtn') && ($('#normBtn').disabled = b); $('#skipNorm').disabled = b || !S.original; $('#toEdit').disabled = b || !S.original; $('#dlNorm').disabled = b || !S.leveled; $$('[data-lufs]').forEach(x => { x.disabled = b || !S.original; }); $('#exportBtn').disabled = b || !S.original || !isUnlocked('remix'); };
const isUnlocked = (st) => STAGES.indexOf(st) <= STAGES.indexOf(S.stage);

const GUIDE = {
  load: ['STEP 1 OF 5', 'Add your song', 'Drop an MP3 or WAV anywhere on this page. Have Suno stems? Use “Fix a drifting voice” below.'],
  treat: ['STEP 2 OF 5', 'Cleaning the AI sound…', 'This happens by itself and takes a few seconds. Press play to listen meanwhile.'],
  norm: ['STEP 3 OF 5', 'Choose how loud', 'Tap where you will post it (Spotify, YouTube, Apple…). Then press “Next: pick a style”.'],
  remix: ['STEPS 4–5', 'Pick a style, then download', 'Tap a style like Nightcore or Slowed + reverb. Press play to hear it. When you like it, press “Download WAV”.']
};
function setGuide(stage) { const gd = $('#guide'); gd.classList.remove('pop'); void gd.offsetWidth; gd.classList.add('pop'); const g = GUIDE[stage] || GUIDE.load; $('#guideStep').textContent = g[0]; $('#guideTitle').textContent = g[1]; $('#guideText').textContent = g[2]; $('#guide').classList.toggle('is-busy', stage === 'treat'); }
function setStage(stage, scroll = true) {
  S.stage = stage; body.dataset.stage = stage; setGuide(stage === 'export' ? 'remix' : stage);
  const idx = STAGES.indexOf(stage);
  STAGES.forEach((st, i) => {
    const sec = $(`#stage-${st}`); if (!sec) return;
    // export opens together with remix: the mixer and the export button are one working area
    const open = i <= idx || (st === 'export' && idx >= 3);
    sec.classList.toggle('is-done', i < idx && !(st === 'export'));
    sec.classList.toggle('is-active', i === idx || (st === 'export' && idx === 3));
    sec.classList.toggle('is-locked', !open);
  });
  $$('[data-stage-link]').forEach(a => a.classList.toggle('is-current', a.dataset.stageLink === stage));
  setBusy(S.busy);
  if (scroll) $(`#stage-${stage}`)?.scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
}

/* ---------- waveform ---------- */
const cv = $('#wave'), g = cv.getContext('2d');
let cw = 0, chh = 0, dpr = 1, dirty = true, raf = 0;
const accent = () => getComputedStyle(document.documentElement).getPropertyValue('--pink').trim() || '#ff9db2';
function size() { dpr = Math.min(1.5, devicePixelRatio || 1); cw = cv.clientWidth; chh = cv.clientHeight; if (!cw || !chh) return; cv.width = Math.round(cw * dpr); cv.height = Math.round(chh * dpr); g.setTransform(dpr, 0, 0, dpr, 0, 0); dirty = true; }
new ResizeObserver(size).observe(cv);
function draw() {
  if (!cw) return; g.clearRect(0, 0, cw, chh);
  const mid = chh / 2, dur = S.original?.duration || 1;
  const col = accent();
  if (!S.peaks) { g.fillStyle = 'rgba(183,201,223,.25)'; for (let i = 0; i < 90; i++) { const h = 3 + 6 * Math.abs(Math.sin(i * .4)); g.fillRect(i * (cw / 90) + 1, mid - h / 2, Math.max(1, cw / 90 - 3), h); } return; }
  const n = S.peaks.length, step = cw / n, bw = Math.max(1, step * .6);
  const a = player.start / dur * cw, b = player.end / dur * cw, px = player.pos / dur * cw;
  const played = new Path2D(), rest = new Path2D(), cut = new Path2D();
  for (let i = 0; i < n; i++) { const x = i * step, h = Math.max(2, S.peaks[i] * chh * .86); (x < a || x > b ? cut : x < px ? played : rest).rect(x, mid - h / 2, bw, h); }
  g.fillStyle = 'rgba(183,201,223,.55)'; g.fill(rest); g.fillStyle = col; g.fill(played); g.fillStyle = 'rgba(183,201,223,.14)'; g.fill(cut);
  g.fillStyle = '#fff'; g.fillRect(px - 1, 0, 2, chh);
}
let lvl = 0, frame = 0;
function loop() {
  raf = 0;
  if (player.playing) { player.tick(); dirty = true; if ((frame++ & 1) === 0) { lvl += (player.level() - lvl) * 0.6; body.style.setProperty('--level', lvl.toFixed(3)); } }
  else if (lvl) { lvl = 0; body.style.setProperty('--level', 0); }
  body.style.setProperty('--pos', S.original ? (player.pos / S.original.duration).toFixed(4) : 0);
  if (dirty) { draw(); dirty = false; updateTime(); }
  if (player.playing || lvl) raf = requestAnimationFrame(loop);
}
const kick = () => { dirty = true; if (!raf) raf = requestAnimationFrame(loop); };
function updateTime() { const r = player.rate; $('#timeNow').textContent = fmt((player.pos - player.start) / r); $('#timeTotal').textContent = fmt((player.end - player.start) / r); }
cv.addEventListener('click', (e) => { if (!S.original) return; const r = cv.getBoundingClientRect(); player.seek((e.clientX - r.left) / r.width * S.original.duration); kick(); });

/* ---------- playback ---------- */
async function togglePlay() {
  if (!S.original) return;
  if (player.playing) player.pause(); else await player.play();
  syncPlaying(); kick();
}
function syncPlaying() { body.dataset.playing = String(player.playing); $('#playBtn').setAttribute('aria-label', player.playing ? 'Pause' : 'Play'); }
player.onend = () => { syncPlaying(); kick(); };
$('#playBtn').addEventListener('click', togglePlay);
addEventListener('keydown', (e) => { if (e.code === 'Space' && !/INPUT|SELECT|TEXTAREA|BUTTON/.test(e.target.tagName) && S.original) { e.preventDefault(); togglePlay(); } });

function setAB(which) {
  if (which === 'treated' && !processed()) return;
  S.ab = which; $('#abOriginal').classList.toggle('is-active', which === 'original'); $('#abTreated').classList.toggle('is-active', which === 'treated');
  if (S.original) { player.setBuffer(active()); S.peaks = peaks(active(), 360); kick(); }
}
$('#abOriginal').addEventListener('click', () => setAB('original'));
$('#abTreated').addEventListener('click', () => setAB('treated'));

/* ---------- load ---------- */
const input = $('#fileInput');
async function ingest(buf, file, fixed) {
  player.pause(); syncPlaying();
  Object.assign(S, { file, original: buf, fixed, treated: null, leveled: null, ab: 'original' });
  $('#abTreated').disabled = !fixed; $('#abOriginal').classList.add('is-active'); $('#abTreated').classList.remove('is-active');
  player.pos = 0; player.start = 0; player.end = buf.duration; player.setBuffer(buf); player.set({ speed: 1, pitch: 0, reverb: 0, low: 0, mid: 0, high: 0 });
  S.peaks = peaks(buf, 360);
  $('#fileName').textContent = file.name; $('#fileMeta').textContent = `${fmt(buf.duration)} · ${buf.numberOfChannels === 1 ? 'mono' : 'stereo'} · ${Math.round(buf.sampleRate / 1000)} kHz`;
  $('#trimStart').value = 0; $('#trimEnd').value = buf.duration.toFixed(1); $('#trimEnd').max = buf.duration; $('#trimStart').max = buf.duration;
  body.dataset.hasFile = 'true'; body.dataset.treated = 'false';
  $('#desunoStatus').textContent = '';
  toast('Got it. Cleaning and leveling it automatically.');
  setBusy(false); setStage('treat'); kick(); runDesuno();
}

async function loadFile(file) {
  if (!file || S.busy) return;
  if (file.size > 120 * 1024 * 1024) return toast('That file is huge. Try something under 120 MB.');
  if (!file.type.startsWith('audio/') && !/\.(wav|mp3|m4a|ogg|flac|aac)$/i.test(file.name)) return toast('That doesn’t look like audio. Try WAV, MP3, M4A, OGG or FLAC.');
  setBusy(true); toast('Opening your song…'); $('#fileName').textContent = file.name; $('#fileMeta').textContent = 'reading…';
  try {
    await player.ctx.resume();
    const buf = await player.ctx.decodeAudioData(await file.arrayBuffer());
    if (buf.duration > 20 * 60) throw new Error('Songs over 20 minutes are too long for the browser.');
    await ingest(buf, file, null);
  } catch (err) {
    console.error(err); setBusy(false);
    $('#fileName').textContent = '—'; $('#fileMeta').textContent = '';
    toast(`Hmm, I can’t open that one. ${err?.message?.includes('too long') ? err.message : 'Try a WAV or MP3?'}`);
  }
}
input.addEventListener('change', () => loadFile(input.files?.[0]));
const dz = $('#dropzone');
['dragenter', 'dragover'].forEach(n => addEventListener(n, (e) => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); dz.classList.add('is-dragging'); } }));
['dragleave', 'drop'].forEach(n => addEventListener(n, (e) => { if (n === 'drop' || !e.relatedTarget) dz.classList.remove('is-dragging'); }));
addEventListener('drop', (e) => { if (e.target.closest?.('.stem-slot')) return; if (e.dataTransfer?.files?.length) { e.preventDefault(); loadFile(e.dataTransfer.files[0]); } });

/* ---------- stem rescue: auto vocal drift fix ---------- */
const ST = { vocal: null, inst: null, fixedVocal: null, name: 'stems' };
const dc = $('#driftCurve'), dg = dc.getContext('2d');
function drawDrift(rep) {
  const w = dc.width, hgt = dc.height; dg.clearRect(0, 0, w, hgt); dg.strokeStyle = 'rgba(183,201,223,.25)'; dg.setLineDash([4, 4]); dg.beginPath(); dg.moveTo(0, hgt / 2); dg.lineTo(w, hgt / 2); dg.stroke(); dg.setLineDash([]);
  if (!rep || !rep.curve?.length) return;
  const dur = Math.max(...rep.curve.map(c => c.t)) + 1, line = (curve, color) => { dg.strokeStyle = color; dg.lineWidth = 2; dg.beginPath(); curve.forEach((c, i) => { const x = c.t / dur * w, y = hgt / 2 - Math.max(-1, Math.min(1, Math.log(c.alpha) / 0.4)) * (hgt / 2 - 6); i ? dg.lineTo(x, y) : dg.moveTo(x, y); }); dg.stroke(); };
  line(rep.curve, '#ffb26b'); if (rep.after?.length) line(rep.after, '#b9f27c');
}
async function stemChanged(kind, file) {
  if (!file) return;
  if (S.busy) { toast('Still working on the last step. Drop it again in a few seconds.'); $('#driftStatus').textContent = 'Busy right now. Try again in a few seconds.'; return; }
  try {
    setBusy(true); await player.ctx.resume();
    const buf = await player.ctx.decodeAudioData(await file.arrayBuffer());
    if (buf.duration > 15 * 60) throw new Error('That stem is too long for the browser.');
    ST[kind] = buf; (kind === 'vocal' ? $('#vocalDrop') : $('#instDrop')).classList.add('has-file'); $(kind === 'vocal' ? '#vocalName' : '#instName').textContent = file.name;
    if (kind === 'vocal') {
      ST.name = file.name.replace(/\.[^.]+$/, ''); $('#driftStatus').textContent = 'Listening for timbre drift…'; drawDrift(null);
      const rep = await fixVocalDrift(buf, { onProgress: (x) => { $('#driftStatus').textContent = `Fixing drift… ${Math.round(x * 100)}%`; } });
      ST.fixedVocal = rep.buffer; ST.report = rep; drawDrift(rep);
      $('#driftStatus').textContent = rep.fixed ? `Found up to ${rep.maxDrift.toFixed(0)}% timbre drift. Pulled back to about ${rep.residual.toFixed(0)}%.` : (rep.reason || 'No drift found.');
    }
    setBusy(false);
    if (!ST.vocal) return;
    const raw = mixBuffers(ST.vocal, ST.inst), fixed = ST.report?.fixed ? mixBuffers(ST.fixedVocal, ST.inst) : null;
    await ingest(raw, { name: `${ST.name}.wav` }, fixed);
  } catch (err) { console.error(err); setBusy(false); $('#driftStatus').textContent = 'That didn’t work. Try a WAV or MP3 stem?'; toast(`Stem didn’t open: ${err?.message || 'audio error'}`); }
}
const stemInputs = { vocal: ['#vocalInput', '#vocalDrop'], inst: ['#instInput', '#instDrop'] };
for (const [kind, [inp, slot]] of Object.entries(stemInputs)) {
  const el = $(inp), box = $(slot);
  el.addEventListener('change', async () => { const f = el.files?.[0]; await stemChanged(kind, f); el.value = ''; });
  box.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); box.classList.add('is-dragging'); });
  box.addEventListener('dragleave', () => box.classList.remove('is-dragging'));
  box.addEventListener('drop', (e) => { e.preventDefault(); e.stopPropagation(); box.classList.remove('is-dragging'); stemChanged(kind, e.dataTransfer?.files?.[0]); });
}
drawDrift(null);

/* ---------- desuno ---------- */
const strength = $('#strength');
const STRENGTH = ['', 'Light', 'Medium', 'Strong'];
strength.addEventListener('input', () => { $('#strengthValue').textContent = STRENGTH[strength.value]; fill(strength); });
async function runDesuno() {
  if (!S.original || S.busy) return;
  setBusy(true); $('#desunoStatus').textContent = 'Smoothing the glassy bits…'; toast('Cleaning your track automatically…');
  const wasPlaying = player.playing; player.pause(); syncPlaying();
  try {
    await new Promise(r => setTimeout(r, 40));
    S.treated = await processDesuno(base(), ['', 'light', 'medium', 'strong'][strength.value]);
    body.dataset.treated = 'true'; $('#desunoStatus').textContent = 'Done. Use the ORIGINAL / TREATED switch at the bottom to hear the difference.';
    setBusy(false); setStage('norm'); await runLevel(); if (wasPlaying) await player.play(); syncPlaying(); kick();
  } catch (err) { console.error(err); setBusy(false); $('#desunoStatus').textContent = 'That didn’t work. Try again?'; toast(`That didn’t work: ${err?.message || 'audio error'}`); }
}
$('#desunoBtn').addEventListener('click', runDesuno);
strength.addEventListener('change', () => { if (S.original && body.dataset.treated === 'true') runDesuno(); });
$('#skipDesuno').addEventListener('click', async () => { if (!S.original || S.busy) return; S.treated = null; body.dataset.treated = 'true'; $('#desunoStatus').textContent = 'Bypassed.'; setStage('norm'); await runLevel(); });

/* ---------- level (loudness normalizer) ---------- */
const fmtLufs = (v) => Number.isFinite(v) ? `${v.toFixed(1)} LUFS` : '—';
const lufs = $('#lufs');
function syncTarget(v) { lufs.value = v; fill(lufs); $('#lufsOut').textContent = `${Number(v).toFixed(1)} LUFS`; $$('[data-lufs]').forEach(b => b.classList.toggle('is-active', Number(b.dataset.lufs) === Number(v))); }
async function runLevel() {
  if (!S.original || S.busy) return;
  const target = Number(lufs.value), input = S.treated || base();
  setBusy(true); $('#normStatus').textContent = 'Measuring loudness…';
  try {
    await new Promise(r => setTimeout(r, 30));
    const r = await normalizeBuffer(input, target);
    S.leveled = r.buffer;
    $('#lufsBefore').textContent = fmtLufs(r.before); $('#lufsAfter').textContent = fmtLufs(r.after); $('#peakAfter').textContent = `${r.afterPeak.toFixed(1)} dBTP`; $('#gainApplied').textContent = `${r.gainDb > 0 ? '+' : ''}${r.gainDb.toFixed(1)} dB`;
    $('#normStatus').textContent = r.after < target - 0.3 ? `Limiter held peaks at -1.5 dBTP, so it landed at ${r.after.toFixed(1)} LUFS. Pick a lower target for the exact number.` : `Set to ${target.toFixed(1)} LUFS. Peaks held under -1.5 dBTP.`;
    $('#abTreated').disabled = false; body.dataset.leveled = 'true';
    setBusy(false); setAB('treated'); kick();
  } catch (err) { console.error(err); setBusy(false); $('#normStatus').textContent = err?.message || 'That didn’t work.'; toast(`Level didn’t work: ${err?.message || 'audio error'}`); }
}
$$('[data-lufs]').forEach(b => b.addEventListener('click', () => { syncTarget(b.dataset.lufs); runLevel(); }));
lufs.addEventListener('input', () => { syncTarget(lufs.value); });
lufs.addEventListener('change', runLevel);
const normBtn = $('#normBtn'); if (normBtn) normBtn.addEventListener('click', runLevel);
$('#skipNorm').addEventListener('click', () => { if (!S.original || S.busy) return; S.leveled = null; body.dataset.leveled = 'false'; $('#normStatus').textContent = 'Bypassed.'; if (!S.treated) { $('#abTreated').disabled = true; setAB('original'); } else setAB('treated'); enterRemix(); });
$('#toEdit').addEventListener('click', () => { if (S.original && !S.busy) enterRemix(); });
$('#dlNorm').addEventListener('click', async () => {
  if (!S.leveled || S.busy) return; setBusy(true); toast('Rendering 24-bit / 48 kHz WAV…');
  try { const blob = await encodeWav24(S.leveled, 48000), url = URL.createObjectURL(blob), a = document.createElement('a'); a.href = url; a.download = `${S.file.name.replace(/\.[^.]+$/, '')}_${Number(lufs.value)}LUFS.wav`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000); toast('Saved. 24-bit WAV at 48 kHz.'); }
  catch (err) { toast(`Save didn’t work: ${err?.message || 'audio error'}`); }
  setBusy(false);
});

/* ---------- remix ---------- */
function readParams() { const v = (id) => Number($(`#${id}`).value); return { speed: v('speed'), pitch: v('pitch'), reverb: v('reverb') / 100, low: v('bass'), mid: v('mid'), high: v('treble') }; }
function showOuts() { CONTROLS.forEach(([id, out, f]) => { const el = $(`#${id}`); $(`#${out}`).textContent = f(el.value); fill(el); }); updateTime(); }
function setPreset(name, keep = false) {
  S.preset = name; const inf = INFO[name], box = $('#presetInfo'); if (inf && box) { box.style.setProperty('--info', inf[0]); box.innerHTML = `<b>${NAMES[name] || name[0].toUpperCase() + name.slice(1)}</b> ${inf[1]}`; } $$('[data-preset]').forEach(b => b.classList.toggle('is-active', b.dataset.preset === name));
  const p = !keep && PRESETS[name]; if (p) CONTROLS.forEach(([id]) => { $(`#${id}`).value = p[id]; });
  showOuts(); player.set(readParams()); kick();
}
function enterRemix() { setStage('remix'); setPreset(S.preset === 'custom' ? 'custom' : S.preset); }
$$('[data-preset]').forEach(b => b.addEventListener('click', () => setPreset(b.dataset.preset)));
CONTROLS.forEach(([id]) => $(`#${id}`).addEventListener('input', () => { if (S.preset !== 'custom') setPreset('custom', true); showOuts(); player.set(readParams()); kick(); }));
function applyTrim() {
  if (!S.original) return; const d = S.original.duration;
  let a = Math.max(0, Math.min(Number($('#trimStart').value) || 0, d - 0.2)), b = Math.min(d, Math.max(Number($('#trimEnd').value) || d, a + 0.2));
  $('#trimStart').value = a.toFixed(1); $('#trimEnd').value = b.toFixed(1); player.setRange(a, b); kick();
}
$('#trimStart').addEventListener('change', applyTrim); $('#trimEnd').addEventListener('change', applyTrim);

/* ---------- export ---------- */
$('#exportBtn').addEventListener('click', async () => {
  if (!S.original || S.busy) return;
  setBusy(true); $('#exportStatus').textContent = 'Rendering your mix…'; toast('Packing your file…');
  try {
    await new Promise(r => setTimeout(r, 40));
    const p = readParams();
    const mixed = await renderMix(active(), { speed: p.speed, pitch: p.pitch, reverb: p.reverb, low: p.low, mid: p.mid, high: p.high, start: player.start, end: player.end });
    const blob = await encodeWav24(mixed), url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = `${S.file.name.replace(/\.[^.]+$/, '')}-${S.preset}.wav`; document.body.append(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(url), 2000);
    $('#exportStatus').textContent = `Saved ${(blob.size / 1048576).toFixed(1)} MB 24-bit WAV.`; toast('Saved. Enjoy!');
  } catch (err) { console.error(err); $('#exportStatus').textContent = 'That didn’t work.'; toast(`Export didn’t work: ${err?.message || 'audio error'}`); }
  setBusy(false);
});

/* ---------- boot ---------- */
$$('input[type=range]').forEach(el => { el.addEventListener('input', () => fill(el)); fill(el); });
$('#strengthValue').textContent = STRENGTH[strength.value];
$('#abTreated').disabled = true; syncTarget(-14);
body.dataset.hasFile = 'false'; body.dataset.treated = 'false'; body.dataset.playing = 'false'; body.dataset.busy = 'false';
CONTROLS.forEach(([id]) => { $(`#${id}`).value = PRESETS.nightcore[id]; }); showOuts();
$$('[data-preset]').forEach(b => b.classList.toggle('is-active', b.dataset.preset === 'nightcore'));
$('#exportBtn').disabled = true; $('#desunoBtn').disabled = true; $('#skipDesuno').disabled = true; $('#skipNorm').disabled = true; $('#toEdit').disabled = true; $('#dlNorm').disabled = true; $$('[data-lufs]').forEach(x => { x.disabled = true; });
setStage('load', false);
document.addEventListener('visibilitychange', () => { if (!document.hidden) kick(); });
size(); draw();

/* ---------- motion polish ---------- */
if (!matchMedia('(prefers-reduced-motion: reduce)').matches && 'IntersectionObserver' in window) {
  const io = new IntersectionObserver((es) => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), { threshold: 0.12 });
  $$('.module, .howto h2, .moves li, .footer').forEach((el, i) => { el.classList.add('reveal'); el.style.setProperty('--d', `${(i % 4) * 70}ms`); io.observe(el); });
}
$$('[data-preset], [data-lufs]').forEach(b => b.addEventListener('click', () => { b.classList.remove('pop'); void b.offsetWidth; b.classList.add('pop'); }));
const readyWatch = () => { ['#toEdit', '#exportBtn'].forEach(id => { const el = $(id); el.classList.toggle('is-ready', !el.disabled && !S.busy); }); };
setInterval(readyWatch, 400);

setTimeout(() => $$('.reveal').forEach(el => el.classList.add('in')), 3000); // safety net if the observer never fires
