import { renderMix, encodeWav, processDesuno } from './audio-engine.js';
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
const emit = (type, detail = {}) => window.dispatchEvent(new CustomEvent('ds', { detail: { type, ...detail } }));
let csrf = '';
async function requestApi(path, body) {
  const headers = {'X-CSRF-Token': csrf};
  if (!(body instanceof FormData)) { headers['Content-Type'] = 'application/json'; body = JSON.stringify(body || {}); }
  const response = await fetch(path, {method:'POST', headers, body});
  if (!response.ok) { let data = {}; try { data = await response.json(); } catch {} throw new Error(data.error || `Request failed (${response.status})`); }
  return response;
}
async function refreshSession() {
  const response = await fetch('/api/session');
  if (!response.ok) throw new Error('Audio service is not connected.');
  csrf = (await response.json()).csrf;
  $('#serviceNotice').classList.add('hidden');
}
setLanguage(localStorage.getItem('antislopy-language') || 'en');
$('#language').addEventListener('change', e => setLanguage(e.target.value));
refreshSession().catch(() => { $('#serviceNotice').classList.remove('hidden'); setStatus('Can’t reach the audio service right now.', 'error'); });

function sliderFill(input) {
  const min = Number(input.min || 0), max = Number(input.max || 100);
  input.style.setProperty('--p', `${((Number(input.value) - min) / (max - min)) * 100}%`);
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
  processButtonText.textContent = busy ? label : state.decoded ? 'Smooth it out' : state.file ? 'Opening your file…' : 'Add a track first';
  $('#previewButton').disabled = busy || !state.desuno;
  $('#exportButton').disabled = busy || !state.desuno;
}
function prettySize(bytes) {
  return bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(0)} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}
