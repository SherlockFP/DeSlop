// Presentation layer: motion, waveform hero, stage flow. Audio logic lives in app.js (talks via the 'ds' event).
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;

/* ---------- extra copy (en + tr; other languages fall back to en) ---------- */
const X = {
  en: { nav_studio: 'Studio', nav_how: 'How it works', trial: 'TRIAL · UNLIMITED', cta: 'Drop a song', cta_sub: 'WAV · MP3 · M4A · OGG', lg_slop: 'SLOP', lg_human: 'HUMAN', wave_hint: 'move your mouse to smooth it out', studio_t1: 'Three moves.', studio_t2: 'That’s all.', st1: 'Drop', st2: 'Treat', st3: 'Shape', empty: 'YOUR SOUND<br>STARTS HERE', how_t1: 'Made by machines.', how_t2: 'Finished by you.', h1t: 'Spot the slop', h1d: 'AI tracks often shimmer with a glassy, harsh top end. That’s usually what gives them away.', h2t: 'Iron it out', h2d: 'A careful de-esser and EQ soften the edges. Choose light, medium or strong. No hidden tricks.', h3t: 'Make it yours', h3d: 'Speed, pitch, reverb, EQ, trim. Listen as you go, then export as WAV or MP3.', foot: 'MADE WITH CARE, FOR PEOPLE WHO LISTEN.', top: 'Back to top ↑', made: 'made by Sherlock' },
  tr: { nav_studio: 'Stüdyo', nav_how: 'Nasıl çalışır', trial: 'DENEME · SINIRSIZ', cta: 'Şarkını bırak', cta_sub: 'WAV · MP3 · M4A · OGG', lg_slop: 'SLOP', lg_human: 'İNSAN', wave_hint: 'fareni gezdir, pürüzler yumuşasın', studio_t1: 'Üç hamle.', studio_t2: 'Hepsi bu.', st1: 'Bırak', st2: 'İşle', st3: 'Şekillendir', empty: 'SESİN<br>BURADA BAŞLAR', how_t1: 'Makine üretti.', how_t2: 'Sen tamamla.', h1t: 'Slop’u yakala', h1d: 'Yapay zekâ parçaları sık sık sert, camsı bir tizle parlar. Onları ele veren genelde budur.', h2t: 'Ütüle', h2d: 'Özenli bir de-esser ve EQ kenarları yumuşatır. Hafif, orta ya da güçlü seç. Gizli numara yok.', h3t: 'Senin olsun', h3d: 'Hız, perde, reverb, EQ, kırpma. Dinleyerek ilerle, sonra WAV ya da MP3 olarak al.', foot: 'ÖZENLE, DİNLEMEYİ BİLENLER İÇİN.', top: 'Başa dön ↑', made: 'Sherlock yaptı' }
};
function applyExtra() {
  const lang = localStorage.getItem('antislopy-language') || 'en';
  const d = { ...X.en, ...(X[lang] || {}) };
  $$('[data-x]').forEach(el => { const v = d[el.dataset.x]; if (v != null) el.innerHTML = v; });
}

/* ---------- kinetic hero type ---------- */
function split(el) {
  const text = el.textContent; el.textContent = '';
  let i = 0;
  text.split(' ').forEach((word, w, all) => {
    const clip = document.createElement('span'); clip.className = 'clip';
    [...word].forEach(c => { const s = document.createElement('span'); s.className = 'ch'; s.style.setProperty('--i', i++); s.textContent = c; clip.append(s); });
    el.append(clip); if (w < all.length - 1) el.append(' ');
  });
}
function splitHero() { split($('.machine')); split($('.human em')); }

