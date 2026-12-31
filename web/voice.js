// Voice: dictation into the composer and a hands-free voice conversation with a bot.
// Uses the native app bridge (Android SpeechRecognizer/TTS) when present, else the browser Web Speech API.
import { S, T, h, icon, post, patch, api, toast, native, SHAPES, shapeOf, statusText } from './ui.js';
import { face, braid, tone } from './duet.js';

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

// The ear: the microphone stays open while the bot is speaking, so the user can talk over it and be heard.
// The stream is opened with the browser's echo cancellation (echoCancellation, with noise suppression and gain control):
// what the bot says through this device's loudspeaker is taken out of what the microphone hears, so the bot does not
// hear, or write down, its own voice. What is left of it sets a floor that follows the room, and only a voice clearly
// above that floor for about a fifth of a second counts as the user. From that moment (and the 0.8 s before it, kept
// in a ring) the sound is recorded until the user is silent for a second, and written down by the server (/api/stt).
// Not used where speech is recognised by the Android app itself (useNativeSpeech): there the microphone is the app's.
const earPossible = () => !useNativeSpeech() && !!navigator.mediaDevices?.getUserMedia && !!(window.AudioContext || window.webkitAudioContext);
function makeEar({ onVoice, onText, onNothing, diag = () => {} }) {
  let stream = null, ctx = null, node = null, opening = null, on = false, since = 0, ring = [], ringN = 0, cap = null, capN = 0, hot = 0, loud = 0, quietAt = 0, floor = 0.004, strict = 1, closed = false, busy = false;
  const open = () => (opening ||= navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: { ideal: true }, noiseSuppression: { ideal: true }, autoGainControl: { ideal: true }, channelCount: { ideal: 1 }, ...(localStorage.cbMic ? { deviceId: { ideal: localStorage.cbMic } } : {}) } }).then((st) => {
    if (closed) { st.getTracks().forEach((t) => t.stop()); return false; }
    stream = st; ctx = new (window.AudioContext || window.webkitAudioContext)();
    try { const g = st.getAudioTracks()[0]?.getSettings?.() || {}; diag(`ear open ok aec=${g.echoCancellation} ns=${g.noiseSuppression} agc=${g.autoGainControl} rate=${ctx.sampleRate}`); } catch {}
    const src = ctx.createMediaStreamSource(st), mute = ctx.createGain(); mute.gain.value = 0; // (the node only runs when it leads somewhere; nothing of the microphone is played)
    node = ctx.createScriptProcessor(2048, 1, 1); node.onaudioprocess = hear; src.connect(node); node.connect(mute); mute.connect(ctx.destination);
    return true;
  }).catch((e) => { diag('ear open FAILED ' + (e?.name || '') + ' ' + String(e?.message || e).slice(0, 80)); return false; }));
  function hear(e) {
    if (!on || busy) return;
    const d = new Float32Array(e.inputBuffer.getChannelData(0)); let q = 0; for (let i = 0; i < d.length; i++) q += d[i] * d[i];
    const rms = Math.sqrt(q / d.length), now = Date.now(), rate = ctx.sampleRate;
    if (!cap) {
      ring.push(d); ringN += d.length; while (ringN - ring[0].length > rate * 0.8) ringN -= ring.shift().length;
      if (now - since < 300) { floor = Math.min(0.02, Math.max(0.002, floor * 0.7 + rms * 0.3)); return; } // the echo canceller is still settling on the bot's voice: nothing counts yet
      const gate = Math.max(0.012, floor * 3) * strict;
      if (rms > gate) hot += 2; else { hot = Math.max(0, hot - 1); floor = Math.min(0.03, Math.max(0.002, floor * 0.95 + rms * 0.05)); } // the floor follows the room and what is left of the bot's voice, and never climbs out of reach of a voice
      if (hot >= 8) { cap = ring.slice(); capN = ringN; ring = []; ringN = 0; hot = 0; loud = 4; quietAt = 0; diag(`ear voice rms=${rms.toFixed(3)} gate=${gate.toFixed(3)}`); onVoice(); } // about 0.2 s of voice above the floor
      return;
    }
    cap.push(d); capN += d.length;
    if (rms > Math.max(0.009, floor * 2.2)) { quietAt = 0; loud++; } else quietAt ||= now;
    if ((quietAt && now - quietAt > 1000) || capN > rate * 40) finish();
  }
  async function finish() {
    if (!cap || busy) return; busy = true; on = false;
    if (loud * 2048 < ctx.sampleRate * 0.35) { cap = null; capN = 0; busy = false; strict = Math.min(3, strict * 1.25); diag('ear nothing (too short)'); return onNothing(); } // a click, a cough: not sent to be written down
    const rate = ctx.sampleRate, n = capN, pcm = new DataView(new ArrayBuffer(44 + n * 2)), w = (o, t) => { for (let i = 0; i < t.length; i++) pcm.setUint8(o + i, t.charCodeAt(i)); };
    w(0, 'RIFF'); pcm.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); pcm.setUint32(16, 16, true); pcm.setUint16(20, 1, true); pcm.setUint16(22, 1, true); pcm.setUint32(24, rate, true); pcm.setUint32(28, rate * 2, true); pcm.setUint16(32, 2, true); pcm.setUint16(34, 16, true); w(36, 'data'); pcm.setUint32(40, n * 2, true);
    let o = 44; for (const c of cap) for (let i = 0; i < c.length; i++, o += 2) pcm.setInt16(o, Math.max(-1, Math.min(1, c[i])) * 32767, true);
    cap = null; capN = 0;
    let text = '';
    try { const r = await fetch('/api/stt?lang=' + (autoLang() ? 'auto' : lang().slice(0, 2)), { method: 'POST', headers: { 'X-CB': '1' }, body: new Blob([pcm.buffer], { type: 'audio/wav' }) }).then((x) => x.json()); text = String(r.text || '').trim(); } catch {}
    busy = false; if (closed) return;
    diag(text ? `ear text ${text.length} chars, ${(n / rate).toFixed(1)} s` : `ear nothing (no words in ${(n / rate).toFixed(1)} s)`);
    if (text) { strict = 1; onText(text); } else { strict = Math.min(3, strict * 1.5); onNothing(); } // a noise that was not speech: the next one has to be louder
  }
  return {
    // listen from now (the bot starts a sentence); → false when the microphone cannot be opened this way
    start: async () => { if (closed || busy || cap) return true; if (!(await open())) return false; if (ctx.state === 'suspended') ctx.resume().catch(() => {}); if (!on) { on = true; since = Date.now(); hot = 0; ring = []; ringN = 0; } return true; },
    stop: () => { if (!cap && !busy) on = false; },                 // the bot stopped speaking and nobody spoke over it
    drop: () => { on = false; cap = null; capN = 0; hot = 0; },
    get on() { return on; },      // what is being heard is thrown away (mute, a tap)
    finish, get hearing() { return !!cap || busy; },
    close: () => { closed = true; on = false; cap = null; try { stream?.getTracks().forEach((t) => t.stop()); } catch {} try { ctx?.close(); } catch {} },
  };
}