function setFile(file) {
  if (state.busy) return;
  if (!file) return;
  if (file.size > 63 * 1024 * 1024) { setStatus('That one’s too big. The limit is 63 MB.', 'error'); return; }
  if (!file.type.startsWith('audio/') && !/\.(wav|mp3|m4a|ogg|flac|aac)$/i.test(file.name)) {
    setStatus('That doesn’t look like an audio file. Try WAV, MP3, M4A or OGG.', 'error');
    return;
  }
  state.file = file;
  state.decoded = null;
  state.desuno = null;
  $('#fileChip').classList.remove('hidden');
  $('#fileName').textContent = file.name;
  $('#fileSize').textContent = prettySize(file.size);
  $('#durationLabel').textContent = 'Opening your file…';
  $('#trackTitle').textContent = file.name.replace(/\.[^.]+$/, '');
  $('#trackSubtitle').textContent = 'Ready for treatment';
  $('#trackState').textContent = 'FILE LOADED';
  $('#listenEmpty').classList.remove('hidden');
  $('#player').classList.add('hidden');
  $('#effectsLock').classList.remove('hidden');
  $('#effectControls').classList.add('hidden');
  setBusy(false);
  setStatus('Opening your file…');
  file.arrayBuffer().then((bytes) => audioContext.decodeAudioData(bytes)).then((buffer) => {
    if (state.file !== file) return;
    state.decoded = buffer;
    emit('loaded', { buffer, name: file.name });
    $('#durationLabel').textContent = `${formatTime(buffer.duration)} · ${buffer.numberOfChannels} kanal · ${Math.round(buffer.sampleRate / 1000)} kHz`;
    $('#trackSubtitle').textContent = `${formatTime(buffer.duration)} · Ready to process`;
    setStatus('Got it. Ready when you are.', 'success');
    setBusy(false);
  }).catch((error) => {
    console.error('Audio decode failed:', error);
    if (state.file === file) {
      setStatus('Hmm, I can’t read that file. Try a WAV or MP3?', 'error');
      $('#durationLabel').textContent = 'Could not read file';
      setBusy(false);
    }
  });
}
fileInput.addEventListener('change', () => setFile(fileInput.files?.[0]));
$('#removeFile').addEventListener('click', (event) => {
  event.preventDefault(); event.stopPropagation();
  fileInput.value = ''; state.file = null; state.decoded = null; state.desuno = null; emit('reset');
  $('#fileChip').classList.add('hidden'); $('#durationLabel').textContent = 'Nothing yet';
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
  setBusy(true, 'Working on it…'); setStatus('Smoothing things out. This takes a moment…'); emit('processing');
  try {
    await audioContext.resume();
    const result = await processDesuno(state.decoded, getStrength());
    if (!(result instanceof AudioBuffer)) throw new TypeError('processDesuno bir AudioBuffer döndürmedi.');
    state.desuno = result; emit('treated', { buffer: result });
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
    setStatus('Done. Have a listen, tweak it, then export.', 'success');
  } catch (error) {
    console.error('Desuno processing failed:', error);
    setStatus(`That didn’t work: ${error?.message || 'audio processing error'}`, 'error'); emit('failed');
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
  setBusy(true, 'Getting a preview ready…'); $('#previewButton .lbl').textContent = 'Getting a preview ready…'; setStatus('Getting a preview ready…');
  try {
    await audioContext.resume();
    const mixed = await renderMix(state.desuno, getSettings());
    const wav = encodeWav(mixed);
    if (!(wav instanceof Blob)) throw new TypeError('encodeWav bir Blob döndürmedi.');
    await loadPlayer(wav);
    state.currentKind = 'preview'; $('#playerLabel').textContent = 'EFFECTS PREVIEW'; $('#toggleProcessed').textContent = 'TREATED TRACK ↗';
    await audioPlayer.play();
    setStatus('Here it is.', 'success');
  } catch (error) { console.error('Preview failed:', error); setStatus(`Preview didn’t work: ${error?.message || 'audio processing error'}`, 'error'); }
  finally { setBusy(false); $('#previewButton .lbl').textContent = t('preview'); }
});
$('#exportButton').addEventListener('click', async () => {
  if (!state.desuno || state.busy) return;
  setBusy(true, 'Packing your file…'); $('#exportButton .lbl').textContent = 'Packing your file…'; setStatus('Applying your changes…');
  try {
    const mixed = await renderMix(state.desuno, getSettings());
    let wav = encodeWav(mixed); let extension = 'wav', mp3Failed = false;
    if ($('#format').value === 'MP3') { try { const form = new FormData(); form.append('file', wav, 'mix.wav'); form.append('bitrate', $('#bitrate').value); wav = await (await requestApi('/api/encode', form)).blob(); extension = 'mp3'; } catch { mp3Failed = true; } }
    const url = URL.createObjectURL(wav); const anchor = document.createElement('a');
    anchor.href = url; anchor.download = `${state.file.name.replace(/\.[^.]+$/, '')}-deslop.${extension}`;
    document.body.append(anchor); anchor.click(); anchor.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
    setStatus(mp3Failed ? 'MP3 isn’t available right now, so I saved a WAV instead. Same quality, just bigger.' : 'Saved. Enjoy!', 'success');
  } catch (error) { console.error('Export failed:', error); setStatus(`Export didn’t work: ${error?.message || 'audio processing error'}`, 'error'); }
  finally { setBusy(false); $('#exportButton .lbl').textContent = t('export'); }
});
$('#playButton').addEventListener('click', async () => {
  if (!audioPlayer.src) {
    if (!state.desuno) return;
    try { const wav = encodeWav(state.desuno); await loadPlayer(wav); state.currentKind = 'desuno'; } catch (e) { setStatus('Couldn’t play that. Try again?', 'error'); return; }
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
      setBusy(true, 'Getting a preview ready…');
      const mixed = await renderMix(state.desuno, getSettings()); await loadPlayer(encodeWav(mixed)); state.currentKind = 'preview';
      $('#playerLabel').textContent = 'EFFECTS PREVIEW'; $('#toggleProcessed').textContent = 'TREATED TRACK ↗'; setBusy(false);
    }
    await audioPlayer.play(); $('#playButton').textContent = 'Ⅱ';
  } catch (error) { setBusy(false); setStatus(`Preview didn’t work: ${error?.message || 'audio processing error'}`, 'error'); }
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
