import { renderMix, encodeWav } from './audio-engine.js';
import { t, setLanguage } from './i18n.js';

const $ = (selector) => document.querySelector(selector);
const fileInput = $('#audioFile');
const dropzone = $('#dropzone');
const processButton = $('#processButton');
const processButtonText = $('#processButtonText');
const statusMessage = $('#statusMessage');
const strengthInput = $('#strength');
const audioPlayer = $('#audioPlayer');
const audioContext = new (window.AudioContext || window.webkitAudioContext)();
const state = { file: null, decoded: null, desuno: null, previewUrl: null, currentKind: 'desuno', busy: false };
let csrf = '', currentUser = null, payments = false;
async function requestApi(path, body) {
  const headers = {'X-CSRF-Token': csrf};
  if (!(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body || {}); }
  const response = await fetch(path, {method:'POST', headers, body});
  if (!response.ok) { let data = {}; try { data = await response.json(); } catch {} throw new Error(data.error || `Request failed (${response.status})`); }
  return response;
}
async function refreshSession() {
  const data = await (await fetch('/api/session')).json(); csrf = data.csrf; currentUser = data.user; payments = data.payments;
  $('#accountBalance').textContent = currentUser ? `${currentUser.credits} CREDITS` : '2 FREE';
  $('#accountButton').textContent = currentUser ? currentUser.email : t('signin');
  $('#logoutButton').classList.toggle('hidden', !currentUser);
  $('#planNotice').textContent = payments ? 'Price is shown at secure checkout.' : t('planpending');
}
setLanguage(localStorage.getItem('antislopy-language') || 'en');
$('#language').addEventListener('change', e => { setLanguage(e.target.value); if (currentUser) $('#accountButton').textContent = currentUser.email; });
refreshSession().catch(() => setStatus('Server is unavailable.', 'error'));
$('#accountButton').addEventListener('click', () => $('#accountDialog').showModal());
$('#closeDialog').addEventListener('click', () => $('#accountDialog').close());
$('#accountForm').addEventListener('submit', async e => { e.preventDefault(); try { const data = await (await requestApi('/api/login', {email:$('#accountEmail').value,password:$('#accountPassword').value})).json(); csrf=data.csrf; await refreshSession(); $('#accountDialog').close(); } catch (e) { $('#authMessage').textContent=e.message; } });
$('#registerButton').addEventListener('click', async () => { if (!$('#accountForm').reportValidity()) return; try { const data=await (await requestApi('/api/register',{email:$('#accountEmail').value,password:$('#accountPassword').value})).json(); $('#authMessage').textContent=data.message; if (data.dev_verify_link) { const a=document.createElement('a'); a.href=data.dev_verify_link; a.textContent=' Open local verification link'; a.target='_blank'; $('#authMessage').append(a); } } catch (e) { $('#authMessage').textContent=e.message; } });
$('#logoutButton').addEventListener('click', async () => { try { await requestApi('/api/logout',{}); await refreshSession(); $('#accountDialog').close(); } catch(e) { $('#authMessage').textContent=e.message; } });
$('#checkoutButton').addEventListener('click', async () => { if (!currentUser) { $('#accountDialog').showModal(); return; } if (!payments) { $('#planNotice').textContent=t('planpending'); return; } try { const data=await (await requestApi('/api/checkout',{})).json(); location.href=data.url; } catch(e) { $('#planNotice').textContent=e.message; } });

