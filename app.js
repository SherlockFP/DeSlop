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
  if (!csrf) await refreshSession();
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
refreshSession().catch(() => {}); // only MP3 export needs the server; treatment runs in the browser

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
const extraControls = [
  ['rotation','8D rotation',0,1,.01,0,' Hz'],['depth','8D depth',0,100,1,75,'%'],
  ['width','Stereo width',0,200,1,100,'%'],['haas','Haas delay',0,30,.5,0,' ms'],
  ['chorus','Chorus',0,100,1,0,'%'],['wobble','Wobble',0,100,1,0,'%'],
  ['crackle','Crackle',0,100,1,0,'%'],['hiss','Hiss',0,100,1,0,'%'],['bitcrush','Bitcrush',0,100,1,0,'%']
];
for (const [id,label,min,max,step,value,unit] of extraControls) {
  const row = document.createElement('label'); row.className='fx-extra-row';
  const top = document.createElement('span'); top.className='fx-extra-title';
  const name = document.createElement('span'); name.textContent=label;
  const output = document.createElement('output'); output.textContent=`${value}${unit}`;
  top.append(name,output); const input = document.createElement('input');
  Object.assign(input,{type:'range',id,min,max,step,value}); input.setAttribute('aria-label',label);
  input.addEventListener('input',()=>{output.textContent=`${input.value}${unit}`;sliderFill(input);$('#soundPreset').value='custom';});
  row.append(top,input); $('#fxExtra').append(row);
}
const getSettings = () => ({ speed: Number($('#speed').value), pitch: Number($('#pitch').value), preservePitch: $('#preservePitch').checked, reverb: Number($('#reverb').value) / 100, room:$('#room').value, low: Number($('#bass').value), mid: Number($('#mid').value), high: Number($('#treble').value), start:Number($('#trimStart').value), end:Number($('#trimEnd').value), rotation:Number($('#rotation').value), depth:Number($('#depth').value)/100, width:Number($('#width').value)/100, haas:Number($('#haas').value), chorus:Number($('#chorus').value)/100, wobble:Number($('#wobble').value)/100, crackle:Number($('#crackle').value)/100, hiss:Number($('#hiss').value)/100, bitcrush:Number($('#bitcrush').value)/100 });
const eqPresets = {Default:[0,0,0],'Bass Boost':[8,-2,2],'Bass Cut':[-10,0,2],Bright:[-1,0,9],Dark:[2,-2,-8],'Vocal Clarity':[-3,5,4],'Podcast Warm':[4,-2,-1],Loudness:[6,-3,6],'Night Mode':[-6,-2,-6],Rock:[4,2,4],Metal:[5,3,6],EDM:[8,-3,5],House:[6,-2,6],'Hip Hop':[9,-3,3],Pop:[3,1,4],Acoustic:[1,3,4],Jazz:[2,3,3],Classical:[0,2,5],LoFi:[2,-3,-5],Reggae:[8,-2,1]};
function setControl(id, value) {const el=$(`#${id}`); if(el.type==='checkbox') el.checked=value; else {el.value=value;el.dispatchEvent(new Event('input',{bubbles:true}));}}
$('#eqPreset').addEventListener('change',()=>{const values=eqPresets[$('#eqPreset').value];if(values) ['bass','mid','treble'].forEach((id,i)=>setControl(id,values[i]));});
const presets = {
  original:{speed:1,pitch:0,reverb:0,bass:0,mid:0,treble:0},
  nightcore:{speed:1.2,pitch:0,reverb:30,bass:0,mid:0,treble:1},
  slowed:{speed:.8,pitch:0,reverb:40,bass:-1,mid:0,treble:2},
  lofi:{speed:.9,pitch:-1,reverb:36,bass:-3,mid:5,treble:4,room:'Drum Room'},
  '8d':{speed:1,pitch:0,reverb:30,bass:0,mid:0,treble:1,rotation:.12,depth:90,width:140},
  dreamscape:{speed:.78,pitch:0,reverb:50,bass:-1,mid:0,treble:2,chorus:35,width:160,haas:10},
  vinyl:{speed:.92,pitch:0,reverb:25,bass:2,mid:-3,treble:-5,crackle:55,hiss:30,wobble:35},
  arcade:{speed:1.1,pitch:0,reverb:15,bass:5,mid:-2,treble:4,bitcrush:50,wobble:15,hiss:10,width:120}
};
$('#soundPreset').addEventListener('change',e=>{const key=e.target.value,p=presets[key];if(!p)return;
  const base={speed:1,pitch:0,reverb:0,bass:0,mid:0,treble:0,rotation:0,depth:75,width:100,haas:0,chorus:0,wobble:0,crackle:0,hiss:0,bitcrush:0,room:'Custom',preservePitch:false};
  for(const [id,value] of Object.entries({...base,...p}))setControl(id,value);
  $('#eqPreset').value='Custom'; e.target.value=key;
});
const savedIds=['speed','pitch','reverb','bass','mid','treble','rotation','depth','width','haas','chorus','wobble','crackle','hiss','bitcrush','room','preservePitch'];
function savedPresets(){try {const data=JSON.parse(localStorage.getItem('deslop-sound-presets')||'[]');return Array.isArray(data)?data.filter(x=>x&&typeof x.name==='string'&&x.values&&typeof x.values==='object').slice(0,20):[];} catch{return [];}}
function refreshPresets(selected=''){const menu=$('#myPreset');menu.replaceChildren(new Option('My presets',''));for(const item of savedPresets())menu.add(new Option(item.name,item.name));menu.value=selected;}
$('#savePreset').addEventListener('click',()=>{const name=$('#presetName').value.trim().slice(0,40);if(!name){$('#savedPresetStatus').textContent='Enter a preset name.';return;}try{const values={};for(const id of savedIds){const el=$(`#${id}`);values[id]=el.type==='checkbox'?el.checked:el.value;}const list=savedPresets().filter(item=>item.name!==name);if(list.length>=20){$('#savedPresetStatus').textContent='You can save up to 20 presets.';return;}list.push({name,values});localStorage.setItem('deslop-sound-presets',JSON.stringify(list));refreshPresets(name);$('#savedPresetStatus').textContent='Preset saved in this browser.';}catch{$('#savedPresetStatus').textContent='Could not save this preset.';}});
$('#myPreset').addEventListener('change',e=>{const item=savedPresets().find(p=>p.name===e.target.value);if(!item)return;for(const id of savedIds)if(Object.hasOwn(item.values,id))setControl(id,item.values[id]);$('#soundPreset').value='custom';$('#presetName').value=item.name;$('#savedPresetStatus').textContent='Preset loaded.';});
$('#deletePreset').addEventListener('click',()=>{const name=$('#myPreset').value;if(!name)return;try{localStorage.setItem('deslop-sound-presets',JSON.stringify(savedPresets().filter(item=>item.name!==name)));refreshPresets();$('#savedPresetStatus').textContent='Preset deleted.';}catch{$('#savedPresetStatus').textContent='Could not delete this preset.';}});
refreshPresets();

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