/* ---------- waveform hero ---------- */
const cv = $('#wave'), ctx = cv.getContext('2d');
const N = 150;
const rnd = (i) => { const x = Math.sin(i * 127.1 + 311.7) * 43758.5453; return x - Math.floor(x); };
const W = { mode: 'demo', base: demoBase(), human: null, slop: null, bladeX: 0.3, mouse: null, playing: false, progress: 0, t: 0 };
function demoBase() { return Array.from({ length: N }, (_, i) => Math.min(1, .2 + .5 * Math.abs(Math.sin(i * .09 + 1)) * (.6 + .4 * Math.sin(i * .031)) + .25 * rnd(i * 3))); }
function peaks(buf) {
  const ch = buf.getChannelData(0), size = Math.floor(ch.length / N) || 1, out = [];
  for (let i = 0; i < N; i++) { let m = 0; const step = Math.max(1, Math.floor(size / 120)); for (let j = i * size; j < Math.min(ch.length, (i + 1) * size); j += step) { const v = Math.abs(ch[j]); if (v > m) m = v; } out.push(m); }
  const max = Math.max(...out, 1e-6); return out.map(v => Math.pow(v / max, .8));
}
function build() {
  const b = W.base;
  W.human = b.map((v, i) => (b[i - 1] ?? v) * .25 + v * .5 + (b[i + 1] ?? v) * .25).map(v => Math.max(.06, v * .9));
  W.slop = b.map((v, i) => Math.min(1, Math.max(.05, v * (.65 + .7 * rnd(i)) + (rnd(i + 99) > .8 ? .32 : 0))));
}
build();
let cw = 0, ch_ = 0, dpr = 1;
function size() { dpr = Math.min(1.5, devicePixelRatio || 1); gAmber = null; dirty = true; cw = cv.clientWidth; ch_ = cv.clientHeight; cv.width = cw * dpr; cv.height = ch_ * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0); }
new ResizeObserver(() => { size(); if (reduce) draw(); }).observe(cv);
let gAmber = null, dirty = true;
function draw() {
  const t = W.t, mid = ch_ / 2, step = cw / N, bw = Math.max(2, step * .56);
  let blade;
  if (W.mode === 'treated') blade = 1.1;
  else if (W.mode === 'processing') blade = (t * .55) % 1.15;
  else if (W.mouse != null) blade = W.mouse;
  else blade = reduce ? .5 : ((t * .1) % 1.4) - .12;
  const settled = Math.abs(blade - W.bladeX) < .0005;
  if (settled && W.mode === 'treated' && !W.playing && !dirty) return; // nothing moving: skip the frame
  dirty = false;
  W.bladeX += (blade - W.bladeX) * (W.mode === 'processing' ? .5 : .12);
  const bx = W.bladeX, tick = Math.floor(t * 9);
  if (!gAmber) { gAmber = ctx.createLinearGradient(0, 0, cw, 0); gAmber.addColorStop(0, '#f4b860'); gAmber.addColorStop(1, '#ff7f3a'); }
  const clean = new Path2D(), slopHi = new Path2D(), slopLo = new Path2D();
  const pulse = W.playing ? 1 + .06 * Math.sin(t * 9) : 1;
  for (let i = 0; i < N; i++) {
    const p = i / N, x = i * step + (step - bw) / 2, d = p - bx;
    const k = d < -.03 ? 0 : d > .03 ? 1 : (d + .03) / .06;
    const jit = k > 0 && !reduce ? (rnd(i + tick) - .5) * .1 : 0;
    const hh = W.human[i] * pulse;
    const h = (k === 0 ? hh : hh + (Math.max(.04, Math.min(1, W.slop[i] + jit)) - hh) * k) * mid * 1.75;
    (k > .5 ? (i & 1 ? slopHi : slopLo) : clean).rect(x, mid - h / 2, bw, h);
  }
  ctx.clearRect(0, 0, cw, ch_);
  const dim = W.mode === 'treated' && W.playing;
  ctx.globalAlpha = dim ? .5 : 1; ctx.fillStyle = gAmber; ctx.fill(clean);
  ctx.globalAlpha = dim ? .5 : .95; ctx.fillStyle = '#c9ff3b'; ctx.fill(slopHi);
  ctx.globalAlpha = dim ? .35 : .6; ctx.fill(slopLo);
  ctx.globalAlpha = 1;
  if (W.mode !== 'treated') {
    const x = bx * cw;
    ctx.fillStyle = 'rgba(244,184,96,.2)'; ctx.fillRect(x - 24, 0, 24, ch_);
    ctx.fillStyle = '#f1e8d6'; ctx.fillRect(x, 0, 1.5, ch_);
    ctx.beginPath(); ctx.arc(x + .75, mid, 5, 0, 7); ctx.fill();
  } else if (W.playing) { ctx.fillStyle = '#f1e8d6'; ctx.fillRect(W.progress * cw, 0, 1.5, ch_); }
}
let last = 0, visible = true;
new IntersectionObserver(([e]) => { visible = e.isIntersecting; }).observe(cv);
function frame(ts) { if (visible && !document.hidden) { W.t += Math.min(.05, (ts - last) / 1000 || 0); draw(); } last = ts; requestAnimationFrame(frame); }
size(); if (reduce) draw(); else requestAnimationFrame(frame);
const hero = $('#hero');
hero.addEventListener('pointermove', e => { const r = cv.getBoundingClientRect(); if (e.clientY > r.top - 120 && e.clientY < r.bottom + 60) W.mouse = (e.clientX - r.left) / r.width; else W.mouse = null; });
hero.addEventListener('pointerleave', () => { W.mouse = null; });