function sliderFill(input, color = '#d9a565') {
  const min = Number(input.min || 0), max = Number(input.max || 100), value = Number(input.value);
  const pct = ((value - min) / (max - min)) * 100;
  input.style.background = `linear-gradient(90deg,${color} 0%,${color} ${pct}%,#39372f ${pct}%,#39372f 100%)`;
}
function formatTime(seconds) {
  if (!Number.isFinite(seconds)) return '0:00';
  const mins = Math.floor(seconds / 60), secs = Math.floor(seconds % 60);
  return `${mins}:${String(secs).padStart(2, '0')}`;
}
function setStatus(message = '', kind = '') {
  statusMessage.textContent = message;
  statusMessage.style.color = kind === 'error' ? '#e5a099' : kind === 'success' ? '#a6c58e' : '#c9b99d';
}
function setBusy(busy, label = '') {
  state.busy = busy;
  processButton.disabled = busy || !state.decoded;
  fileInput.disabled = busy;
  $('#removeFile').disabled = busy;
  processButtonText.textContent = busy ? label : state.decoded ? 'Start treatment · 1 credit' : state.file ? 'Preparing audio…' : 'Choose a track first';
  $('#previewButton').disabled = busy || !state.desuno;
  $('#exportButton').disabled = busy || !state.desuno;
}
function prettySize(bytes) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function setFile(file) {
  if (state.busy) return;
  if (!file) return;
  if (file.size > 63 * 1024 * 1024) { setStatus('Maximum file size: 63 MB.', 'error'); return; }
  if (!file.type.startsWith('audio/') && !/\.(wav|mp3|m4a|ogg|flac|aac)$/i.test(file.name)) {
    setStatus('Choose a supported audio file.', 'error');
    return;
  }
  state.file = file;
  state.decoded = null;
  state.desuno = null;
  $('#fileChip').classList.remove('hidden');
  $('#fileName').textContent = file.name;
  $('#fileSize').textContent = prettySize(file.size);
  $('#durationLabel').textContent = 'Decoding audio…';
  $('#trackTitle').textContent = file.name.replace(/\.[^.]+$/, '');
  $('#trackSubtitle').textContent = 'Ready for treatment';
  $('#trackState').textContent = 'FILE LOADED';
  $('#listenEmpty').classList.remove('hidden');
  $('#player').classList.add('hidden');
  $('#effectsLock').classList.remove('hidden');
  $('#effectControls').classList.add('hidden');
  setBusy(false);
  setStatus('Reading audio…');
  file.arrayBuffer().then((bytes) => audioContext.decodeAudioData(bytes)).then((buffer) => {
    if (state.file !== file) return;
    state.decoded = buffer;
    $('#durationLabel').textContent = `${formatTime(buffer.duration)} · ${buffer.numberOfChannels} kanal · ${Math.round(buffer.sampleRate / 1000)} kHz`;
    $('#trackSubtitle').textContent = `${formatTime(buffer.duration)} · Ready to process`;
    setStatus('Your track is ready to process.', 'success');
    setBusy(false);
  }).catch((error) => {
    console.error('Audio decode failed:', error);
    if (state.file === file) {
      setStatus('Unable to decode this file. Try another format.', 'error');
      $('#durationLabel').textContent = 'Could not read file';
      setBusy(false);
    }
  });
}
fileInput.addEventListener('change', () => setFile(fileInput.files?.[0]));
$('#removeFile').addEventListener('click', (event) => {
  event.preventDefault(); event.stopPropagation();
  fileInput.value = ''; state.file = null; state.decoded = null; state.desuno = null;
  $('#fileChip').classList.add('hidden'); $('#durationLabel').textContent = 'No file selected';
  $('#trackTitle').textContent = 'Your treated track'; $('#trackSubtitle').textContent = 'Choose an audio file'; $('#trackState').textContent = 'WAITING';
  $('#effectsLock').classList.remove('hidden'); $('#effectControls').classList.add('hidden'); $('#player').classList.add('hidden'); $('#listenEmpty').classList.remove('hidden');
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl); state.previewUrl = null;
  setStatus(''); setBusy(false);
});
for (const name of ['dragenter', 'dragover']) dropzone.addEventListener(name, (event) => { event.preventDefault(); dropzone.classList.add('is-dragging'); });
for (const name of ['dragleave', 'drop']) dropzone.addEventListener(name, (event) => { event.preventDefault(); dropzone.classList.remove('is-dragging'); });
dropzone.addEventListener('drop', (event) => setFile(event.dataTransfer?.files?.[0]));

strengthInput.addEventListener('input', () => {
  const value = Number(strengthInput.value);
  $('#strengthValue').textContent = ['', 'Light', 'Medium', 'Strong'][value]; sliderFill(strengthInput);
});
const getStrength = () => ['light', 'medium', 'strong'][Number(strengthInput.value) - 1];
const getSettings = () => ({ speed: Number($('#speed').value), pitch: Number($('#pitch').value), reverb: Number($('#reverb').value) / 100, low: Number($('#bass').value), mid: Number($('#mid').value), high: Number($('#treble').value), start:Number($('#trimStart').value), end:Number($('#trimEnd').value) });

