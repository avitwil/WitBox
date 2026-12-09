// Voice: dictation into the composer and a hands-free voice conversation with a bot.
// Uses the native app bridge (Android SpeechRecognizer/TTS) when present, else the browser Web Speech API.
import { S, T, h, icon, post, patch, api, toast, native } from './ui.js';

const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
const useNativeSpeech = () => native.available && native.platform === 'android';
const autoLang = () => S.settings.voiceLang === 'auto';
const lang = () => (autoLang() ? (S.lang === 'he' ? 'he-IL' : 'en-US') : S.settings.voiceLang || 'he-IL');
let rec = null, offs = [], active = false;
export const dictating = () => active;
export const speechSupported = () => useNativeSpeech() || !!SR || !!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder);

function listen({ onText, onFinal, onEnd, continuous = false }) {
  active = true;
  const end = () => { if (!active) return; active = false; offs.forEach((f) => f()); offs = []; rec = null; onEnd?.(); };
  if (useNativeSpeech()) {
    let finalText = '';
    offs.push(native.on('speechPartial', (d) => onText?.(finalText + d.text)), native.on('speechFinal', (d) => { finalText += d.text + ' '; onText?.(finalText.trim()); onFinal?.(d.text); }), native.on('speechEnd', end), native.on('speechError', (d) => { if (d.message && !/no match|timeout|7|6/i.test(d.message)) toast(d.message); end(); }));
    native.call('startListening', { lang: lang() }).then((r) => { if (r.error) { toast(T('זיהוי דיבור לא זמין: ', 'Speech unavailable: ') + r.error); end(); } });
    return;
  }
  if (!SR) { // no speech API (desktop app webviews, Firefox): record and transcribe on the server
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder) { toast(T('אין גישה למיקרופון כאן', 'No microphone access here'), 5000); active = false; onEnd?.(); return; }
    navigator.mediaDevices.getUserMedia({ audio: localStorage.cbMic ? { deviceId: { ideal: localStorage.cbMic } } : true }).then((stream) => {
      const mr = new MediaRecorder(stream); const chunks = []; let spoke = false, quietSince = 0, raf = 0; const t0 = Date.now();
      const ctx = new (window.AudioContext || window.webkitAudioContext)(); const an = ctx.createAnalyser(); an.fftSize = 512; ctx.createMediaStreamSource(stream).connect(an); const buf = new Uint8Array(an.fftSize);
      const tick = () => { an.getByteTimeDomainData(buf); let s = 0; for (const b of buf) s += (b - 128) * (b - 128); const rms = Math.sqrt(s / buf.length); const now = Date.now();
        if (rms > 6) { spoke = true; quietSince = 0; } else if (!quietSince) quietSince = now;
        if ((spoke && quietSince && now - quietSince > (continuous ? 2500 : 1100)) || now - t0 > 45000 || (!spoke && now - t0 > 8000)) return mr.state === 'recording' && mr.stop();
        raf = requestAnimationFrame(tick); };
      mr.ondataavailable = (e) => e.data.size && chunks.push(e.data);
      mr.onstop = async () => { cancelAnimationFrame(raf); stream.getTracks().forEach((t) => t.stop()); ctx.close();
        if (spoke && chunks.length) { onText?.('…'); try { const r = await fetch('/api/stt?lang=' + (autoLang() ? 'auto' : lang().slice(0, 2)), { method: 'POST', headers: { 'X-CB': '1' }, body: new Blob(chunks, { type: mr.mimeType }) }).then((x) => x.json()); if (r.error) toast(r.error); onText?.(r.text || ''); if (r.text) onFinal?.(r.text); } catch (e) { toast(e.message); onText?.(''); } }
        end(); };
      rec = { stop: () => mr.state === 'recording' && mr.stop() };
      mr.start(); tick();
    }).catch((e) => { toast(T('המיקרופון נחסם: ', 'Microphone blocked: ') + e.message, 5000); end(); });
    return;
  }
  rec = new SR(); rec.lang = lang(); rec.interimResults = true; rec.continuous = continuous;
  let fin = '';
  rec.onresult = (e) => { let inter = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) { fin += r[0].transcript + ' '; onFinal?.(r[0].transcript); } else inter += r[0].transcript; } onText?.((fin + inter).trim()); };
  rec.onerror = (e) => { if (!['no-speech', 'aborted'].includes(e.error)) toast(T('שגיאת מיקרופון: ', 'Mic error: ') + e.error); };
  rec.onend = end;
  try { rec.start(); } catch { end(); }
}
export function startDictation(o) { listen({ ...o, continuous: true }); }
export function stopDictation() { if (useNativeSpeech()) native.call('stopListening'); else try { rec?.stop(); } catch {} }

