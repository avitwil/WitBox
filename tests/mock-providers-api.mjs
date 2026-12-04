// A tiny stand-in server for working on the web UI of the Providers screens (docs/PROVIDERS_API.md) without the real
// server: it serves web/ and assets/ as they are and keeps everything else in memory.
//   node tests/mock-providers-api.mjs            → http://127.0.0.1:47911
//   MOCK_LANG=en MOCK_CLAUDE=token node tests/mock-providers-api.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = Number(process.env.PORT || 47911);
const now = Date.now();
const uid = () => crypto.randomBytes(3).toString('hex').slice(0, 4);

const CLAUDE_MODELS = [
  { id: 'claude-haiku-5-5', name: 'Haiku 5.5', tier: 1, note: 'מהיר וזול', noteEn: 'fast and cheap' },
  { id: 'claude-sonnet-5-5', name: 'Sonnet 5.5', tier: 2, note: 'מאוזן', noteEn: 'balanced' },
  { id: 'claude-opus-5-5', name: 'Opus 5.5', tier: 3, note: 'חזק', noteEn: 'strong' },
  { id: 'claude-fable-5-2', name: 'Fable 5.2', tier: 4, note: 'הכי חזק, יקר', noteEn: 'strongest, costly' },
];
const NOCLI = (process.env.MOCK_NOCLI ?? 'grok').split(',');
const SUB = (cli, app, v, command, url, login) => ({ cli, app, vendor: { codex: 'OpenAI', grok: 'xAI', agy: 'Google' }[cli], installed: !NOCLI.includes(cli), version: NOCLI.includes(cli) ? null : v, minVersion: v, tooOld: false, installHint: { command, url }, login });
const catalog = [
  { id: 'openai', name: 'OpenAI', kinds: ['apikey', 'subscription'], apiMode: 'responses', baseUrl: 'https://api.openai.com/v1', keyUrl: 'https://platform.openai.com/api-keys', note: { he: 'מודלי GPT. משלמים לפי שימוש.', en: 'GPT models. Pay as you go.' }, subscription: { soon: true } },
  { id: 'google', name: 'Google Gemini', kinds: ['apikey'], apiMode: 'chat', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', keyUrl: 'https://aistudio.google.com/apikey', note: { he: '', en: '' }, subscription: null },
  { id: 'openrouter', name: 'OpenRouter', kinds: ['apikey'], apiMode: 'chat', baseUrl: 'https://openrouter.ai/api/v1', keyUrl: 'https://openrouter.ai/keys', note: { he: 'מפתח אחד למאות מודלים.', en: 'One key for hundreds of models.' }, subscription: null },
  { id: 'groq', name: 'Groq', kinds: ['apikey'], apiMode: 'chat', baseUrl: 'https://api.groq.com/openai/v1', keyUrl: 'https://console.groq.com/keys', note: { he: '', en: '' }, subscription: null },
  { id: 'deepseek', name: 'DeepSeek', kinds: ['apikey'], apiMode: 'chat', baseUrl: 'https://api.deepseek.com', keyUrl: 'https://platform.deepseek.com/api_keys', note: { he: '', en: '' }, subscription: null },
  { id: 'mistral', name: 'Mistral', kinds: ['apikey'], apiMode: 'chat', baseUrl: 'https://api.mistral.ai/v1', keyUrl: 'https://console.mistral.ai/api-keys', note: { he: '', en: '' }, subscription: null },
  { id: 'xai', name: 'xAI Grok', kinds: ['apikey'], apiMode: 'chat', baseUrl: 'https://api.x.ai/v1', keyUrl: 'https://console.x.ai', note: { he: '', en: '' }, subscription: null },
  { id: 'anthropic', name: 'Anthropic API', kinds: ['apikey'], apiMode: 'anthropic', baseUrl: 'https://api.anthropic.com', keyUrl: 'https://console.anthropic.com/settings/keys', note: { he: 'מודלי Claude במפתח API, בתשלום לפי שימוש. בלי הקונקטורים של חשבון Claude.', en: 'Claude models with an API key, pay as you go. Without the Claude-account connectors.' }, subscription: null },
  { id: 'ollama', name: 'Ollama', kinds: ['local'], apiMode: 'chat', baseUrl: 'http://127.0.0.1:11434/v1', keyUrl: null, note: { he: 'מודלים שרצים על המחשב שלך.', en: 'Models running on your own machine.' }, subscription: null },
  { id: 'lmstudio', name: 'LM Studio', kinds: ['local'], apiMode: 'chat', baseUrl: 'http://127.0.0.1:1234/v1', keyUrl: null, note: { he: '', en: '' }, subscription: null },
  // subscriptions (1.16): the vendor's own app runs the bot; MOCK_NOCLI lists the apps that are "not installed"
  { id: 'chatgpt', name: 'ChatGPT', kinds: ['subscription'], apiMode: 'cli', baseUrl: '', keyUrl: '', note: { he: 'מנוי ChatGPT Plus או Pro, דרך Codex CLI של OpenAI.', en: "A ChatGPT Plus or Pro subscription, through OpenAI's Codex CLI." }, subscription: SUB('codex', 'Codex CLI', '0.163.0', 'npm install -g @openai/codex', 'https://developers.openai.com/codex/cli', 'device') },
  { id: 'xai-grok', name: 'Grok (SuperGrok / X Premium+)', kinds: ['subscription'], apiMode: 'cli', baseUrl: '', keyUrl: '', note: { he: 'מנוי SuperGrok או X Premium+, דרך Grok Build של xAI. גם מי שהיה מנוי ב-Cursor מתחבר כאן (ה-CLI של Cursor מוזג לתוך Grok Build); איך תוכניות Cursor ישנות ממופות עדיין לא אושר.', en: "A SuperGrok or X Premium+ subscription, through xAI's Grok Build. Former Cursor subscribers sign in here too (Cursor's CLI was merged into Grok Build); how old Cursor plans map is not confirmed yet." }, subscription: SUB('grok', 'Grok Build', '2.0.9', 'curl -fsSL https://x.ai/cli/unified/install.sh | bash', 'https://docs.grok.com/build/overview', 'link') },
  { id: 'google-antigravity', name: 'Google Antigravity', kinds: ['subscription'], apiMode: 'cli', baseUrl: '', keyUrl: '', note: { he: 'מנוי Google AI Pro או Ultra, דרך Antigravity CLI. ניסיוני: Google השעתה חשבונות בגלל שימוש של תוכנות אחרות בהתחברות של Antigravity.', en: 'A Google AI Pro or Ultra subscription, through the Antigravity CLI. Experimental: Google has suspended accounts over other programs using the Antigravity sign-in.' }, subscription: { ...SUB('agy', 'Antigravity CLI', '1.5.23', 'curl -fsSL https://antigravity.google/cli/install.sh | bash', 'https://antigravity.google/docs/install', 'paste'), experimental: true, safer: 'google' } },
  { id: 'copilot', name: 'GitHub Copilot', kinds: ['subscription'], apiMode: 'chat', baseUrl: '', keyUrl: null, note: { he: '', en: '' }, subscription: { soon: true } },
  { id: 'custom', name: 'Custom', kinds: ['custom'], apiMode: 'chat', baseUrl: '', keyUrl: null, note: { he: 'כל שרת שמדבר בפרוטוקול של OpenAI או Anthropic.', en: 'Any server that speaks the OpenAI or Anthropic protocol.' }, subscription: null },
];
const M = (id, name, ctx, tier, price, enabled = true) => ({ id, name, ctx, enabled, tier, probedAt: tier === 'unknown' ? 0 : now - 36e5, price });
const connections = [
  { id: 'k3x9', provider: 'openai', label: 'OpenAI', kind: 'apikey', baseUrl: 'https://api.openai.com/v1', apiMode: 'responses', hasKey: true, status: 'ok', error: null, addedAt: now - 864e5, checkedAt: now - 6e5, auxModel: 'gpt-5.1-mini',
    models: [M('gpt-5.1', 'GPT-5.1', 400000, 'full', { in: 1.25, out: 10, cacheRead: 0.125 }), M('gpt-5.1-mini', 'GPT-5.1 mini', 400000, 'limited', { in: 0.25, out: 2, cacheRead: 0.025 }), M('gpt-5.1-nano', 'GPT-5.1 nano', 128000, 'chat', { in: 0.05, out: 0.4 }), M('o4-research-preview-2026-11', 'o4 research preview (2026-11)', 200000, 'unknown', null, false)] },
  { id: 'q7lm', provider: 'ollama', label: 'Ollama', kind: 'local', baseUrl: 'http://127.0.0.1:11434/v1', apiMode: 'chat', hasKey: false, status: 'ok', error: null, addedAt: now - 5 * 864e5, checkedAt: now - 3e5, auxModel: null,
    models: [M('qwen3:14b', 'qwen3:14b', 40960, 'limited', null), M('gemma3:4b', 'gemma3:4b', 8192, 'chat', null), M('llama4:70b-instruct-q4_K_M', 'llama4:70b-instruct-q4_K_M', 131072, 'unknown', null, false)] },
  { id: 'g2rq', provider: 'groq', label: 'Groq', kind: 'apikey', baseUrl: 'https://api.groq.com/openai/v1', apiMode: 'chat', hasKey: true, status: 'error', error: process.env.MOCK_LANG === 'en' ? 'The provider rejected the key (401). It may have been revoked.' : 'הספק דחה את המפתח (401). ייתכן שהוא בוטל.', addedAt: now - 9 * 864e5, checkedAt: now - 12e4, auxModel: null,
    models: [M('llama-3.3-70b-versatile', 'Llama 3.3 70B', 131072, 'full', { in: 0.59, out: 0.79 })] },
];
// MOCK_SUB = ok | needs-login | none: the seeded ChatGPT connection (cg01) and Antigravity connection (ag01)
const SUBMODELS = () => [{ ...M('gpt-6.1-sol', 'GPT-6.1-Sol', 400000, 'full', null), efforts: ['low', 'medium', 'high', 'xhigh', 'max'] }, M('gpt-6-astra', 'GPT-6-Astra', 400000, 'unknown', null, false)];
if ((process.env.MOCK_SUB || 'ok') !== 'none') { const okNow = (process.env.MOCK_SUB || 'ok') === 'ok';
  connections.push({ id: 'cg01', provider: 'chatgpt', label: 'ChatGPT', kind: 'subscription', cli: 'codex', baseUrl: '', apiMode: 'cli', hasKey: false, status: okNow ? 'ok' : 'needs-login', error: null, addedAt: now - 2 * 864e5, checkedAt: now, account: okNow ? { email: 'owner@example.com', plan: 'plus' } : null, models: okNow ? SUBMODELS() : [], auxModel: '' });
  if (!okNow) connections.push({ id: 'ag01', provider: 'google-antigravity', label: 'Google Antigravity', kind: 'subscription', cli: 'agy', baseUrl: '', apiMode: 'cli', hasKey: false, status: 'needs-login', error: null, addedAt: now, checkedAt: now, account: null, models: [], auxModel: '' }); }
// MOCK_LOGIN = waiting (never ends) | done (after two polls; the default) | failed | expired
const logins = new Map();
const imgLog = []; // what the page asked /api/img for
const LINKS = { codex: ['https://auth.openai.com/codex/device', 'K7QF-3M9XD'], grok: ['https://cursor.com/api/auth/login?redirect_uri=%2FloginDeepControl%3Fchallenge%3DSVzj13h_yZ0RRWcQiuY5QGs_UN2g-mock0000000%26uuid%3D0f3b1c2d-1111-2222-3333-444455556666%26mode%3Dlogin%26redirectTarget%3Dcli%26surface%3Dgrok-build%26signInStarted%3D1&force_authkit=1', null],
  agy: ['https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=0000000000-mockmockmockmockmockmockmock.apps.googleusercontent.com&code_challenge=NByX9HyYROeAksfKiwW8qj4ZX55Xuy_MD61wyi_12WI&code_challenge_method=S256&prompt=consent&redirect_uri=https%3A%2F%2Fantigravity.google%2Foauth-callback&response_type=code&scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fcloud-platform+https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fuserinfo.email+openid&state=_mockmockmock', null] };
const claudeMode = process.env.MOCK_CLAUDE || 'login';
const claude = claudeMode === 'out' ? { loggedIn: false, mode: null, email: '', plan: '', expiresAt: null, daysLeft: null, connectors: false }
  : claudeMode === 'token' ? { loggedIn: true, mode: 'token', email: '', plan: 'max', expiresAt: null, daysLeft: null, connectors: false }
  : { loggedIn: true, mode: 'login', email: 'owner@example.com', plan: 'max', expiresAt: now + 8 * 864e5, daysLeft: 8, connectors: true };
let aux = { classify: 'claude-haiku-5-5', memory: null, draft: null, learn: 'claude-opus-5-5', routine: 'p:k3x9:gpt-5.1-mini' };
let fallback = ['claude-sonnet-5-5', 'p:k3x9:gpt-5.1'];

const settings = { language: process.env.MOCK_LANG || 'he', userName: 'Avi', allowedLogins: ['owner@example.com'], mainBotId: 'b1', autoModels: ['claude-haiku-5-5', 'claude-sonnet-5-5', 'claude-opus-5-5'], builderModel: 'claude-opus-5-5', localModels: [], groups: [], voiceLang: 'he-IL', timezone: 'auto', approvalMode: 'auto' };
const bot = (id, name, title, color, shape, extra) => ({ id, name, title, description: '', instructions: '', tasks: '', interests: [], color, shape, modelMode: 'manual', model: 'claude-sonnet-5-5', effortMode: 'auto', effort: 'medium', perms: { devices: 'ask', vault: 'ask' }, proactive: false, learning: true, lastActivity: now - 6e5, claudeConnectors: [], status: null, desktop: { running: false }, ...extra });
const bots = [
  bot('b1', 'דנה', 'מנהלת המיילים', '#d97757', 'flower', { claudeConnectors: ['Gmail', 'Google Calendar', 'Notion'] }),
  bot('b2', 'Max', 'Research', '#3b82f6', 'squircle', { modelMode: 'auto', claudeConnectors: ['Slack'] }),
  bot('b3', 'יועץ מקומי', 'עובד על מודל מקומי', '#22c55e', 'egg', { model: 'p:q7lm:qwen3:14b' }),
  bot('b4', 'נועה', 'יומן ומשימות', '#8b5cf6', 'clover', { model: 'p:k3x9:gpt-5.1', fallbackModel: 'claude-sonnet-5-5', claudeConnectors: ['Google Calendar'] }),
  bot('b5', 'Mix', 'כל סוגי התוכן', '#14b8a6', 'star', { claudeConnectors: [] }),
  bot('b6', 'איטי', 'ספק שלא עונה', '#f5a524', 'blob', { model: 'p:k3x9:gpt-5.1', status: process.env.MOCK_WAIT === 'server' ? 'thinking' : 'thinking', ...(process.env.MOCK_WAIT === 'server' ? { waitingFor: 'OpenAI' } : {}) }),
];
const SEED = structuredClone({ connections, bots, fallback });
const text = (t) => [{ type: 'text', text: t }];
const messages = {
  b1: [
    { id: 'm1', ts: now - 9e5, role: 'user', blocks: text('מה חדש במייל?') },
    { id: 'm2', ts: now - 89e4, role: 'assistant', status: 'done', blocks: text('שלושה מיילים חדשים, אחד מהם דחוף.'), meta: { model: 'claude-sonnet-5-5', effort: 'medium', why: 'manual', cost: 0.021, tok: { in: 18400, out: 620 } } },
    { id: 'm3', ts: now - 6e5, role: 'user', blocks: text('תסכמי את הדחוף') },
    { id: 'm4', ts: now - 59e4, role: 'assistant', status: 'done', blocks: text('הלקוח מבקש לדחות את הפגישה ליום חמישי.'), meta: { model: 'p:k3x9:gpt-5.1', effort: 'medium', why: 'fallback: rate limit', fallbackFrom: 'claude-sonnet-5-5', cost: 0.0134, tok: { in: 9100, out: 410 } } },
    { id: 'm5', ts: now - 3e5, role: 'user', blocks: text('תודה') },
    { id: 'm6', ts: now - 29e4, role: 'assistant', status: 'done', blocks: text('בשמחה.'), meta: { model: 'claude-sonnet-5-5', effort: 'low' } }, // an old message: no usage recorded
  ],
  // b5: one of everything the chat has to draw safely (1.18 fixes): external and local images, links of every
  // kind, mixed-direction text, an empty answer, a turn cut by a restart, approval cards with and without "always"
  b5: [
    { id: 'q1', ts: now - 50e5, role: 'user', blocks: text('תבדוק את זה #S09\nAPI key שלי לא עובד (שגיאה 401).\nUse the word שלום here @dana') },
    { id: 'q2', ts: now - 49e5, role: 'assistant', status: 'done', meta: { model: 'claude-sonnet-5-5', effort: 'medium', why: 'manual', tok: { in: 1200, out: 300 } }, blocks: text('הנה הסיכום #S09:\n\n- הקובץ README.md עודכן.\n- English item with a trailing dot.\n- גרסה 1.18.0 → 1.20.0 (2 קבצים)\n\nGPT-5.1 הוא המודל שנבחר. ראו `npm install` וגם https://example.com/docs#top.\n\n![תרשים מכירות](https://images.example/chart.png?user=avi&q=secret)\n\n![לוגו](/assets/icon-96.png)\n\n[הדוח המלא](/api/bots/b5/file?path=files/report.html&inline=1) · [הערות](/api/bots/b5/file?path=files/notes.md) · [אתר](https://example.com/a?b=1) · [רע](javascript:alert(1)) · [נתונים](data:text/html,<b>x</b>) · [קובץ](file:///etc/passwd) · [יחסי](//evil.example/x)\n\n| מודל | Price |\n|---|---|\n| GPT-5.1 | $1.25 |\n| שלום world | 5 ₪ |') },
    { id: 'q3', ts: now - 48e5, role: 'user', blocks: text('show me the gallery') },
    { id: 'q4', ts: now - 47e5, role: 'assistant', status: 'done', meta: { model: 'claude-sonnet-5-5', why: 'manual' }, blocks: text('Here it is:\n\n```ui\ncard "Trip photos"\n  image "https://images.example/hero.jpg" "The view from the hotel"\n  gallery [["https://images.example/1.jpg","one"],["https://cdn.other.example/2.jpg","two"],["/assets/icon-96.png","local"]]\n  avatar "Noa Levy" src="https://images.example/noa.png" sub="Guide"\n  list\n    item "Old town" img="https://images.example/t.png" sub="2 km"\nproduct "Headphones" price="$199" img="https://shop.example/h.jpg" rating=4.5\nrecipe "Shakshuka" img="https://food.example/s.jpg" time="25 min" serves=2 ingredients=["eggs","tomatoes"]\n```') },
    { id: 'q5', ts: now - 46e5, role: 'user', blocks: text('ועכשיו?') },
    { id: 'q6', ts: now - 45e5, role: 'assistant', status: 'done', meta: { model: 'p:k3x9:gpt-5.1', why: 'manual', tok: { in: 900, out: 0 } }, blocks: [] }, // an empty answer
    { id: 'q7', ts: now - 44e5, role: 'user', blocks: text('תמשיך בבקשה') },
    { id: 'q8', ts: now - 43e5, role: 'assistant', status: 'error', error: 'הופסק בגלל הפעלה מחדש של השרת. מה שנכתב עד כה נשמר; שולחים את הבקשה שוב כדי להמשיך.', meta: { model: 'claude-sonnet-5-5', interrupted: 'restart' }, blocks: [{ type: 'text', text: 'התחלתי לעבור על הקבצים, ובינתיים' }, { type: 'approval', id: 'ap0', title: 'למחוק 3 קבצים?', items: ['a.txt'], status: 'cancelled', mode: 'plain', always: false }] },
    { id: 'q9', ts: now - 42e5, role: 'user', blocks: text('approve things') },
    { id: 'q10', ts: now - 41e5, role: 'assistant', status: 'streaming', meta: { model: 'claude-sonnet-5-5' }, blocks: [
      { type: 'approval', id: 'ap1', title: 'Send the weekly report to the team?', detail: 'To: team@example.com', items: [], status: 'pending', mode: 'plain', always: false },
      { type: 'approval', id: 'ap2', title: 'Gmail: archive 12 messages', items: ['Newsletter ×12'], status: 'pending', mode: 'task', connector: 'Gmail', always: true },
      { type: 'approval', id: 'ap3', title: 'Old server card (no field)', items: [], status: 'pending', mode: 'plain' },
      { type: 'warn', title: 'הקלדה מהכספת נחסמה', body: 'הבוט ביקש להקליד את הסיסמה של avi בדף http://localhost:9000, אבל הפריט שמור עבור http://localhost:8000. הכתובת לא תואמת, ולכן לא הוקלד דבר.' },
      { type: 'secret', id: 'se1', label: 'כניסה לחשבון', fields: [{ name: 'user', label: 'שם משתמש', kind: 'text' }, { name: 'pass', label: 'סיסמה', kind: 'password' }], site: 'localhost', origin: 'http://localhost:8000', verified: true, canSave: true, status: 'pending' }] },
  ],
  b6: [
    { id: 'w1', ts: now - 30000, role: 'user', blocks: text('שלום, יש שם מישהו?') },
    { id: 'w2', ts: now - 29000, role: 'assistant', status: 'streaming', meta: { model: 'p:k3x9:gpt-5.1' }, blocks: [] }, // the provider has not answered yet
  ],
  b3: [
    { id: 'n1', ts: now - 4e5, role: 'user', blocks: text('שלום') },
    { id: 'n2', ts: now - 39e4, role: 'assistant', status: 'done', blocks: text('שלום! במה אפשר לעזור?'), meta: { model: 'p:q7lm:qwen3:14b', why: 'manual', cost: 0, tok: { in: 2300, out: 40 } } },
  ],
};

const priceClass = (p) => (!p ? 1 : p.out >= 8 ? 3 : p.out >= 1.5 ? 2 : 1);
const stateModels = () => [
  ...CLAUDE_MODELS.map((m) => ({ ...m, provider: 'Claude', engine: 'claude', toolTier: 'full', ctx: 200000, connectors: claude.connectors })),
  ...connections.flatMap((c) => c.models.filter((m) => m.enabled).map((m) => ({ id: `p:${c.id}:${m.id}`, name: m.name, tier: priceClass(m.price), provider: c.label, engine: c.kind === 'subscription' ? 'cli' : 'generic', toolTier: m.tier, ctx: m.ctx, connectors: false, ...(c.kind === 'subscription' ? { note: `${c.label} · דרך Codex CLI · במנוי, בלי מחיר לשימוש · בלי קונקטורים של Claude`, noteEn: `${c.label} · through Codex CLI · on the subscription, no per-use price · no Claude connectors`, limits: { cost: false, usage: true, connectors: false, webSearch: false } } : {}) }))),
];
const fullState = () => ({ bots, routines: [], settings, models: stateModels(), efforts: ['low', 'medium', 'high', 'xhigh', 'max'], devices: [], inbox: [], dashboard: { widgets: [], suggestions: [] }, vm: { ready: true, running: true, os: 'Ubuntu 24.04', cpus: 6, memGb: 16 }, adminDesktop: { running: false }, server: { host: 'mock', version: '1.15.0-mock' }, update: { current: '1.15.0', available: false, auto: true, checkedAt: now }, claude });
const providers = () => ({ catalog, connections, claude, aux, fallback });

// ---- the UI socket: accepts the connection and only ever sends {type:"providers"} / {type:"bots"} after a change
const socks = new Set();
const frame = (s) => { const b = Buffer.from(s); return Buffer.concat([b.length < 126 ? Buffer.from([0x81, b.length]) : Buffer.from([0x81, 126, b.length >> 8, b.length & 255]), b]); };
const emit = (type, more) => { for (const s of socks) try { s.write(frame(JSON.stringify({ type, ...more }))); } catch {} };

// The policy the real server sends with the app's pages; the mock sends it too so that a violation shows while working on the UI (MOCK_CSP=0 turns it off).
const CSP = process.env.MOCK_CSP_VALUE || "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self' ws: wss:; frame-src 'self' blob: data:; media-src 'self' blob: data:";
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.webmanifest': 'application/manifest+json', '.mp4': 'video/mp4', '.webm': 'video/webm', '.ico': 'image/x-icon' };
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
const readBody = (req) => new Promise((r) => { let s = ''; req.on('data', (c) => (s += c)); req.on('end', () => { try { r(JSON.parse(s || '{}')); } catch { r({}); } }); });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LOCAL_FOUND = [{ provider: 'ollama', baseUrl: 'http://127.0.0.1:11434/v1', models: ['qwen3:14b', 'gemma3:4b', 'llama4:70b-instruct-q4_K_M'] }, { provider: 'lmstudio', baseUrl: 'http://127.0.0.1:1234/v1', models: ['mistral-small-3.2'] }];

async function apiCall(req, res, p, url) {
  const m = req.method, body = m === 'GET' ? {} : await readBody(req);
  if (m !== 'GET' && req.headers['x-cb'] !== '1') return json(res, 403, { error: 'forbidden' });
  let x;
  if (p === '/state') return json(res, 200, fullState());
  if (p === '/_mock/emit' && m === 'POST') { emit(body.type, body); return json(res, 200, { ok: true }); } // push any socket event to the open pages (tests)
  // an external picture fetched by the server (the real one: server/index.mjs). MOCK_IMG=404 plays a server without it.
  if (p === '/img' && m === 'GET') {
    if (process.env.MOCK_IMG === '404') return json(res, 404, { error: 'not found' });
    const u = url.searchParams.get('u') || ''; imgLog.push(u);
    if (!/^https:\/\//i.test(u)) return json(res, 400, { error: 'u must be an https address' });
    if (/other\.example/.test(u)) return json(res, 415, { error: 'that address is not a picture' });
    res.writeHead(200, { 'content-type': 'image/png', 'cache-control': 'no-store' }); return res.end(fs.readFileSync(path.join(ROOT, 'assets', /hero|chart|s\.jpg/.test(u) ? 'icon-192.png' : 'icon-96.png')));
  }
  if (p === '/_mock/reset' && m === 'POST') { connections.splice(0, connections.length, ...structuredClone(SEED.connections)); bots.splice(0, bots.length, ...structuredClone(SEED.bots)); fallback = [...SEED.fallback]; imgLog.length = 0; emit('providers'); emit('bots'); return json(res, 200, { ok: true }); } // back to the seeded state (tests)
  if (p === '/connectors/own') return json(res, 200, { connectors: [] });
  if (p === '/net') return json(res, 200, { mode: 'system', state: 'system' });
  if (p === '/_mock/imglog') return json(res, 200, { asked: imgLog });
  if ((x = p.match(/^\/approvals\/(.+)$/)) && m === 'POST') { for (const list of Object.values(messages)) for (const mm of list) for (const bl of mm.blocks || []) if (bl.id === x[1]) { bl.status = body.decision === 'always' && bl.always !== false ? 'always' : body.decision === 'deny' ? 'denied' : body.decision === 'task' ? 'task' : 'allowed'; emit('message', { botId: 'b5', message: mm }); } return json(res, 200, { ok: true }); }
  if (p === '/providers' && m === 'GET') return json(res, 200, providers());
  if (p === '/providers' && m === 'POST') {
    await sleep(700);
    const cat = catalog.find((c) => c.id === body.provider);
    if (!cat) return json(res, 400, { error: 'Unknown provider' });
    const kind = body.kind || cat.kinds[0];
    if (kind === 'subscription') {
      const sub = cat.subscription || {};
      if (sub.soon) return json(res, 400, { error: 'Not available yet' });
      if (sub.experimental && body.acceptRisk !== true) return json(res, 400, { error: 'Experimental: confirm that you accept the risk (acceptRisk).' });
      if (!sub.installed) return json(res, 400, { error: sub.app + ' is not installed on this server yet.' });
      if (connections.some((c) => c.kind === 'subscription' && c.cli === sub.cli)) return json(res, 400, { error: cat.name + ' is already connected. One account per server.' });
      const c = { id: uid(), provider: cat.id, label: cat.name.replace(/\s*\(.*\)$/, ''), kind, cli: sub.cli, baseUrl: '', apiMode: 'cli', hasKey: false, status: 'needs-login', error: null, addedAt: Date.now(), checkedAt: Date.now(), account: null, models: [], auxModel: '' };
      connections.push(c); emit('providers'); return json(res, 200, c);
    }
    if (kind === 'apikey' && !body.apiKey) return json(res, 400, { error: 'An API key is required' });
    if (/bad/i.test(body.apiKey || '')) return json(res, 400, { error: 'The provider rejected the key (401). Check that it was copied in full.' });
    if (kind === 'custom' && !body.baseUrl) return json(res, 400, { error: 'A server address is required' });
    if (/:9(\/|$)|unreachable/.test(body.baseUrl || '')) return json(res, 400, { error: 'Could not reach ' + body.baseUrl + ' (connection refused). Is the server running?' });
    const found = LOCAL_FOUND.find((f) => f.provider === cat.id);
    const c = { id: uid(), provider: cat.id, label: body.label || cat.name, kind, baseUrl: body.baseUrl || cat.baseUrl, apiMode: body.apiMode || cat.apiMode, hasKey: !!body.apiKey, status: 'ok', error: null, addedAt: Date.now(), checkedAt: Date.now(), auxModel: null,
      models: kind === 'local' ? (found?.models || ['local-model']).map((id) => M(id, id, 32768, 'unknown', null, false)) : [M('model-large', cat.name + ' Large', 200000, 'unknown', { in: 2, out: 8 }), M('model-small', cat.name + ' Small', 128000, 'unknown', { in: 0.2, out: 0.8 })] };
    connections.push(c); emit('providers');
    return json(res, 200, c);
  }
  if (p === '/providers/detect-local' && m === 'POST') { await sleep(900); return json(res, 200, { found: url.searchParams.get('none') ? [] : LOCAL_FOUND }); }
  if (p === '/providers/aux' && m === 'PATCH') { aux = { ...aux, ...body }; emit('providers'); return json(res, 200, aux); }
  if (p === '/providers/fallback' && m === 'PATCH') { fallback = Array.isArray(body.models) ? body.models : []; emit('providers'); return json(res, 200, fallback); }
  if ((x = p.match(/^\/providers\/([^/]+)\/(login|login\/code|logout)$/))) { // the sign-in of a subscription connection
    const c = connections.find((q) => q.id === x[1]); if (!c) return json(res, 404, { error: 'not found' });
    if (c.kind !== 'subscription') return json(res, 400, { error: 'This connection is not a subscription.' });
    const mode = process.env.MOCK_LOGIN || 'done', pub = (l) => (l ? { state: l.state, error: l.error, url: l.url, code: l.code, needsCode: l.needsCode, expiresAt: l.expiresAt } : { state: 'idle', error: null });
    const finish = (l) => { l.state = 'done'; Object.assign(c, { status: 'ok', account: { email: 'owner@example.com', plan: c.cli === 'codex' ? 'plus' : '' }, models: SUBMODELS() }); emit('providers'); };
    if (x[2] === 'logout') { logins.delete(c.id); Object.assign(c, { status: 'needs-login', account: null }); emit('providers'); return json(res, 200, c); }
    if (x[2] === 'login' && m === 'POST') { await sleep(600); const [url, code] = LINKS[c.cli] || LINKS.codex, l = { state: 'waiting', error: null, url, code, needsCode: c.cli === 'agy', expiresAt: Date.now() + 15 * 60000, polls: 0 }; logins.set(c.id, l); return json(res, 200, pub(l)); }
    const l = logins.get(c.id);
    if (x[2] === 'login/code') { if (!l?.needsCode) return json(res, 400, { error: 'No sign-in is waiting for a code.' }); if (/bad/i.test(body.code || '')) { l.state = 'failed'; l.error = 'login failed: the code was not accepted'; } else finish(l); return json(res, 200, pub(l)); }
    if (l?.state === 'waiting' && ++l.polls >= 2 && !l.needsCode) { if (mode === 'done') finish(l); else if (mode === 'failed') { l.state = 'failed'; l.error = 'access was denied'; } else if (mode === 'expired') l.state = 'expired'; }
    return json(res, 200, pub(l));
  }
  if ((x = p.match(/^\/providers\/([^/]+)(?:\/(refresh|probe))?$/))) {
    const c = connections.find((q) => q.id === x[1]);
    if (!c) return json(res, 404, { error: 'not found' });
    if (x[2] === 'refresh') { await sleep(800); c.checkedAt = Date.now(); if (c.status === 'error') return json(res, 400, { error: c.error }); if (!c.models.some((q) => q.id === 'just-released')) c.models.push(M('just-released', 'Just released', 64000, 'unknown', null, false)); emit('providers'); return json(res, 200, c); }
    if (x[2] === 'probe') { await sleep(1500); const mm = c.models.find((q) => q.id === body.model); if (!mm) return json(res, 404, { error: 'no such model' }); if (c.status === 'error') return json(res, 400, { error: c.error }); if (mm.tier === 'unknown') mm.tier = /nano|:4b/.test(mm.id) ? 'chat' : /mini|small|14b/i.test(mm.id) ? 'limited' : 'full'; mm.probedAt = Date.now(); emit('providers'); return json(res, 200, { tier: mm.tier, ctx: mm.ctx, details: 'tool round trip: 3/3 steps' }); }
    if (m === 'PATCH') {
      if (/bad/i.test(body.apiKey || '')) return json(res, 400, { error: 'The provider rejected the key (401). Check that it was copied in full.' });
      for (const k of ['label', 'baseUrl', 'auxModel']) if (k in body) c[k] = body[k];
      if (body.apiKey) { c.hasKey = true; c.status = 'ok'; c.error = null; c.checkedAt = Date.now(); }
      for (const [id, v] of Object.entries(body.models || {})) { const mm = c.models.find((q) => q.id === id); if (mm) Object.assign(mm, v); }
      emit('providers'); return json(res, 200, c);
    }
    if (m === 'DELETE') {
      // as the server does since 1.20: a bot never lands on a Claude model by itself. It moves to a model of another
      // connection, or is left without one. MOCK_DELETE=old plays 1.18 (silently to claude-sonnet-5-5, usedBy only).
      const pre = `p:${c.id}:`, on = (id) => (id || '').startsWith(pre), old = process.env.MOCK_DELETE === 'old', report = [];
      const next = connections.filter((q) => q !== c && q.status !== 'error').flatMap((q) => q.models.filter((mm) => mm.enabled && mm.tier !== 'chat').map((mm) => ({ id: `p:${q.id}:${mm.id}`, name: mm.name })))[0] || null;
      for (const b of bots) { const e = { id: b.id, name: b.name, action: 'kept', model: b.model || null, modelName: null, fallbackCleared: false }; let hit = false;
        if (on(b.model)) { hit = true; if (old) { b.model = 'claude-sonnet-5-5'; Object.assign(e, { action: 'moved', model: b.model }); } else if (next) { b.model = next.id; Object.assign(e, { action: 'moved', model: next.id, modelName: next.name }); } else { b.noModel = { at: Date.now(), was: b.model, connection: c.label }; b.model = ''; Object.assign(e, { action: 'none', model: null }); } }
        if (on(b.fallbackModel)) { b.fallbackModel = null; e.fallbackCleared = true; hit = true; }
        if (hit) report.push(e); }
      connections.splice(connections.indexOf(c), 1); fallback = fallback.filter((id) => !id.startsWith(pre)); emit('providers'); emit('bots');
      return json(res, 200, old ? { ok: true, usedBy: report.map((e) => e.id) } : { ok: true, usedBy: report.map((e) => e.id), bots: report });
    }
  }
  if (p === '/settings' && m === 'PATCH') { Object.assign(settings, body); return json(res, 200, settings); }
  if (p === '/bots' && m === 'POST') { const b = bot(uid(), body.name || 'Bot', body.title || '', body.color, body.shape, { modelMode: body.modelMode || 'auto', model: body.model || 'claude-sonnet-5-5' }); bots.push(b); return json(res, 200, b); }
  if ((x = p.match(/^\/bots\/([^/]+)(?:\/(.+))?$/))) {
    const b = bots.find((q) => q.id === x[1]);
    if (!b) return json(res, 404, { error: 'not found' });
    if (!x[2] && m === 'PATCH') { Object.assign(b, body); return json(res, 200, b); }
    if (x[2] === 'messages') return json(res, 200, { messages: messages[b.id] || [] });
    if (x[2] === 'artifacts') return json(res, 200, { artifacts: [] });
    if (x[2] === 'files') return json(res, 200, { files: [] });
    if (x[2] === 'file') { // a bot's file: as the real server sends it (never a live page of the app)
      const fp = url.searchParams.get('path') || '', FILES = { 'files/report.html': '<!doctype html><title>report</title><h1>Report</h1><script>document.title="RAN:"+document.cookie; fetch("/api/vault")</script>', 'files/notes.md': '# הערות\n\n- פריט ראשון\n- second item with `code`\n\n![x](https://images.example/in-note.png)', 'files/data.bin': 'BIN' };
      if (!(fp in FILES)) return json(res, 404, { error: 'not found' });
      res.writeHead(200, { 'content-type': /\.html$/.test(fp) && url.searchParams.get('inline') ? 'text/html; charset=utf-8' : 'text/plain; charset=utf-8', 'content-security-policy': "sandbox; default-src 'none'", 'x-content-type-options': 'nosniff', ...(url.searchParams.get('inline') ? {} : { 'content-disposition': 'attachment' }) });
      return res.end(FILES[fp]);
    }
    if (x[2] === 'memory') return json(res, 200, { text: '' });
  }
  if (p === '/connectors') return json(res, 200, { connectors: claude.connectors ? [{ key: 'gmail', name: 'Gmail', status: 'connected', tools: 12 }, { key: 'google_calendar', name: 'Google Calendar', status: 'connected', tools: 8 }, { key: 'notion', name: 'Notion', status: 'connected', tools: 14 }, { key: 'slack', name: 'Slack', status: 'needs-auth', tools: 0 }] : [] });
  if (p === '/usage') return json(res, 200, { plan: 'max', tier: 'default_claude_max_20x', five_hour: { utilization: 23 }, seven_day: { utilization: 41 } });
  if (p === '/routines/stats') return json(res, 200, { routines: [] });
  if (p === '/addons') return json(res, 200, { addons: [] });
  if (p === '/vault') return json(res, 200, { items: [{ id: 'v1', kind: 'login', site: 'example.com', username: 'avi', hasPassword: true }] });
  if (p === '/downloads') return json(res, 200, { files: [] });
  if (p === '/update') return json(res, 200, fullState().update);
  if (p === '/brain') return json(res, 200, { notes: [], tree: [] });
  return json(res, m === 'GET' ? 404 : 200, m === 'GET' ? { error: 'not mocked: ' + p } : {});
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await apiCall(req, res, url.pathname.slice(4), url);
    const base = url.pathname.startsWith('/assets/') ? ROOT : process.env.MOCK_WEB || path.join(ROOT, 'web');
    const f = path.normalize(path.join(base, url.pathname === '/' ? 'index.html' : decodeURIComponent(url.pathname)));
    if (!f.startsWith(base) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(f)] || 'application/octet-stream', 'cache-control': 'no-store', ...(f.endsWith('.html') && process.env.MOCK_CSP !== '0' ? { 'content-security-policy': CSP } : {}) });
    fs.createReadStream(f).pipe(res);
  } catch (e) { json(res, 500, { error: String(e.message || e) }); }
});
server.on('upgrade', (req, sock) => {
  const key = req.headers['sec-websocket-key'];
  if (!key || !req.url.startsWith('/ws/ui')) return sock.destroy();
  sock.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' + crypto.createHash('sha1').update(key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11').digest('base64') + '\r\n\r\n');
  socks.add(sock); sock.on('close', () => socks.delete(sock)); sock.on('error', () => socks.delete(sock)); sock.on('data', () => {});
});
server.listen(PORT, '127.0.0.1', () => console.log('mock WitBox on http://127.0.0.1:' + PORT));