processButton.addEventListener('click', async () => {
  if (!state.decoded || state.busy) return;
  if (!currentUser) { $('#accountDialog').showModal(); return; }
  if (currentUser.credits <= 0) { setStatus('No credits left. Explore Pro for more.', 'error'); return; }
  setBusy(true, 'Processing…'); setStatus('Uploading and processing your track…');
  try {
    await audioContext.resume();
    const form = new FormData(); form.append('file', state.file); form.append('strength', getStrength());
    const response = await requestApi('/api/desuno', form);
    const result = await audioContext.decodeAudioData(await response.arrayBuffer());
    if (!(result instanceof AudioBuffer)) throw new TypeError('processDesuno bir AudioBuffer döndürmedi.');
    state.desuno = result;
    $('#trimStart').value = 0; $('#trimEnd').value = result.duration.toFixed(2);
    $('#trimStart').max = result.duration; $('#trimEnd').max = result.duration;
    await refreshSession();
    $('#effectsLock').classList.add('hidden'); $('#effectControls').classList.remove('hidden');
    $('#listenEmpty').classList.add('hidden'); $('#player').classList.remove('hidden');
    $('#trackTitle').textContent = state.file.name.replace(/\.[^.]+$/, '');
    $('#trackSubtitle').textContent = `${formatTime(result.duration)} · Treated track`;
    $('#trackState').textContent = 'READY';
    $('#playerLabel').textContent = 'TREATED TRACK'; $('#toggleProcessed').textContent = 'EFFECTS PREVIEW ↗';
    const blank = new Blob([new Uint8Array(0)], { type: 'audio/wav' });
    await loadPlayer(blank, false);
    setStatus('Treatment complete. Adjust, preview or export your track.', 'success');
  } catch (error) {
    console.error('Desuno processing failed:', error);
    setStatus(`Processing failed: ${error?.message || 'audio processing error'}`, 'error');
    await refreshSession().catch(() => {});
  } finally { setBusy(false); }
});