// Voices offered in the bot details panel: the natural server voice (Hebrew), the device voice, or a named browser voice.
export function voiceOptions() {
  const l = lang().slice(0, 2).toLowerCase();
  const vs = useNativeSpeech() || !window.speechSynthesis ? [] : speechSynthesis.getVoices().filter((v) => v.lang?.toLowerCase().startsWith(l));
  return { voices: [['', T('קול השרת (נבחר בשיחה הקולית)', 'Server voice (chosen in voice chat)')], ['device', T('קול המכשיר', 'Device voice')], ...vs.map((v) => [v.name, v.name.replace(/^(Microsoft|Google)\s+/, '').slice(0, 22)])] };
}
const cleanSpeech = (t) => t.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1').replace(/https?:\/\/\S+/g, ' ').replace(/[#*_`>|~]/g, '').replace(/\p{Extended_Pictographic}/gu, '').replace(/\s+/g, ' ').trim();
const rate = () => Number(S.settings.voiceRate) || 1;
// The natural voice is synthesised on the server (local neural model) and played through Web Audio.
// The server's voices (GET /tts/voices): Piper speaks Hebrew only, the others Hebrew and English.
let serverVoices = null;
export async function loadVoices() { try { const r = await api('/tts/voices'); serverVoices = r.voices || []; if (!S.settings.ttsVoice) S.settings.ttsVoice = r.current; } catch { serverVoices ||= []; } return serverVoices; }
const curVoice = () => (serverVoices || []).find((v) => v.id === (S.settings.ttsVoice || 'piper:shaul'));
const bothLangs = () => !!curVoice()?.langs?.includes('en');
const neural = () => !S.settings.voiceName && neuralOk && (bothLangs() || lang().toLowerCase().startsWith('he'));
let neuralOk = true, actx = null, playing = null, speakGen = 0;
export function unlockAudio() { try { actx ||= new (window.AudioContext || window.webkitAudioContext)(); if (actx.state === 'suspended') actx.resume(); } catch {} }
// Starts synthesis right away and returns a promise of the decoded audio (null → use the device voice instead).
function prepare(text) {
  const clean = cleanSpeech(text).slice(0, 1200);
  if (!clean || !neural() || !actx || !(bothLangs() || /[֐-׿]/.test(clean))) return Promise.resolve(null);
  return fetch('/api/tts', { method: 'POST', headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: clean, rate: rate() }) })
    .then((r) => { if (!r.ok) throw new Error('tts ' + r.status); return r.arrayBuffer(); }).then((buf) => actx.decodeAudioData(buf)).catch(() => null);
}
function speak(text, onEnd, prepared) {
  const clean = cleanSpeech(text).slice(0, 1800);
  if (!clean) return onEnd();
  let done = false; const fin = () => { if (!done) { done = true; onEnd(); } }; const gen = speakGen;
  Promise.resolve(prepared ?? prepare(text)).then((buf) => {
    if (done || gen !== speakGen) return; // interrupted while the audio was being prepared
    if (buf) { const src = actx.createBufferSource(); src.buffer = buf; src.connect(actx.destination); src.onended = () => { if (playing === src) playing = null; fin(); }; playing = src; src.start(); return; }
    if (useNativeSpeech()) { const off = native.on('speakEnd', () => { off(); fin(); }); native.call('speak', { text: clean, lang: lang(), rate: rate() }).then((r) => { if (r.error) { off(); fin(); } }); return; }
    if (!window.speechSynthesis) return fin();
    const u = new SpeechSynthesisUtterance(clean); u.lang = lang(); u.rate = rate();
    const all = speechSynthesis.getVoices();
    const v = all.find((x) => x.name === S.settings.voiceName) || all.find((x) => x.lang?.toLowerCase().startsWith(lang().slice(0, 2).toLowerCase())); if (v) u.voice = v;
    u.onend = fin; u.onerror = fin; speechSynthesis.speak(u);
  });
  return fin;
}
const stopSpeak = () => { speakGen++; if (playing) { const p = playing; playing = null; p.onended = null; try { p.stop(); } catch {} } if (useNativeSpeech()) native.call('stopSpeaking'); else window.speechSynthesis?.cancel(); };

