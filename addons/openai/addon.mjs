// WitBox add-on: OpenAI.
// Two ways to connect an OpenAI account:
//   · an API key (billed per use by OpenAI)  → bots on GPT models, image generation, speech, consulting GPT
//   · a ChatGPT subscription, through the Codex CLI signed in on this server → consulting GPT only
// Nothing here runs unless the add-on is switched on in Settings → Add-ons.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { startProxy } from './proxy.mjs';

let proxy = null;
const conn = (ctx) => ({ base: String(ctx.settings.baseUrl || 'https://api.openai.com/v1').replace(/\/+$/, ''), key: ctx.secret('apiKey') });
const list = (s) => String(s || '').split(/[,\s]+/).map((x) => x.trim()).filter(Boolean);

async function oai(ctx, p, { method = 'POST', json, form, raw, timeout = 180000 } = {}) {
  const { base, key } = conn(ctx);
  if (!key) throw new Error('No OpenAI API key is set. The user sets it in Settings → Add-ons → OpenAI.');
  const r = await fetch(base + p, { method, headers: { authorization: 'Bearer ' + key, ...(json ? { 'content-type': 'application/json' } : {}) }, body: json ? JSON.stringify(json) : form, signal: AbortSignal.timeout(timeout) });
  if (!r.ok) { let m = ''; try { const j = await r.json(); m = j.error?.message || JSON.stringify(j).slice(0, 300); } catch {} throw new Error(`OpenAI ${r.status}: ${m || r.statusText}`); }
  return raw ? Buffer.from(await r.arrayBuffer()) : r.json();
}