async function loadPlayer(blob, playable = true) {
  if (state.previewUrl) URL.revokeObjectURL(state.previewUrl);
  if (!playable) { audioPlayer.removeAttribute('src'); audioPlayer.load(); $('#currentTime').textContent = '0:00'; $('#totalTime').textContent = formatTime(state.desuno?.duration); return; }
  state.previewUrl = URL.createObjectURL(blob);
  audioPlayer.src = state.previewUrl; audioPlayer.load();
  $('#listenEmpty').classList.add('hidden'); $('#player').classList.remove('hidden');
  $('#currentTime').textContent = '0:00';
}
$('#previewButton').addEventListener('click', async () => {
  if (!state.desuno || state.busy) return;
  setBusy(true, 'Preparing preview…'); $('#previewButton').textContent = 'Preparing preview…'; setStatus('Preparing preview…');
  try {
    await audioContext.resume();
    const mixed = await renderMix(state.desuno, getSettings());
    const wav = encodeWav(mixed);
    if (!(wav instanceof Blob)) throw new TypeError('encodeWav bir Blob döndürmedi.');
    await loadPlayer(wav);
    state.currentKind = 'preview'; $('#playerLabel').textContent = 'EFFECTS PREVIEW'; $('#toggleProcessed').textContent = 'TREATED TRACK ↗';
    await audioPlayer.play(); $('#playButton').textContent = 'Ⅱ';
    setStatus('Preview ready.', 'success');
  } catch (error) { console.error('Preview failed:', error); setStatus(`Preview failed: ${error?.message || 'audio processing error'}`, 'error'); }
  finally { setBusy(false); $('#previewButton').textContent = `▶ ${t('preview')}`; }
});
$('#exportButton').addEventListener('click', async () => {
  if (!state.desuno || state.busy) return;
  setBusy(true, 'Preparing export…'); $('#exportButton').textContent = 'Preparing export…'; setStatus('Efektler uygulanıyor ve Preparing export…');
  try {
    const mixed = await renderMix(state.desuno, getSettings());
    let wav = encodeWav(mixed); let extension = 'wav';
    if ($('#format').value === 'MP3') { const form = new FormData(); form.append('file', wav, 'mix.wav'); form.append('bitrate', $('#bitrate').value); wav = await (await requestApi('/api/encode', form)).blob(); extension = 'mp3'; }
    const url = URL.createObjectURL(wav); const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `${state.file.name.replace(/\.[^.]+$/, '')}-deslop.${extension}`;
    document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus('Export ready.', 'success');
  } catch (error) { console.error('Export failed:', error); setStatus(`Export failed: ${error?.message || 'audio processing error'}`, 'error'); }
  finally { setBusy(false); $('#exportButton').textContent = `↓ ${t('export')}`; }
});
$('#playButton').addEventListener('click', async () => {
  if (!audioPlayer.src) {
    if (!state.desuno) return;
    try { const wav = encodeWav(state.desuno); await loadPlayer(wav); state.currentKind = 'desuno'; } catch (e) { setStatus('Audio could not be played.', 'error'); return; }
  }
  if (audioPlayer.paused) { await audioPlayer.play(); $('#playButton').textContent = 'Ⅱ'; }
  else { audioPlayer.pause(); $('#playButton').textContent = '▶'; }
});
$('#toggleProcessed').addEventListener('click', async () => {
  if (!state.desuno) return;
  try {
    if (state.currentKind === 'preview') {
      const wav = encodeWav(state.desuno); await loadPlayer(wav); state.currentKind = 'desuno';
      $('#playerLabel').textContent = 'TREATED TRACK'; $('#toggleProcessed').textContent = 'EFFECTS PREVIEW ↗';
    } else {
      setBusy(true, 'Preparing preview…');
      const mixed = await renderMix(state.desuno, getSettings()); await loadPlayer(encodeWav(mixed)); state.currentKind = 'preview';
      $('#playerLabel').textContent = 'EFFECTS PREVIEW'; $('#toggleProcessed').textContent = 'TREATED TRACK ↗'; setBusy(false);
    }
    await audioPlayer.play(); $('#playButton').textContent = 'Ⅱ';
  } catch (error) { setBusy(false); setStatus(`Preview failed: ${error?.message || 'audio processing error'}`, 'error'); }
});
audioPlayer.addEventListener('timeupdate', () => {
  $('#currentTime').textContent = formatTime(audioPlayer.currentTime);
  $('#totalTime').textContent = formatTime(audioPlayer.duration || state.desuno?.duration);
  const progress = audioPlayer.duration ? audioPlayer.currentTime / audioPlayer.duration * 100 : 0;
  const seek = $('#seek'); seek.value = Math.round(progress * 10); sliderFill(seek, '#d9a565');
});
audioPlayer.addEventListener('ended', () => { $('#playButton').textContent = '▶'; });
$('#seek').addEventListener('input', () => { if (audioPlayer.duration) audioPlayer.currentTime = Number($('#seek').value) / 1000 * audioPlayer.duration; });
const controlDisplays = [
  ['speed', 'speedValue', (v) => `${Number(v).toFixed(2)}×`], ['pitch', 'pitchValue', (v) => `${Number(v) > 0 ? '+' : ''}${v} st`], ['reverb', 'reverbValue', (v) => `${v}%`],
  ['bass', 'bassValue', (v) => `${Number(v) > 0 ? '+' : ''}${v}`], ['mid', 'midValue', (v) => `${Number(v) > 0 ? '+' : ''}${v}`], ['treble', 'trebleValue', (v) => `${Number(v) > 0 ? '+' : ''}${v}`]
];
for (const [inputId, outputId, formatter] of controlDisplays) {
  const input = $(`#${inputId}`);
  input.addEventListener('input', () => { $(`#${outputId}`).textContent = formatter(input.value); sliderFill(input, '#a992e1'); });
}
for (const slider of document.querySelectorAll('input[type="range"]')) sliderFill(slider, ['strength', 'seek'].includes(slider.id) ? '#d9a565' : '#a992e1');