// Live conversation, hands-free: a small bar over the chat. It listens, sends what was said when you stop talking,
// reads the answer aloud sentence by sentence while it is still being written, and listens again by itself. The
// buttons: end the call, mute the microphone, the transcript of this conversation, settings (voice, speed, language).
// Tapping the orb cuts the bot off and gives the turn back to you.
export function voiceMode(bot) {
  if (document.querySelector('.voice')) return toast(T('כבר יש שיחה קולית פתוחה', 'A voice conversation is already open')); // one conversation at a time
  let open = true, muted = false, state = 'idle', heard = '', sentAt = 0, msgId = null, spoken = 0, queue = [], talking = false, replyDone = false, quick = 0, relisten = null;
  const session = Date.now().toString(36), lines = []; // the transcript of this conversation; the server keeps it in a log of its own
  const log = (role, text) => { text = String(text || '').trim(); if (!text) return; lines.push({ role, text, ts: Date.now() }); post(`/bots/${bot.id}/voice`, { action: 'log', session, role, text: text.slice(0, 4000) }).catch(() => {}); if (view === 'log') drawLog(); };
  const orb = h('button', { class: 'orb', title: T('לחיצה קוטעת את הבוט', 'Tap to cut the bot off'), onclick: () => tap() });
  const cap = h('div', { class: 'vcap', dir: 'auto' });
  const bHang = h('button', { class: 'vb hang', title: T('סיום השיחה', 'End the call'), onclick: () => close() }, icon('hangup'));
  const bMic = h('button', { class: 'vb', title: T('השתקת המיקרופון', 'Mute the microphone'), onclick: () => mute(!muted) }, icon('mic'));
  const bLog = h('button', { class: 'vb', title: T('תמלול השיחה', 'Transcript'), onclick: () => show('log') }, icon('chat'));
  const bSet = h('button', { class: 'vb', title: T('הגדרות קול', 'Voice settings'), onclick: () => show('set') }, icon('gear'));
  const panel = h('div', { class: 'vpanel', dir: S.lang === 'he' ? 'rtl' : 'ltr', style: { display: 'none' } });
  const root = h('div', { class: 'voice vbar' }, h('div', { class: 'vpill' }, bHang, bMic, bLog, bSet, h('div', { class: 'vname', dir: 'auto' }, bot.name), orb), cap, panel);
  document.body.append(root); unlockAudio(); loadVoices();
  post(`/bots/${bot.id}/voice`, { action: 'start' }).catch(() => {}); // warm the bot up while the user starts talking
  const HINT = { listen: T('מקשיב…', 'Listening…'), think: T('רגע…', 'One moment…'), idle: '', muted: T('המיקרופון מושתק', 'The microphone is muted') };
  const set = (s) => { state = s; orb.className = 'orb ' + ({ listen: 'listen', speak: 'speak', think: 'think' }[s] || ''); if (s !== 'speak' && !(s === 'listen' && heard)) cap.textContent = HINT[s] || ''; cap.classList.toggle('dim', s !== 'speak' && !(s === 'listen' && heard)); };
  let cancelSpeak = null;

  // ---- the panel under the bar: settings or the transcript
  let view = null, sample = null;
  function show(v) { view = view === v ? null : v; panel.style.display = view ? '' : 'none'; bLog.classList.toggle('on', view === 'log'); bSet.classList.toggle('on', view === 'set'); if (view === 'log') drawLog(); if (view === 'set') drawSet(); }
  function drawLog() {
    panel.replaceChildren(h('div', { class: 'vtitle' }, T('תמלול השיחה', 'Transcript of this conversation')),
      ...(lines.length ? lines.map((l) => h('div', { class: 'vline ' + l.role }, h('span', { class: 'who' }, l.role === 'user' ? T('אני', 'Me') : bot.name), h('span', { dir: 'auto' }, l.text))) : [h('div', { class: 'tiny' }, T('עוד לא נאמר דבר', 'Nothing was said yet'))]));
    panel.scrollTop = panel.scrollHeight;
  }
  const SAMPLE = { he: 'שלום, אני העוזר שלך. ככה אני נשמע כשאנחנו מדברים, ואפשר לשאול אותי כל דבר.', en: 'Hi, I am your assistant. This is how I sound when we talk, and you can ask me anything.' };
  async function playSample(v, lg) {
    try { sample?.stop(); } catch {} sample = null; unlockAudio();
    try { const r = await fetch('/api/tts', { method: 'POST', headers: { 'X-CB': '1', 'content-type': 'application/json' }, body: JSON.stringify({ text: SAMPLE[lg], rate: rate(), voice: v.id }) }); if (!r.ok) throw new Error('tts ' + r.status);
      const buf = await actx.decodeAudioData(await r.arrayBuffer()); const src = actx.createBufferSource(); src.buffer = buf; src.connect(actx.destination); sample = src; src.start(); } catch (e) { toast(T('הקול לא זמין כרגע: ', 'This voice is not available now: ') + e.message); }
  }
  async function drawSet() {
    const vs = await loadVoices(); if (view !== 'set') return;
    const save = async (o) => { Object.assign(S.settings, o); try { await patch('/settings', o); } catch (e) { toast(e.message); } drawSet(); };
    const cur = S.settings.voiceName ? '' : S.settings.ttsVoice;
    const card = (v) => h('div', { class: 'vcard' + (v.id === cur ? ' on' : '') },
      h('button', { class: 'vpick', onclick: () => save({ ttsVoice: v.id, voiceName: null }) }, h('b', {}, S.lang === 'he' ? v.nameHe : v.name), h('span', { class: 'tiny' }, v.langs.includes('en') ? T('עברית ואנגלית', 'Hebrew and English') : T('עברית בלבד', 'Hebrew only'))),
      h('button', { class: 'vplay', title: T('השמעה בעברית', 'Play in Hebrew'), onclick: () => playSample(v, 'he') }, icon('play')),
      v.langs.includes('en') ? h('button', { class: 'vplay en', title: T('השמעה באנגלית', 'Play in English'), onclick: () => playSample(v, 'en') }, 'En') : null);
    const rates = [0.85, 1, 1.15, 1.3, 1.5];
    panel.replaceChildren(
      h('div', { class: 'vrow' }, h('span', {}, T('מהירות', 'Speed')), h('div', { class: 'vseg' }, ...rates.map((r) => h('button', { class: rate() === r ? 'on' : '', onclick: () => save({ voiceRate: r }) }, r + 'x')))),
      ...(vs.length ? [['f', T('קולות נשיים', 'Female voices')], ['m', T('קולות גבריים', 'Male voices')], ['', T('קולות נוספים', 'More voices')]].flatMap(([g, title]) => { const list = vs.filter((v) => (v.gender || '') === g); return list.length ? [h('div', { class: 'vtitle' }, title), h('div', { class: 'vgrid' }, ...list.map(card))] : []; })
        : [h('div', { class: 'tiny' }, T('אין קולות מותקנים על השרת; מדבר הקול של המכשיר', 'No voices are installed on the server; the device voice speaks'))]),
      h('div', { class: 'vrow', style: { marginTop: '10px' } }, h('span', {}, T('שפה', 'Language')),
        h('select', { onchange: (e) => save({ voiceLang: e.target.value }) }, ...[['auto', T('זיהוי אוטומטי', 'Auto-detect')], ['he-IL', 'עברית'], ['en-US', 'English'], ['ar-IL', 'العربية'], ['ru-RU', 'Русский'], ['fr-FR', 'Français'], ['es-ES', 'Español']].map(([v, n]) => h('option', { value: v, selected: (S.settings.voiceLang || 'he-IL') === v ? '' : null }, n)))));
  }

  // ---- the conversation
  function tap() {
    unlockAudio();
    if (state === 'speak' || state === 'think') { interrupt(); if (!muted) startListen(); else set('muted'); }
    else if (state === 'listen') finish();
    else if (muted) mute(false);
    else startListen();
  }
  function mute(on) {
    muted = on; bMic.classList.toggle('off', on); bMic.replaceChildren(icon(on ? 'micoff' : 'mic')); bMic.title = on ? T('הפעלת המיקרופון', 'Unmute the microphone') : T('השתקת המיקרופון', 'Mute the microphone');
    clearTimeout(relisten);
    if (on) { if (state === 'listen') { heard = ''; stopDictation(); set('muted'); } else if (state === 'idle') set('muted'); }
    else if (state === 'muted' || state === 'idle') startListen();
  }
  function interrupt() {
    queue = []; talking = false; cancelSpeak = null; stopSpeak();
    if (!replyDone && msgId) post(`/bots/${bot.id}/stop`).catch(() => {});
    msgId = null; sentAt = 0;
  }
  // nothing was heard: it keeps listening by itself (a microphone that fails at once, three times, stops the loop)
  function again(t0) {
    if (!open) return; if (muted) return set('muted');
    quick = Date.now() - t0 < 700 ? quick + 1 : 0;
    if (quick >= 3) { quick = 0; set('idle'); cap.textContent = T('המיקרופון לא זמין. לחיצה על העיגול מנסה שוב.', 'The microphone is not available. Tap the orb to try again.'); return; }
    set('idle'); relisten = setTimeout(() => { if (open && !muted && state === 'idle') startListen(); }, 250);
  }
  function startListen() {
    if (!open || muted) return; heard = ''; set('listen');
    let timer = null; const t0 = Date.now();
    listen({ continuous: false, onText: (t) => { if (t !== '…') heard = t; if (t) { cap.textContent = t; cap.classList.remove('dim'); } clearTimeout(timer); if (SR || useNativeSpeech()) timer = setTimeout(finish, 1000); }, onEnd: () => { clearTimeout(timer); if (open && state === 'listen') (heard.trim() ? sendIt() : again(t0)); } });
  }
  function finish() { if (state !== 'listen') return; stopDictation(); if (!active) (heard.trim() ? sendIt() : again(0)); }
  async function sendIt() {
    const text = heard.trim(); heard = ''; if (!text || state === 'think') return;
    set('think'); cap.textContent = text; cap.classList.remove('dim'); log('user', text);
    msgId = null; spoken = 0; queue = []; replyDone = false; sentAt = Date.now() - 1500;
    try { await post(`/bots/${bot.id}/messages`, { text, voice: true }); } catch (e) { toast(e.message); again(0); }
  }
  function pump() {
    if (!open || talking) return;
    const next = queue.shift();
    if (next == null) { if (replyDone && state !== 'listen') { if (muted) set('muted'); else startListen(); } return; }
    talking = true; set('speak'); cap.textContent = cleanSpeech(next.text); cap.classList.remove('dim');
    const tok = {}; cancelSpeak = tok;
    speak(next.text, () => { if (cancelSpeak !== tok) return; talking = false; if (open && state === 'speak') pump(); }, next.audio);
  }
  // Streams of the assistant message: speak every finished sentence as soon as it exists.
  const onStream = (e) => {
    const m = e.detail.message;
    if (!open || e.detail.botId !== bot.id || !sentAt || m.ts < sentAt || (msgId && m.id !== msgId)) return;
    if (!msgId) { if (state !== 'think') return; msgId = m.id; }
    const text = (Array.isArray(m.blocks) ? m.blocks : []).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
    const fin = m.status !== 'streaming';
    let rest = text.slice(spoken);
    for (;;) { const k = rest.search(/[.!?…:\n](\s|$)/); if (k < 0 || (k < 12 && !fin)) break; const piece = rest.slice(0, k + 1); if (cleanSpeech(piece)) queue.push({ text: piece, audio: prepare(piece) }); spoken += k + 1; rest = rest.slice(k + 1); }
    if (fin) { if (cleanSpeech(rest)) queue.push({ text: rest, audio: prepare(rest) }); spoken = text.length; if (!replyDone) log('bot', cleanSpeech(text)); replyDone = true; if (m.status === 'error') toast(m.error || T('שגיאה', 'Error')); }
    pump();
  };
  window.addEventListener('cb-stream', onStream);
  function close() { open = false; clearTimeout(relisten); try { sample?.stop(); } catch {} interrupt(); if (active) stopDictation(); window.removeEventListener('cb-stream', onStream); root.remove(); post(`/bots/${bot.id}/voice`, { action: 'end', session }).catch(() => {}); }
  if (!speechSupported()) { set('idle'); cap.textContent = T('זיהוי דיבור לא נתמך כאן. באנדרואיד השתמש באפליקציית WitBox; במחשב — Chrome או Edge.', 'Speech recognition is not supported here.'); }
  else startListen();
}