/* ---------- stage flow ---------- */
const panels = $$('.panel');
function setStage(stage) {
  document.body.dataset.stage = stage;
  const order = ['drop', 'treat', 'shape'], idx = order.indexOf(stage);
  panels.forEach(p => { const i = order.indexOf(p.dataset.panel); p.classList.toggle('open', i === idx); p.classList.toggle('done', i < idx); });
}
panels.forEach(p => $('.panel-head', p).addEventListener('click', () => { if (p.classList.contains('open')) return; const order = ['drop', 'treat', 'shape']; const target = order.indexOf(p.dataset.panel); const reach = document.body.dataset.stage === 'shape' ? 2 : document.body.dataset.stage === 'treat' ? 1 : 0; if (target <= reach || p.dataset.panel === 'drop') { panels.forEach(q => q.classList.toggle('open', q === p)); } }));
const card = $('#listenCard');
const goStudio = () => $('#studio').scrollIntoView({ behavior: reduce ? 'auto' : 'smooth', block: 'start' });
window.addEventListener('ds', e => {
  const d = e.detail; dirty = true;
  if (d.type === 'loaded') { W.base = peaks(d.buffer); W.mode = 'loaded'; build(); setStage('treat'); if (scrollY < innerHeight * .7) goStudio(); }
  if (d.type === 'processing') { W.mode = 'processing'; card.classList.add('is-working'); document.body.dataset.busy = ''; }
  if (d.type === 'treated') { W.base = peaks(d.buffer); build(); W.mode = 'treated'; card.classList.remove('is-working'); delete document.body.dataset.busy; setStage('shape'); }
  if (d.type === 'failed') { W.mode = 'loaded'; card.classList.remove('is-working'); delete document.body.dataset.busy; }
  if (d.type === 'reset') { W.base = demoBase(); W.mode = 'demo'; build(); setStage('drop'); }
});
const au = $('#audioPlayer');
au.addEventListener('play', () => { dirty = true; card.classList.add('is-playing'); W.playing = true; });
['pause', 'ended'].forEach(n => au.addEventListener(n, () => { dirty = true; card.classList.remove('is-playing'); W.playing = false; }));
au.addEventListener('timeupdate', () => { W.progress = au.duration ? au.currentTime / au.duration : 0; });

/* ---------- page-wide drag & drop ---------- */
const input = $('#audioFile');
addEventListener('dragover', e => { if (e.dataTransfer?.types?.includes('Files')) { e.preventDefault(); $('#dropzone').classList.add('is-dragging'); } });
addEventListener('dragleave', e => { if (!e.relatedTarget) $('#dropzone').classList.remove('is-dragging'); });
addEventListener('drop', e => { if (e.target.closest?.('#dropzone')) return; if (e.dataTransfer?.files?.length) { e.preventDefault(); $('#dropzone').classList.remove('is-dragging'); input.files = e.dataTransfer.files; input.dispatchEvent(new Event('change')); } });

/* ---------- reveal, spotlight, magnetic ---------- */
const io = new IntersectionObserver(es => es.forEach(en => { if (en.isIntersecting) { en.target.classList.add('in'); io.unobserve(en.target); } }), { threshold: .12 });
$$('.reveal').forEach((el, i) => { if (el.closest('.work-column')) el.style.setProperty('--d', (i % 3) * .1 + 's'); io.observe(el); });
if (!reduce) {
  $$('.magnetic,.cta-disc').forEach(el => {
    el.addEventListener('pointermove', e => { const r = el.getBoundingClientRect(); el.style.transform = `translate(${(e.clientX - r.left - r.width / 2) * .15}px,${(e.clientY - r.top - r.height / 2) * .25}px)`; });
    el.addEventListener('pointerleave', () => { el.style.transform = ''; });
  });
}

/* ---------- boot ---------- */
splitHero(); applyExtra();
$('#language').addEventListener('change', () => { splitHero(); applyExtra(); });
setStage('drop');
document.addEventListener('visibilitychange', () => document.body.classList.toggle('paused', document.hidden));