// ---- ChatGPT subscription through the Codex CLI ------------------------------
const codexBin = () => { for (const d of [...String(process.env.PATH || '').split(':'), path.join(os.homedir(), '.local/bin'), '/usr/local/bin']) { const f = path.join(d, 'codex'); try { fs.accessSync(f, fs.constants.X_OK); return f; } catch {} } return null; };
let codexCache = { t: 0, v: null };
function codexStatus(force) {
  if (!force && codexCache.v && Date.now() - codexCache.t < 20000) return Promise.resolve(codexCache.v);
  const bin = codexBin();
  if (!bin) return Promise.resolve((codexCache = { t: Date.now(), v: { installed: false, loggedIn: false } }).v);
  return new Promise((resolve) => execFile(bin, ['login', 'status'], { timeout: 10000 }, (err, out, errOut) => {
    const t = String(out || '') + String(errOut || '');
    resolve((codexCache = { t: Date.now(), v: { installed: true, loggedIn: /logged in/i.test(t) && !/not logged in/i.test(t), chatgpt: /chatgpt/i.test(t) } }).v);
  }));
}
// One question, one answer. Codex runs with every tool that could touch this server switched off.
function codexAsk(prompt, model, signal) {
  const bin = codexBin(); if (!bin) return Promise.reject(new Error('The Codex CLI is not installed on the server.'));
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'witbox-gpt-'));
  const off = ['shell_tool', 'unified_exec', 'code_mode_host', 'view_image', 'plugins', 'apps', 'multi_agent', 'memories', 'goals', 'hooks', 'image_generation'].flatMap((f) => ['--disable', f]);
  const args = ['exec', '--json', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules', '-s', 'read-only', ...off, '-C', cwd, ...(model ? ['-m', model] : []), '-'];
  return new Promise((resolve, reject) => {
    const p = spawn(bin, args, { cwd, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '', err = ''; const timer = setTimeout(() => p.kill('SIGKILL'), 10 * 60000);
    signal?.addEventListener('abort', () => p.kill('SIGKILL'));
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err = (err + d).slice(-2000)));
    p.on('error', reject);
    p.on('close', () => {
      clearTimeout(timer); fs.rmSync(cwd, { recursive: true, force: true });
      let text = '', fail = '';
      for (const l of out.split('\n')) { let j; try { j = JSON.parse(l); } catch { continue; } if (j.type === 'item.completed' && j.item?.type === 'agent_message') text = j.item.text || text; if (j.type === 'turn.failed' || j.type === 'error') fail = j.error?.message || j.message || fail; }
      if (text) resolve(text); else reject(new Error('ChatGPT (Codex) gave no answer' + (fail ? ': ' + fail : err.trim() ? ': ' + err.trim().split('\n').pop().slice(0, 300) : '')));
    });
    p.stdin.end(prompt);
  });
}
let loginProc = null;
async function codexLogin(ctx) {
  const he = ctx.language() === 'he';
  const bin = codexBin();
  if (!bin) return { text: he ? 'ה-Codex CLI של OpenAI לא מותקן בשרת. מתקינים אותו בשרת (npm i -g @openai/codex) ואז חוזרים לכאן.' : 'The OpenAI Codex CLI is not installed on the server. Install it there (npm i -g @openai/codex) and come back.' };
  // Starting a new sign-in erases the current one at once, so never start it while a sign-in exists.
  if ((await codexStatus(true)).loggedIn) return { title: he ? 'כבר מחובר' : 'Already signed in', text: he ? 'Codex בשרת כבר מחובר לחשבון ChatGPT, ואין צורך להתחבר שוב. כדי להחליף חשבון מריצים בשרת codex logout ואז חוזרים לכאן.' : 'Codex on the server is already signed in to ChatGPT; there is nothing to do. To switch accounts run codex logout on the server and come back.' };
  try { loginProc?.kill(); } catch {}
  return new Promise((resolve) => {
    const p = (loginProc = spawn(bin, ['login', '--device-auth'], { stdio: ['ignore', 'pipe', 'pipe'] }));
    let buf = '', done = false;
    const finish = (v) => { if (!done) { done = true; resolve(v); } };
    const feed = (d) => {
      buf += String(d).replace(/\x1b\[[0-9;]*m/g, '');
      const url = (buf.match(/https:\/\/\S+/) || [])[0], code = (buf.match(/\b[A-Z0-9]{4}-[A-Z0-9]{4,6}\b/) || [])[0];
      if (url && code) finish({ title: he ? 'התחברות עם מנוי ChatGPT' : 'Sign in with ChatGPT', text: he ? 'פותחים את הקישור בכל מכשיר, מתחברים לחשבון ChatGPT ומזינים את הקוד. הקוד תקף ל-15 דקות. אחר כך לוחצים כאן על "בדיקת חיבור".' : 'Open the link on any device, sign in to ChatGPT and enter the code. It is valid for 15 minutes. Then press "Test connection" here.', url, code });
    };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    p.on('close', () => { codexCache.t = 0; finish({ text: (he ? 'ההתחברות לא התחילה: ' : 'Sign-in did not start: ') + buf.trim().split('\n').pop().slice(0, 200) }); });
    p.on('error', (e) => finish({ text: String(e.message) }));
    setTimeout(() => { try { p.kill(); } catch {} }, 16 * 60000);
    setTimeout(() => finish({ text: he ? 'אין תשובה מ-Codex.' : 'No answer from Codex.' }), 20000);
  });
}

// ---- helpers for the tools -----------------------------------------------------
const chatModels = (ctx) => list(ctx.settings.chatModels);
const pickChat = (ids) => ids.filter((id) => /^(gpt-\d|o\d)/.test(id) && !/(audio|realtime|image|tts|transcribe|search|embedding|moderation|instruct|codex)/.test(id)).sort().reverse();
const slug = (s, fallback) => String(s || fallback).replace(/[^\p{L}\p{N}_-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40) || fallback;
const viaFor = async (ctx) => {
  const want = ctx.settings.consultVia || 'auto', key = !!ctx.secret('apiKey');
  if (want === 'key') return 'key';
  if (want === 'codex') return 'codex';
  return key ? 'key' : (await codexStatus()).loggedIn ? 'codex' : 'none';
};

export default {
  id: 'openai',
  version: '1.0.0',
  icon: 'spark',
  name: 'OpenAI',
  nameEn: 'OpenAI',
  description: 'חיבור חשבון OpenAI: בוטים על מודלי GPT, יצירת תמונות, הקראה ותמלול, והתייעצות עם GPT.',
  descriptionEn: 'Connect an OpenAI account: bots on GPT models, image generation, speech and transcription, and consulting GPT.',

  groups: [
    { id: 'conn', title: 'חיבור', titleEn: 'Connection' },
    { id: 'bots', title: 'בוטים על מודלי GPT', titleEn: 'Bots on GPT models' },
    { id: 'tools', title: 'כלים לכל הבוטים', titleEn: 'Tools for all bots' },
  ],
  fields: [
    { key: 'apiKey', type: 'secret', group: 'conn', label: 'מפתח API', labelEn: 'API key', hint: 'יוצרים מפתח ב-platform.openai.com ← API keys. נשמר מוצפן בשרת ולא מוצג שוב. החיוב לפי שימוש, בחשבון ה-OpenAI שלך.', hintEn: 'Create one at platform.openai.com → API keys. Stored encrypted on the server and never shown again. Billed per use on your OpenAI account.' },
    { key: 'baseUrl', type: 'text', group: 'conn', advanced: true, default: 'https://api.openai.com/v1', label: 'כתובת ה-API', labelEn: 'API address', hint: 'משנים רק לספק אחר שתואם ל-OpenAI.', hintEn: 'Change only for another OpenAI-compatible provider.' },
    { key: 'bots', type: 'toggle', group: 'bots', default: true, needs: 'apiKey', label: 'הצעת מודלי GPT לבוטים', labelEn: 'Offer GPT models to bots', hint: 'המודלים מופיעים בהגדרות כל בוט, בבחירת מודל ידנית. הבוט שומר על כל היכולות שלו: המחשב, הכלים, הזיכרון והאישורים. קונקטורים של Claude וחיפוש רשת מובנה לא זמינים למודלים האלה.', hintEn: 'The models appear in each bot\'s settings under manual model. The bot keeps its computer, tools, memory and approvals. Claude connectors and built-in web search are not available on these models.' },
    { key: 'chatModels', type: 'text', group: 'bots', default: '', label: 'מודלים', labelEn: 'Models', hint: 'מזהי מודלים מופרדים בפסיק. "בדיקת חיבור" ממלאת את הרשימה מהחשבון שלך אם היא ריקה.', hintEn: 'Model ids, comma separated. "Test connection" fills the list from your account when it is empty.' },
    { key: 'images', type: 'toggle', group: 'tools', default: true, needs: 'apiKey', label: 'יצירת תמונות', labelEn: 'Image generation', hint: 'בוט יכול ליצור תמונה מתיאור או לערוך תמונה קיימת, ולשלוח אותה בצ׳אט.', hintEn: 'A bot can create an image from a description or edit an existing one, and send it in chat.' },
    { key: 'imageModel', type: 'text', group: 'tools', advanced: true, default: 'gpt-image-1', label: 'מודל תמונות', labelEn: 'Image model' },
    { key: 'speech', type: 'toggle', group: 'tools', default: true, needs: 'apiKey', label: 'הקראה ותמלול של קבצים', labelEn: 'Speech and transcription of files', hint: 'בוט יכול להפוך טקסט לקובץ קול ולתמלל הקלטה ששלחת.', hintEn: 'A bot can turn text into an audio file and transcribe a recording you sent.' },
    { key: 'voiceChat', type: 'toggle', group: 'tools', default: false, needs: 'apiKey', label: 'שיחת קול דרך OpenAI', labelEn: 'Voice chat through OpenAI', hint: 'ההקראה בשיחת קול (והתמלול, באפליקציות בלי זיהוי דיבור מובנה) עוברים ל-OpenAI במקום למנועים שרצים בשרת. הקול שלך נשלח ל-OpenAI.', hintEn: 'Speech in voice chat (and transcription, in apps without built-in recognition) goes to OpenAI instead of the engines on the server. Your voice is sent to OpenAI.' },
    { key: 'ttsModel', type: 'text', group: 'tools', advanced: true, default: 'gpt-4o-mini-tts', label: 'מודל הקראה', labelEn: 'Speech model' },
    { key: 'ttsVoice', type: 'text', group: 'tools', advanced: true, default: 'alloy', label: 'קול', labelEn: 'Voice' },
    { key: 'sttModel', type: 'text', group: 'tools', advanced: true, default: 'gpt-4o-transcribe', label: 'מודל תמלול', labelEn: 'Transcription model' },
    { key: 'consult', type: 'toggle', group: 'tools', default: true, label: 'התייעצות עם GPT', labelEn: 'Consulting GPT', hint: 'בוט שרץ על Claude יכול לבקש מ-GPT דעה שנייה. עובד עם מפתח API או עם מנוי ChatGPT.', hintEn: 'A bot running on Claude can ask GPT for a second opinion. Works with an API key or a ChatGPT subscription.' },
    { key: 'consultVia', type: 'select', group: 'tools', default: 'auto', label: 'התייעצות דרך', labelEn: 'Consult through', options: [['auto', 'אוטומטי: מפתח API אם יש, אחרת המנוי', 'Automatic: the API key if set, otherwise the subscription'], ['key', 'מפתח API', 'API key'], ['codex', 'מנוי ChatGPT', 'ChatGPT subscription']] },
    { key: 'consultModel', type: 'text', group: 'tools', advanced: true, default: '', label: 'מודל להתייעצות', labelEn: 'Consulting model', hint: 'ריק: המודל הראשון ברשימה, או ברירת המחדל של המנוי.', hintEn: 'Empty: the first model in the list, or the subscription default.' },
  ],

  async init(ctx) {
    proxy = await startProxy(() => ({ baseUrl: conn(ctx).base, apiKey: ctx.enabled ? conn(ctx).key : '', fallbackModel: chatModels(ctx)[0] || '' }));
  },

  async status(ctx) {
    const he = ctx.language() === 'he', cx = await codexStatus();
    return { lines: [
      { ok: ctx.hasSecret('apiKey'), label: he ? 'מפתח API' : 'API key', text: ctx.hasSecret('apiKey') ? (he ? 'מוגדר: בוטים, תמונות, קול והתייעצות' : 'set: bots, images, speech and consulting') : (he ? 'לא מוגדר' : 'not set') },
      { ok: cx.loggedIn, label: he ? 'מנוי ChatGPT' : 'ChatGPT subscription', text: !cx.installed ? (he ? 'Codex לא מותקן בשרת' : 'Codex is not installed on the server') : cx.loggedIn ? (he ? 'מחובר: התייעצות בלבד' : 'signed in: consulting only') : (he ? 'לא מחובר' : 'not signed in') },
    ] };
  },

  actions: [
    { name: 'test', label: 'בדיקת חיבור', labelEn: 'Test connection', async run(ctx) {
      const he = ctx.language() === 'he', out = [];
      if (ctx.hasSecret('apiKey')) {
        try {
          const ids = ((await oai(ctx, '/models', { method: 'GET', timeout: 15000 })).data || []).map((m) => m.id);
          out.push((he ? 'מפתח API: תקין, ' : 'API key: works, ') + ids.length + (he ? ' מודלים בחשבון.' : ' models on the account.'));
          const s = ctx.settings, fix = {};
          if (!chatModels(ctx).length) { const c = pickChat(ids).slice(0, 6); if (c.length) fix.chatModels = c.join(', '); }
          else { const miss = chatModels(ctx).filter((m) => !ids.includes(m)); if (miss.length) out.push((he ? 'לא נמצאו בחשבון: ' : 'Not on the account: ') + miss.join(', ')); }
          const swap = (k, re) => { if (!ids.includes(s[k])) { const alt = ids.filter((id) => re.test(id)).sort().reverse()[0]; if (alt) fix[k] = alt; } };
          swap('imageModel', /image/); swap('ttsModel', /tts/); swap('sttModel', /transcribe|whisper/);
          if (Object.keys(fix).length) { ctx.setSettings(fix); out.push((he ? 'עודכן לפי החשבון: ' : 'Updated from the account: ') + Object.entries(fix).map(([k, v]) => `${k} = ${v}`).join(' · ')); }
        } catch (e) { out.push((he ? 'מפתח API: נכשל. ' : 'API key: failed. ') + e.message); }
      } else out.push(he ? 'מפתח API: לא מוגדר.' : 'API key: not set.');
      const cx = await codexStatus(true);
      out.push((he ? 'מנוי ChatGPT: ' : 'ChatGPT subscription: ') + (!cx.installed ? (he ? 'Codex לא מותקן בשרת.' : 'Codex is not installed on the server.') : cx.loggedIn ? (he ? 'מחובר.' : 'signed in.') : (he ? 'לא מחובר.' : 'not signed in.')));
      return { title: he ? 'בדיקת חיבור' : 'Connection test', text: out.join('\n') };
    } },
    { name: 'codexLogin', label: 'התחברות עם מנוי ChatGPT', labelEn: 'Sign in with ChatGPT', run: (ctx) => codexLogin(ctx) },
  ],

  models(ctx) {
    if (!ctx.settings.bots || !ctx.hasSecret('apiKey')) return [];
    return chatModels(ctx).map((id) => ({ id, name: id.replace(/^gpt-/, 'GPT-'), note: 'OpenAI, בחיוב לפי שימוש', noteEn: 'OpenAI, billed per use', tier: 0 }));
  },
  provider(ctx, model) {
    if (!ctx.settings.bots || !ctx.hasSecret('apiKey')) throw new Error('GPT models for bots are switched off or the OpenAI API key is missing (Settings → Add-ons → OpenAI).');
    return { model, engineName: 'OpenAI ' + model, dropTools: ['WebSearch'],
      env: { ANTHROPIC_BASE_URL: `http://127.0.0.1:${proxy.port}`, ANTHROPIC_AUTH_TOKEN: proxy.token, ANTHROPIC_API_KEY: '', ANTHROPIC_SMALL_FAST_MODEL: model, ANTHROPIC_DEFAULT_HAIKU_MODEL: model, CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_TELEMETRY: '1' } };
  },

  voice(ctx) {
    if (!ctx.settings.voiceChat || !ctx.hasSecret('apiKey')) return null;
    return {
      tts: async (text) => ({ type: 'audio/mpeg', buf: await oai(ctx, '/audio/speech', { json: { model: ctx.settings.ttsModel, voice: ctx.settings.ttsVoice || 'alloy', input: text, response_format: 'mp3' }, raw: true, timeout: 60000 }) }),
      stt: async (buf, lang) => { const f = new FormData(); f.append('file', new Blob([buf]), 'speech.webm'); f.append('model', ctx.settings.sttModel); if (lang) f.append('language', lang); return String((await oai(ctx, '/audio/transcriptions', { form: f, timeout: 120000 })).text || '').trim(); },
    };
  },

  prompt(ctx) {
    const s = ctx.settings, key = ctx.hasSecret('apiKey'), l = [];
    if (s.images && key) l.push('- mcp__bot__gpt_image creates an image from a description (or edits images from your workspace) and shows it to the user in chat. Use it when the user asks for a picture, illustration, logo, mock-up or an edit of a photo. Write a detailed prompt; say the text that must appear in the image exactly.');
    if (s.speech && key) l.push('- mcp__bot__gpt_speech turns text into a spoken audio file and sends it to the user; mcp__bot__gpt_transcribe turns an audio or video recording in your workspace into text.');
    if (s.consult) l.push('- mcp__bot__ask_gpt asks an OpenAI GPT model one self-contained question and returns its answer. Use it for a second opinion on a hard decision, to cross-check an important fact or calculation, or when the user asks what GPT / ChatGPT thinks. It knows nothing about this conversation: put everything it needs into the question. Say in your reply that the opinion came from GPT.');
    return l.length ? '# OpenAI add-on\nThe user connected their OpenAI account. It costs them money or quota, so use it when it adds something, not by reflex.\n' + l.join('\n') + '\n' : '';
  },

  tools(ctx, turn, kit) {
    const { tool, z, txt, errOut, safe } = kit, s = ctx.settings, key = ctx.hasSecret('apiKey'), out = [];
    const deliver = (buf, name, caption) => { const dir = path.join(kit.botDir, 'files'); fs.mkdirSync(dir, { recursive: true }); const file = path.join(dir, name); fs.writeFileSync(file, buf); kit.pushBlock({ type: 'file', name, path: 'files/' + name, size: buf.length, caption }); return 'files/' + name; };

    if (s.images && key) out.push(tool('gpt_image', 'Create an image with OpenAI and show it to the user in chat (it is also saved in ./files). prompt: a full description of the picture. images: optional paths of images in your workspace to edit or use as reference. size: auto | 1024x1024 | 1536x1024 (landscape) | 1024x1536 (portrait). quality: auto | low | medium | high. name: short file name without extension.',
      { prompt: z.string(), images: z.array(z.string()).optional(), size: z.enum(['auto', '1024x1024', '1536x1024', '1024x1536']).optional(), quality: z.enum(['auto', 'low', 'medium', 'high']).optional(), name: z.string().optional() },
      safe(async (a) => {
        kit.setStatus('working');
        const model = s.imageModel, opt = { ...(a.size && a.size !== 'auto' ? { size: a.size } : {}), ...(a.quality && a.quality !== 'auto' ? { quality: a.quality } : {}) };
        let j;
        if (a.images?.length) {
          const f = new FormData(); f.append('model', model); f.append('prompt', a.prompt); for (const [k, v] of Object.entries(opt)) f.append(k, v);
          for (const p of a.images.slice(0, 8)) { const file = kit.botFile(p); const b = fs.readFileSync(file); if (b.length > 25e6) return errOut('image too large: ' + p); const ext = path.extname(file).slice(1).toLowerCase(); f.append(a.images.length > 1 ? 'image[]' : 'image', new Blob([b], { type: 'image/' + (ext === 'jpg' ? 'jpeg' : ext || 'png') }), path.basename(file)); }
          j = await oai(ctx, '/images/edits', { form: f, timeout: 300000 });
        } else j = await oai(ctx, '/images/generations', { json: { model, prompt: a.prompt, n: 1, ...opt }, timeout: 300000 });
        const d = j.data?.[0]; if (!d) return errOut('OpenAI returned no image');
        const buf = d.b64_json ? Buffer.from(d.b64_json, 'base64') : Buffer.from(await (await fetch(d.url, { signal: AbortSignal.timeout(60000) })).arrayBuffer());
        const rel = deliver(buf, `${slug(a.name, 'image')}-${kit.uid(4)}.png`);
        return txt(`The image was created and is already shown to the user in chat. It is saved at ./${rel} (you can Read it to look at it, or pass it back in "images" to change it). Do not send it again.`);
      })));

    if (s.speech && key) {
      out.push(tool('gpt_speech', 'Turn text into speech with OpenAI: creates an MP3 and sends it to the user in chat. text: up to about 4000 characters. voice: optional voice name. instructions: optional, how it should sound (tone, pace, accent).',
        { text: z.string(), voice: z.string().optional(), instructions: z.string().optional(), name: z.string().optional() },
        safe(async (a) => {
          if (!a.text.trim()) return errOut('empty text');
          const buf = await oai(ctx, '/audio/speech', { json: { model: s.ttsModel, voice: a.voice || s.ttsVoice || 'alloy', input: a.text.slice(0, 4096), response_format: 'mp3', ...(a.instructions ? { instructions: a.instructions } : {}) }, raw: true });
          const rel = deliver(buf, `${slug(a.name, 'speech')}-${kit.uid(4)}.mp3`);
          return txt(`The audio file was sent to the user in chat (saved at ./${rel}).`);
        })));
      out.push(tool('gpt_transcribe', 'Transcribe an audio or video recording from your workspace with OpenAI (mp3, m4a, wav, ogg, webm, mp4; up to 25 MB). language: optional two-letter code such as "he" or "en".',
        { path: z.string(), language: z.string().optional() },
        safe(async (a) => {
          const file = kit.botFile(a.path), b = fs.readFileSync(file);
          if (b.length > 25e6) return errOut('The file is larger than 25 MB. Cut or compress it on your computer first (ffmpeg -i in -ac 1 -b:a 32k out.mp3).');
          const f = new FormData(); f.append('file', new Blob([b]), path.basename(file)); f.append('model', s.sttModel); if (a.language) f.append('language', a.language.slice(0, 2));
          return txt(String((await oai(ctx, '/audio/transcriptions', { form: f, timeout: 600000 })).text || '').trim() || '(no speech was recognised)');
        })));
    }

    if (s.consult) out.push(tool('ask_gpt', 'Ask an OpenAI GPT model one question and get its answer (a second opinion). It does not see this conversation or your files: the question must contain everything needed.',
      { question: z.string() },
      safe(async ({ question }) => {
        const via = await viaFor(ctx);
        if (via === 'none') return errOut('OpenAI is not connected: the user needs to set an API key or sign in with ChatGPT in Settings → Add-ons → OpenAI.');
        kit.setStatus('working');
        const sys = 'You are being consulted by another AI assistant that works for a user. Answer the question directly and concisely, state your confidence, and point out anything that looks wrong or risky. You cannot use tools or see files.';
        if (via === 'codex') return txt(await codexAsk(sys + '\n\nQuestion:\n' + question.slice(0, 60000), s.consultModel || '', turn.abort?.signal));
        const model = s.consultModel || chatModels(ctx)[0];
        if (!model) return errOut('No GPT model is configured. The user should press "Test connection" in Settings → Add-ons → OpenAI.');
        const j = await oai(ctx, '/chat/completions', { json: { model, messages: [{ role: 'system', content: sys }, { role: 'user', content: question.slice(0, 200000) }] }, timeout: 600000 });
        return txt(j.choices?.[0]?.message?.content || '(empty answer)');
      })));
    return out;
  },
};