// Live conversation, hands-free: a small bar over the chat. It listens, sends what was said when you stop talking,
// reads the answer aloud sentence by sentence while it is still being written, and listens again by itself. The
// buttons: end the call, mute the microphone, the transcript of this conversation, settings (voice, speed, language).
// Tapping the orb cuts the bot off and gives the turn back to you.
export function voiceMode(bot) {
  if (document.querySelector('.voice')) return toast(T('כבר יש שיחה קולית פתוחה', 'A voice conversation is already open')); // one conversation at a time
  let open = true, muted = false, state = 'idle', heard = '', sentAt = 0, msgId = null, spoken = 0, queue = [], talking = false, replyDone = false, quick = 0, relisten = null;
  let ear = null, held = null, over = false, nowSaying = null; // the open microphone while the bot speaks (makeEar)
  const session = Date.now().toString(36), lines = []; // the transcript of this conversation; the server keeps it in a log of its own
  const log = (role, text) => { text = String(text || '').trim(); if (!text) return; lines.push({ role, text, ts: Date.now() }); post(`/bots/${bot.id}/voice`, { action: 'log', session, role, text: text.slice(0, 4000) }).catch(() => {}); if (view === 'log') drawLog(); };
  // The stage: the lower part of the bot's chat. A caption of what is heard and what is said, the braid of the two
  // voices, the bot's face, and mute / end / type. Away from that chat it is a small bar at the bottom of the window.
  const cap = h('p', { dir: 'auto', class: 'dim' }), capSay = h('small', {}), capBox = h('div', { class: 'cap' }, capSay, cap);
  const braidBox = h('div', { class: 'dbraid' });
  const orb = h('button', { class: 'orb', title: T('לחיצה משתיקה את הבוט', 'Tap to silence the bot'), onclick: () => tap() });
  const cb = (cls, ic, label, f) => h('button', { class: 'cb ' + cls, title: label, 'aria-label': label, onclick: f }, icon(ic, 22), cls.includes('sm') ? null : h('span', { class: 'l' }, label));
  const bMic = cb('', 'mic', T('השתקה', 'Mute'), () => mute(!muted));
  const bHang = cb('end hang', 'hangup', T('ניתוק', 'End'), () => close());
  const bType = cb('', 'kbd', T('להקלדה', 'Type'), () => { slim = !slim; paint(true); if (slim) document.querySelector('#main .composer textarea')?.focus(); });
  const bLog = cb('sm', 'chat', T('תמלול השיחה', 'Transcript'), () => show('log'));
  const bSet = cb('sm', 'gear', T('הגדרות קול', 'Voice settings'), () => show('set'));
  const panel = h('div', { class: 'vpanel', dir: S.lang === 'he' ? 'rtl' : 'ltr', style: { display: 'none' } });
  // the background task of this conversation (server: agent.mjs, "the background task of a voice conversation"): a line
  // that says it is working and that the user can go on talking, with a stop button of its own
  const jobText = h('span', { dir: 'auto' }), bJobStop = h('button', { class: 'jstop', onclick: () => stopTask() }, icon('stop', 14), h('span', {}, T('עצור משימה', 'Stop the task')));
  const jobBar = h('div', { class: 'vjob', role: 'status', style: { display: 'none' } }, h('i', {}), jobText, bJobStop);
  const root = h('div', { class: 'voice stage', dir: S.lang === 'he' ? 'rtl' : 'ltr' }, capBox, jobBar, braidBox, orb, h('div', { class: 'ctl' }, bLog, bMic, bHang, bType, bSet), panel);
  if (/^#[0-9a-f]{6}$/i.test(bot.color || '')) { root.style.setProperty('--fc', bot.color); root.style.setProperty('--fc2', tone(bot.color, 0.45)); }
  let slim = false, docked = false, painted = '';
  const $main = document.getElementById('main'), $app = document.getElementById('app');
  // where the stage sits: in this bot's chat, above the composer; anywhere else (another screen, or a phone whose
  // screen is covered by the bot's computer) it floats as a bar
  function dock() {
    if (!open) return;
    const comp = $main?.querySelector(`.composer[data-bot="${bot.id}"]`);
    const covered = matchMedia('(max-width: 820px)').matches && $app?.classList.contains('with-panel');
    const want = !!comp && !covered && $main.getClientRects().length > 0;
    if (want) { if (root.nextElementSibling !== comp) { comp.before(root); const m = $main.querySelector('.msgs'); if (m) requestAnimationFrame(() => { m.scrollTop = m.scrollHeight; }); } }
    else if (root.parentNode !== document.body) document.body.append(root);
    docked = want; $main?.classList.toggle('voiceon', want); $main?.classList.toggle('slim', want && slim);
    paint(true);
  }
  const watch = new MutationObserver(() => { const comp = $main?.querySelector(`.composer[data-bot="${bot.id}"]`); if ((!!comp && root.nextElementSibling !== comp) || (!comp && docked) || root.parentNode == null) dock(); });
  const onApp = new MutationObserver(() => dock());
  // what the face and the braid show: the conversation's own state, and the bot's when it works or waits for a yes
  const faceState = () => { const bs = S.bots.find((x) => x.id === bot.id)?.status; return state === 'listen' ? (heard ? 'hear' : 'listen') : state === 'speak' ? 'speak' : state === 'muted' ? 'muted' : state === 'think' ? (bs === 'waiting' ? 'wait' : bs && bs !== 'thinking' && bs !== 'writing' ? 'work' : 'think') : 'idle'; };
  function paint(force) {
    const st = faceState(), key = st + '|' + slim + '|' + docked; if (!force && key === painted) return; painted = key;
    const mine = st === 'hear' || st === 'listen' || st === 'muted' || st === 'idle';
    root.className = 'voice stage ' + (mine ? 'you' : 'agent') + (docked ? (slim ? ' slim' : '') : ' float');
    $main?.classList.toggle('slim', docked && slim);
    capSay.replaceChildren(h('i', { class: 'k ' + (st === 'wait' ? 'w' : mine ? 'y' : 'a') }), { listen: T('מקשיב', 'Listening'), hear: T('שומע אותך', 'Hearing you'), think: T('חושב', 'Thinking'), work: T('עובד', 'Working'), speak: ear ? T('עונה · אפשר לדבר בכל רגע', 'Answering · speak any time') : T('עונה · אפשר לקטוע בכל רגע', 'Answering · cut in any time'), wait: T('מחכה לאישור שלך בשיחה', 'Waiting for your approval in the chat'), muted: T('המיקרופון מושתק', 'The microphone is muted'), idle: bot.name }[st]);
    orb.replaceChildren(face(st, 132, { color: bot.color, shape: SHAPES[shapeOf(bot)][1] }));
    const w = Math.max(200, Math.min(420, (root.clientWidth || 420) - 32));
    braidNow.replaceWith(braidNow = braid(st, docked && !slim ? w : 160, docked && !slim ? 86 : 34, { color: bot.color }));
    bType.title = slim ? T('לבמה', 'Stage') : T('להקלדה', 'Type'); bType.querySelector('.l').textContent = bType.title; bType.classList.toggle('on', slim);
  }
  let braidNow = braidBox;
  document.body.append(root); dock(); unlockAudio(); loadVoices();
  if ($main) watch.observe($main, { childList: true }); if ($app) onApp.observe($app, { attributes: true, attributeFilter: ['class'] });
  post(`/bots/${bot.id}/voice`, { action: 'start' }).catch(() => {}); // warm the bot up while the user starts talking
  const HINT = { listen: T('אפשר לדבר', 'Go ahead, I am listening'), think: T('רגע…', 'One moment…'), idle: '', muted: T('לחיצה על המיקרופון מחזירה אותו', 'Press the microphone to turn it back on') };
  const set = (s) => { state = s; if (s !== 'speak' && !(s === 'listen' && heard)) cap.textContent = HINT[s] || ''; cap.classList.toggle('dim', s !== 'speak' && !(s === 'listen' && heard)); paint(); };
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
    else if (state === 'listen') { if (over) ear.finish(); else finish(); }
    else if (muted) mute(false);
    else startListen();
  }
  function mute(on) {
    muted = on; bMic.classList.toggle('off', on); bMic.title = on ? T('בטל השתקה', 'Unmute') : T('השתקה', 'Mute'); bMic.setAttribute('aria-label', bMic.title); bMic.replaceChildren(icon(on ? 'micoff' : 'mic', 22), h('span', { class: 'l' }, bMic.title));
    clearTimeout(relisten);
    if (on) { ear?.drop(); if (over) { over = false; held = null; heard = ''; set('muted'); } else if (state === 'listen') { heard = ''; stopDictation(); set('muted'); } else if (state === 'idle') set('muted'); }
    else if (state === 'muted' || state === 'idle') startListen();
  }
  // talking over the bot: its voice stops at once, what was said is written down and sent as the next message; a noise
  // that turns out not to be speech lets the bot go on from the sentence it was in
  const dbg = (ev) => { try { window.__voiceDbg?.push({ t: Date.now(), state, ev }); } catch {} };
  const diag = (text) => { dbg(text); post(`/bots/${bot.id}/voice`, { action: 'diag', session, text: String(text).slice(0, 200) }).catch(() => {}); }; // one line in the server's journal: which path this app took (no words of the conversation)
  let overFrom = '', missed = null, earWarned = false;
  const earOn = () => { if (!ear || muted) return; ear.start().then((okk) => { if (!okk && !earWarned) { earWarned = true; toast(T('המיקרופון לא נפתח להקשבה רציפה: בזמן שהבוט חושב או מדבר הוא לא ישמע אותך כאן.', 'The microphone could not be opened for continuous listening: while the bot thinks or speaks it will not hear you here.'), 7000); } }); };
  ear = earPossible() ? makeEar({ diag,
    onVoice: () => { if (!open || muted || (state !== 'speak' && state !== 'think')) return ear.drop();
      overFrom = state; dbg('over:' + state);
      held = state === 'speak' ? [...(nowSaying ? [nowSaying] : []), ...queue] : null; if (state === 'speak') { queue = []; talking = false; cancelSpeak = null; stopSpeak(); }
      over = true; missed = null; heard = '…'; set('listen'); cap.textContent = T('שומע אותך…', 'Hearing you…'); cap.classList.remove('dim'); },
    // what was said over the bot is the next message; the turn it was said over (still thinking, or still writing) ends
    onText: (t) => { if (!open || !over) return; over = false; held = null; missed = null; dbg('text:' + overFrom); if (!replyDone) post(`/bots/${bot.id}/stop?lane=chat`).catch(() => {}); heard = t; cap.textContent = t; sendIt(overFrom); },
    onNothing: () => { if (!open || !over) return; over = false; heard = ''; dbg('nothing:' + overFrom);
      if (overFrom === 'think') { set('think'); earOn(); const m = missed; missed = null; if (m) onStream({ detail: { botId: bot.id, message: m } }); return; } // the answer that came meanwhile is taken up
      queue = [...(held || []), ...queue]; held = null; if (queue.length) pump(); else if (muted) set('muted'); else startListen(); },
  }) : null;
  diag(`open sr=${!!SR} native=${useNativeSpeech()} rec=${!!(navigator.mediaDevices?.getUserMedia && window.MediaRecorder)} ear=${!!ear} ua=${navigator.userAgent.replace(/[^\x20-\x7e]/g, '').slice(-90)}`);
  function interrupt() {
    ear?.drop(); over = false; held = null; missed = null;
    queue = []; talking = false; cancelSpeak = null; stopSpeak();
    if (!replyDone && msgId) post(`/bots/${bot.id}/stop?lane=chat`).catch(() => {}); // the spoken turn only: a background task goes on
    msgId = null; sentAt = 0;
  }
  // nothing was heard: it keeps listening by itself (a microphone that fails at once, three times, stops the loop)
  function again(t0) {
    if (!open) return; if (muted) return set('muted');
    quick = Date.now() - t0 < 700 ? quick + 1 : 0;
    if (quick >= 3) { quick = 0; set('idle'); cap.textContent = T('המיקרופון לא זמין. לחיצה על הדמות מנסה שוב.', 'The microphone is not available. Tap the face to try again.'); return; }
    set('idle'); relisten = setTimeout(() => { if (open && !muted && state === 'idle') startListen(); }, 250);
  }
  function startListen() {
    if (!open || muted) return; ear?.stop(); heard = ''; set('listen');
    let timer = null; const t0 = Date.now();
    listen({ continuous: false, onText: (t) => { if (t !== '…') heard = t; if (t) { cap.textContent = t; cap.classList.remove('dim'); paint(); } clearTimeout(timer); if (SR || useNativeSpeech()) timer = setTimeout(finish, 1000); }, onEnd: () => { clearTimeout(timer); if (open && state === 'listen') (heard.trim() ? sendIt() : again(t0)); } });
  }
  function finish() { if (state !== 'listen') return; stopDictation(); if (!active) (heard.trim() ? sendIt() : again(0)); }
  async function sendIt(overWhat) { // overWhat: 'think' | 'speak' when this was said over the bot (the turn it was said over was just stopped)
    const text = heard.trim(); heard = ''; if (!text || state === 'think') return;
    if (jobNow()?.state === 'running' && /^(עצור|תעצור|עצרי|תעצרי|עצור את המשימה|תעצור את המשימה|stop|stop it|stop the task)[\s.!]*$/i.test(text)) { log('user', text); stopTask(); return; } // "stop" needs no model
    set('think'); cap.textContent = text; cap.classList.remove('dim'); log('user', text); dbg('send');
    earOn(); // the microphone stays open while the bot thinks
    msgId = null; spoken = 0; queue = []; replyDone = false; sentAt = Date.now() - 1500;
    try { await post(`/bots/${bot.id}/messages`, { text, voice: true, ...(overWhat === 'think' || overWhat === 'speak' ? { over: overWhat } : {}) }); } catch (e) { toast(e.message); again(0); }
  }
  function pump() {
    if (!open || talking) return;
    const next = queue.shift();
    if (next == null) { if (replyDone && state !== 'listen') { if (muted) set('muted'); else startListen(); } return; }
    talking = true; set('speak'); cap.textContent = cleanSpeech(next.text); cap.classList.remove('dim');
    const tok = {}; cancelSpeak = tok; nowSaying = next; dbg('say'); Promise.resolve(next.audio).then((b) => dbg(b ? 'audio ' + b.duration.toFixed(1) + ' s' : 'no audio (device voice)'));
    earOn(); // the microphone stays open while the bot speaks
    speak(next.text, () => { if (cancelSpeak !== tok) return; dbg('said'); talking = false; nowSaying = null; if (open && state === 'speak') pump(); }, next.audio);
  }
  // Streams of the assistant message: speak every finished sentence as soon as it exists.
  const onStream = (e) => {
    const m = e.detail.message;
    if (open && e.detail.botId === bot.id) paint();
    if (!open || e.detail.botId !== bot.id || m.meta?.job || !sentAt || m.ts < sentAt || (msgId && m.id !== msgId)) return;
    if (over && overFrom === 'think' && !msgId) { missed = m; return; } // the user is speaking over the thinking: the answer waits for what they said // (the background task's own message is not the spoken reply)
    if (!msgId) { if (state !== 'think') return; msgId = m.id; }
    const text = (Array.isArray(m.blocks) ? m.blocks : []).filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text).join('\n');
    const fin = m.status !== 'streaming';
    let rest = text.slice(spoken);
    for (;;) { const k = rest.search(/[.!?…:\n](\s|$)/); if (k < 0 || (k < 12 && !fin)) break; const piece = rest.slice(0, k + 1); if (cleanSpeech(piece)) queue.push({ text: piece, audio: prepare(piece) }); spoken += k + 1; rest = rest.slice(k + 1); }
    if (fin) { if (cleanSpeech(rest)) queue.push({ text: rest, audio: prepare(rest) }); spoken = text.length; if (!replyDone) log('bot', cleanSpeech(text)); replyDone = true; if (m.status === 'error') toast(m.error || T('שגיאה', 'Error')); }
    pump();
  };
  window.addEventListener('cb-stream', onStream);
  // ---- the background task: shown, stopped, and spoken about only in a quiet moment
  const jobNow = () => S.bots.find((x) => x.id === bot.id)?.job || null;
  let jobId = null, jobEnded = false, toldWait = false, progN = 0, progAt = 0;
  const quiet = () => open && !talking && !queue.length && !over && (state === 'idle' || state === 'muted' || (state === 'listen' && !heard));
  // the app's own words (no model): said when nobody is speaking, then it listens again
  function sayNow(text) {
    if (state === 'listen') stopDictation();
    clearTimeout(relisten); msgId = null; sentAt = 0; replyDone = true; queue.push({ text, audio: prepare(text) }); log('bot', cleanSpeech(text)); pump();
  }
  function stopTask() {
    post(`/bots/${bot.id}/job`, { action: 'stop' }).catch((e) => toast(e.message));
    jobEnded = true; if (state === 'listen') stopDictation(); set('idle'); sayNow(T('עצרתי את המשימה.', 'I stopped the task.'));
  }
  function jobWatch() {
    if (!open) return; const j = jobNow(), on = j?.state === 'running';
    jobBar.style.display = on ? '' : 'none';
    if (on) { jobText.textContent = (j.waiting ? T('מחכה לאישור שלך בכרטיס בצ\'אט', 'Waiting for your approval on the card in the chat') : T('עובד ברקע', 'Working in the background')) + ' · ' + j.title + ' · ' + T('אפשר לדבר', 'you can keep talking'); jobBar.classList.toggle('w', !!j.waiting); }
    if (!j) return;
    if (on) {
      if (jobId !== j.id || jobEnded) { jobId = j.id; jobEnded = false; toldWait = false; progN = 0; progAt = Date.now() + 30000; }
      if (!j.waiting) toldWait = false;
      if (!quiet()) return;
      if (j.waiting && !toldWait) { toldWait = true; progAt = Date.now() + 30000 * 2 ** progN; sayNow(T('אני מחכה לאישור שלך בכרטיס בצ\'אט. אפשר להמשיך לדבר בינתיים.', 'I am waiting for your approval on the card in the chat. You can keep talking meanwhile.')); }
      else if (!j.waiting && Date.now() >= progAt) { progN++; progAt = Date.now() + 30000 * 2 ** progN; const what = String(statusText(j.status) || '').replace(/[….]+$/, ''); sayNow(T('עדיין עובד על זה', 'Still working on it') + (what ? ': ' + what + '.' : '.')); } // every 30 s, 1, 2, 4… minutes
    } else if (jobId === j.id && !jobEnded && quiet()) {
      jobEnded = true;
      if (j.state === 'done') sayNow(j.say || T('המשימה הסתיימה. התוצאה בצ\'אט.', 'The task is finished. The result is in the chat.'));
      else if (j.state === 'error') sayNow(T('לא הצלחתי לסיים את המשימה. הפרטים בצ\'אט.', 'I could not finish the task. The details are in the chat.'));
    }
  }
  const onJob = (e) => { if (e.detail.botId === bot.id) jobWatch(); };
  window.addEventListener('cb-job', onJob); const jobTimer = setInterval(jobWatch, 800); jobWatch();
  function close() { open = false; clearTimeout(relisten); clearInterval(jobTimer); window.removeEventListener('cb-job', onJob); ear?.close(); try { sample?.stop(); } catch {} interrupt(); if (active) stopDictation(); window.removeEventListener('cb-stream', onStream); watch.disconnect(); onApp.disconnect(); root.remove(); $main?.classList.remove('voiceon', 'slim'); post(`/bots/${bot.id}/voice`, { action: 'end', session }).catch(() => {}); }
  if (!speechSupported()) { set('idle'); cap.textContent = T('זיהוי דיבור לא נתמך כאן. באנדרואיד השתמש באפליקציית WitBox; במחשב — Chrome או Edge.', 'Speech recognition is not supported here.'); }
  else startListen();
}
