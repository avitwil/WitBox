// The catalogue of model providers a server can be connected to, and what is known about their models without asking
// anyone: context windows, prices, which reasoning control each one takes. Pure data and small pure functions — no I/O.
// apiMode is the wire protocol the generic engine speaks to it: chat (OpenAI Chat Completions) · responses (OpenAI
// Responses) · anthropic (Anthropic Messages). The context-window table is ported from Hermes Agent (see THIRD_PARTY.md).

const or = { 'HTTP-Referer': 'https://witbox.app', 'X-Title': 'WitBox' };
const P = (id, name, apiMode, baseUrl, keyUrl, o = {}) => ({ id, name, kinds: ['apikey'], apiMode, baseUrl, keyUrl, note: { he: '', en: '' }, subscription: null, models: [], auxModel: '', quirks: {}, ...o });

// quirks: effort = how the reasoning level is sent (see effortOf) · echoReasoning = the provider wants its own
// reasoning text sent back with tool calls · noStreamUsage = it rejects stream_options · search = it has a native web
// search tool · temperature / body(model) / headers = fixed sampling, extra request fields, extra headers.
export const CATALOG = [
  P('openai', 'OpenAI', 'responses', 'https://api.openai.com/v1', 'https://platform.openai.com/api-keys', { models: ['gpt-5.1', 'gpt-5.1-mini', 'gpt-5', 'gpt-5-mini', 'gpt-5-nano', 'gpt-4.1'], auxModel: 'gpt-5-mini', quirks: { effort: 'openai', search: true } }),
  P('anthropic', 'Anthropic (API key)', 'anthropic', 'https://api.anthropic.com', 'https://console.anthropic.com/settings/keys', { models: ['claude-sonnet-5-5', 'claude-haiku-5-5', 'claude-opus-5-5'], auxModel: 'claude-haiku-5-5', quirks: { effort: 'budget', search: true }, note: { he: 'חיוב לפי שימוש, בנפרד ממנוי Claude. הקונקטורים של חשבון Claude לא זמינים כאן.', en: 'Billed per use, separate from the Claude subscription. The Claude account connectors are not available here.' } }),
  P('xai', 'xAI', 'chat', 'https://api.x.ai/v1', 'https://console.x.ai', { models: ['grok-4.5', 'grok-4-fast', 'grok-code-fast-1'], auxModel: 'grok-4-fast', quirks: { effort: 'grok' } }),
  P('google', 'Google Gemini', 'chat', 'https://generativelanguage.googleapis.com/v1beta/openai', 'https://aistudio.google.com/apikey', { models: ['gemini-2.5-pro', 'gemini-2.5-flash', 'gemini-2.5-flash-lite'], auxModel: 'gemini-2.5-flash-lite', quirks: { effort: 'chat', noStreamUsage: false, modelPrefix: 'models/' } }),
  P('openrouter', 'OpenRouter', 'chat', 'https://openrouter.ai/api/v1', 'https://openrouter.ai/keys', { models: ['anthropic/claude-sonnet-4.5', 'openai/gpt-5.1', 'google/gemini-2.5-pro', 'deepseek/deepseek-chat'], auxModel: 'google/gemini-2.5-flash', quirks: { effort: 'openrouter', headers: or } }),
  P('deepseek', 'DeepSeek', 'chat', 'https://api.deepseek.com/v1', 'https://platform.deepseek.com/api_keys', { models: ['deepseek-v4-pro', 'deepseek-flash', 'deepseek-chat', 'deepseek-reasoner'], auxModel: 'deepseek-flash', quirks: { echoReasoning: true, images: false } }),
  P('mistral', 'Mistral', 'chat', 'https://api.mistral.ai/v1', 'https://console.mistral.ai/api-keys', { models: ['mistral-large-latest', 'mistral-medium-latest', 'mistral-small-latest', 'codestral-latest'], auxModel: 'mistral-small-latest', quirks: { noStreamUsage: true } }),
  P('groq', 'Groq', 'chat', 'https://api.groq.com/openai/v1', 'https://console.groq.com/keys', { models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'moonshotai/kimi-k2-instruct'], auxModel: 'llama-3.1-8b-instant' }),
  P('together', 'Together AI', 'chat', 'https://api.together.xyz/v1', 'https://api.together.ai/settings/api-keys', { models: ['meta-llama/Llama-3.3-70B-Instruct-Turbo', 'deepseek-ai/DeepSeek-V3', 'Qwen/Qwen2.5-72B-Instruct-Turbo'], auxModel: 'meta-llama/Llama-3.3-70B-Instruct-Turbo' }),
  P('fireworks', 'Fireworks AI', 'chat', 'https://api.fireworks.ai/inference/v1', 'https://app.fireworks.ai/settings/users/api-keys', { models: ['accounts/fireworks/models/glm-5p2', 'accounts/fireworks/models/kimi-k2-instruct', 'accounts/fireworks/models/deepseek-v3'], auxModel: 'accounts/fireworks/models/glm-5p2' }),
  P('nvidia', 'NVIDIA NIM', 'chat', 'https://integrate.api.nvidia.com/v1', 'https://build.nvidia.com/', { models: ['nvidia/llama-3.3-70b-instruct', 'nvidia/llama-3.1-nemotron-70b-instruct'], auxModel: 'nvidia/llama-3.3-70b-instruct', quirks: { maxTokens: 16384 } }),
  P('huggingface', 'Hugging Face', 'chat', 'https://router.huggingface.co/v1', 'https://huggingface.co/settings/tokens', { models: ['Qwen/Qwen3.5-72B-Instruct', 'deepseek-ai/DeepSeek-V3.2'], auxModel: 'Qwen/Qwen3.5-72B-Instruct' }),
  P('moonshot', 'Moonshot / Kimi', 'chat', 'https://api.moonshot.ai/v1', 'https://platform.moonshot.ai/console/api-keys', { models: ['kimi-k3', 'kimi-k2.5', 'kimi-k2-turbo-preview'], auxModel: 'kimi-k2-turbo-preview', quirks: { echoReasoning: true, body: (m) => (/^kimi-k2\.5|^kimi-k3/.test(m) ? { temperature: 1 } : {}) } }),
  P('zai', 'Z.AI / GLM', 'chat', 'https://api.z.ai/api/paas/v4', 'https://z.ai/manage-apikey/apikey-list', { models: ['glm-5.2', 'glm-5', 'glm-4.7', 'glm-4.5-flash'], auxModel: 'glm-4.5-flash' }),
  P('minimax', 'MiniMax', 'anthropic', 'https://api.minimax.io/anthropic', 'https://platform.minimax.io/user-center/basic-information/interface-key', { models: ['MiniMax-M3', 'MiniMax-M2.5'], auxModel: 'MiniMax-M3', quirks: { noCache: true } }),
  P('alibaba', 'Alibaba / DashScope (Qwen)', 'chat', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1', 'https://bailian.console.alibabacloud.com/?apiKey=1', { models: ['qwen3.8-max', 'qwen3.8-flash', 'qwen3-coder-plus'], auxModel: 'qwen3.8-flash' }),
  P('ollama-cloud', 'Ollama Cloud', 'chat', 'https://ollama.com/v1', 'https://ollama.com/settings/keys', { models: ['gpt-oss:120b', 'qwen3-coder:480b', 'glm-5.2'], auxModel: 'nemotron-3-nano:30b' }),
  P('ollama', 'Ollama', 'chat', 'http://127.0.0.1:11434/v1', '', { kinds: ['local'], quirks: { local: 'ollama' }, note: { he: 'מודלים שרצים על המחשב הזה או ברשת הביתית. אין מפתח ואין חיוב.', en: 'Models that run on this machine or on your network. No key, no charge.' } }),
  P('lmstudio', 'LM Studio', 'chat', 'http://127.0.0.1:1234/v1', '', { kinds: ['local'], quirks: { local: 'lmstudio' }, note: { he: 'מודלים שרצים על המחשב הזה או ברשת הביתית. אין מפתח ואין חיוב.', en: 'Models that run on this machine or on your network. No key, no charge.' } }),
  P('custom', 'Custom endpoint', 'chat', '', '', { kinds: ['custom'], note: { he: 'כל כתובת שתואמת ל-OpenAI (Chat Completions או Responses) או ל-Anthropic Messages.', en: 'Any address compatible with OpenAI (Chat Completions or Responses) or with Anthropic Messages.' } }),
  // Sign-in with a subscription instead of a key: the vendor's own command-line agent runs the bot (the CLI engine,
  // engine/acp.mjs; `cli` names its adapter). The owner signs in inside that program; WitBox holds no credential.
  P('chatgpt', 'ChatGPT', 'cli', '', '', { kinds: ['subscription'], subscription: { cli: 'codex', app: 'Codex CLI', vendor: 'OpenAI' }, note: { he: 'מנוי ChatGPT Plus או Pro, דרך Codex CLI של OpenAI.', en: 'A ChatGPT Plus or Pro subscription, through OpenAI\'s Codex CLI.' } }),
  P('xai-grok', 'Grok (SuperGrok / X Premium+)', 'cli', '', '', { kinds: ['subscription'], subscription: { cli: 'grok', app: 'Grok Build', vendor: 'xAI' }, note: { he: 'מנוי SuperGrok או X Premium+, דרך Grok Build של xAI. גם מי שהיה מנוי ב-Cursor מתחבר כאן (ה-CLI של Cursor מוזג לתוך Grok Build); איך תוכניות Cursor ישנות ממופות עדיין לא אושר.', en: 'A SuperGrok or X Premium+ subscription, through xAI\'s Grok Build. Former Cursor subscribers sign in here too (Cursor\'s CLI was merged into Grok Build); how old Cursor plans map is not confirmed yet.' } }),
  P('google-antigravity', 'Google Antigravity', 'cli', '', '', { kinds: ['subscription'], subscription: { cli: 'agy', app: 'Antigravity CLI', vendor: 'Google', experimental: true, safer: 'google' }, note: { he: 'מנוי Google AI Pro או Ultra, דרך Antigravity CLI. ניסיוני: Google השעתה חשבונות בגלל שימוש של תוכנות אחרות בהתחברות של Antigravity.', en: 'A Google AI Pro or Ultra subscription, through the Antigravity CLI. Experimental: Google has suspended accounts over other programs using the Antigravity sign-in.' } }),
  ...(process.env.WITBOX_MOCK_ACP ? [P('mock-cli', 'Mock CLI (subscription)', 'cli', '', '', { kinds: ['subscription'], subscription: { cli: 'mock', app: 'Mock CLI', vendor: 'Mock' } })] : []), // the tests' stand-in agent
];
export const provider = (id) => CATALOG.find((p) => p.id === id) || null;
export const publicCatalog = () => CATALOG.map(({ models, auxModel, quirks, ...p }) => p);

// ---- context windows (tokens). The longest key contained in the model id wins; provider prefixes are ignored.
const CTX = {
  'claude-fable-5': 1000000, 'claude-opus-5': 1000000, 'claude-sonnet-5': 1000000, 'claude-haiku-5': 1000000, 'claude-opus-4-8': 1000000, 'claude-opus-4.8': 1000000, 'claude-opus-4-7': 1000000, 'claude-opus-4.7': 1000000,
  'claude-opus-4-6': 1000000, 'claude-sonnet-4-6': 1000000, 'claude-opus-4.6': 1000000, 'claude-sonnet-4.6': 1000000, claude: 200000,
  'gpt-6': 1050000, 'gpt-5.6': 1050000, 'gpt-5.5': 1050000, 'gpt-5.4-nano': 400000, 'gpt-5.4-mini': 400000, 'gpt-5.4': 1050000, 'gpt-5.1-chat': 128000, 'gpt-5': 400000, 'gpt-4.1': 1047576, 'gpt-4': 128000, 'gpt-oss': 131072, o3: 200000, 'o4-mini': 200000,
  gemini: 1048576, 'gemma-4': 256000, gemma4: 256000, 'gemma-3': 131072, gemma3: 131072, gemma: 8192,
  'deepseek-v4': 1000000, 'deepseek-chat': 1000000, 'deepseek-reasoner': 1000000, 'deepseek-flash': 1000000, deepseek: 128000,
  llama: 131072, 'qwen3.8': 1000000, 'qwen3.7-plus': 1048576, 'qwen3.6-plus': 1048576, 'qwen3-coder-plus': 1000000, 'qwen3-coder': 262144, 'qwen3-max': 262144, qwen: 131072,
  'minimax-m3': 1000000, minimax: 204800, 'glm-5.3': 1048576, 'glm-5.2': 1048576, 'glm-5p2': 1048576, 'glm-4.6v': 131072, glm: 202752,
  'grok-4-fast': 2000000, 'grok-4.20': 1000000, 'grok-4.7': 500000, 'grok-4.6': 500000, 'grok-4.5': 500000, 'grok-4.3': 1000000, 'grok-4': 256000, 'grok-code-fast': 256000, grok: 131072,
  'kimi-k3': 1048576, kimi: 262144, 'mistral-large': 131072, 'mistral-medium': 131072, 'mistral-small': 131072, codestral: 256000, mistral: 32768, nemotron: 131072, 'phi-4': 16384, phi: 4096,
};
const ctxKeys = Object.keys(CTX).sort((a, b) => b.length - a.length);
export function knownCtx(model) { const m = String(model || '').toLowerCase(); const k = ctxKeys.find((x) => m.includes(x)); return k ? CTX[k] : null; }

// ---- prices, USD per million tokens (the provider's own list price; a listing that carries prices wins over this)
const PRICE = {
  'gpt-5.1-mini': [0.25, 2, 0.025], 'gpt-5.1': [1.25, 10, 0.125], 'gpt-5-mini': [0.25, 2, 0.025], 'gpt-5-nano': [0.05, 0.4, 0.005], 'gpt-5': [1.25, 10, 0.125], 'gpt-4.1-mini': [0.4, 1.6, 0.1], 'gpt-4.1': [2, 8, 0.5], 'gpt-4o-mini': [0.15, 0.6, 0.075], 'gpt-4o': [2.5, 10, 1.25],
  'claude-haiku-4-5': [1, 5, 0.1, 1.25], 'claude-sonnet-4': [3, 15, 0.3, 3.75], 'claude-opus-4-5': [5, 25, 0.5, 6.25], 'claude-opus-4': [15, 75, 1.5, 18.75],
  'gemini-2.5-pro': [1.25, 10, 0.125], 'gemini-2.5-flash-lite': [0.1, 0.4, 0.01], 'gemini-2.5-flash': [0.3, 2.5, 0.03],
  'deepseek-chat': [0.28, 0.42, 0.028], 'deepseek-reasoner': [0.28, 0.42, 0.028], 'grok-4-fast': [0.2, 0.5, 0.05], 'grok-code-fast': [0.2, 1.5, 0.02], 'grok-4': [3, 15, 0.75],
  'mistral-large': [2, 6], 'mistral-medium': [0.4, 2], 'mistral-small': [0.1, 0.3],
};
const priceKeys = Object.keys(PRICE).sort((a, b) => b.length - a.length);
export function knownPrice(providerId, model) {
  if (['ollama', 'lmstudio', 'custom', 'openrouter', 'together', 'groq', 'fireworks', 'nvidia', 'huggingface'].includes(providerId)) return null; // resellers price by themselves
  const m = String(model || '').toLowerCase().replace(/^models\//, ''); const k = priceKeys.find((x) => m.startsWith(x)); if (!k) return null;
  const [i, o, cr, cw] = PRICE[k]; return { in: i, out: o, ...(cr != null ? { cacheRead: cr } : {}), ...(cw != null ? { cacheWrite: cw } : {}) };
}
/** USD for one usage record, or null when the price is not known. */
export function costOf(price, u) {
  if (!price || !u) return null;
  return (u.in * price.in + u.out * price.out + u.cacheRead * (price.cacheRead ?? price.in) + u.cacheWrite * (price.cacheWrite ?? price.in)) / 1e6;
}
// Price class as the model lists use it: 1 cheap · 2 balanced · 3 strong/costly. Free local models are class 1.
export const priceClass = (price, local) => (local ? 1 : !price ? 2 : price.in <= 0.6 ? 1 : price.in <= 4 ? 2 : 3);

// ---- what a listing says about one model (shapes differ per provider): { id, name, ctx, price, chat }
const NOT_CHAT = /(embed|whisper|tts|transcri|audio|realtime|image|dall-e|moderation|rerank|guard|speech|sora|veo|imagen|aqa|babbage|davinci|computer-use|-instruct$)/i;
export function readListed(m) {
  if (!m || typeof m !== 'object') return null; // a list with a hole in it (null, a bare string…) loses the hole, not the connection (F20)
  const id = String(m.id || m.name || m.model || '').replace(/^models\//, ''); if (!id) return null;
  const num = (v) => (Number(v) > 0 ? Number(v) : null);
  const top = (m.providers || []).map((p) => num(p.context_length)).filter(Boolean);
  const ctx = num(m.context_length) || num(m.context_window) || num(m.max_context_length) || num(m.inputTokenLimit) || num(m.max_model_len) || num(m.meta?.n_ctx) || num(m.n_ctx) || num(m.loaded_context_length) || num(m.max_context_window) || (top.length ? Math.max(...top) : null);
  let price = null; const pr = m.pricing;
  if (pr && (pr.prompt != null || pr.input != null)) {
    const perTok = pr.prompt != null; const f = (v) => (v == null || isNaN(Number(v)) ? null : Math.round(Number(v) * (perTok ? 1e6 : 1) * 1e4) / 1e4);
    const i = f(perTok ? pr.prompt : pr.input), o = f(perTok ? pr.completion : pr.output), cr = f(pr.input_cache_read ?? pr.cached_input);
    if (i != null && o != null && i >= 0) price = { in: i, out: o, ...(cr != null ? { cacheRead: cr } : {}) };
  }
  const type = String(m.type || m.object_type || '');
  const chat = !NOT_CHAT.test(id) && !(type && /embed|image|audio|rerank|moderation/i.test(type)) && !(Array.isArray(m.supportedGenerationMethods) && !m.supportedGenerationMethods.includes('generateContent'));
  return { id, name: String(m.display_name || m.displayName || (m.name && m.name !== id && !String(m.name).startsWith('models/') ? m.name : '') || '') || prettyName(id), ctx, price, chat };
}
// "org/model" → "model"; an id of any odder shape ("org/model:free" is fine, "../../etc/passwd" is not) is shown whole, so two ids never look the same
export const prettyName = (id) => { const raw = String(id), s = (/^[\w.-]+\/[\w.:@+-]+$/.test(raw) ? raw.split('/').pop() : raw).replace(/^accounts-fireworks-models-/, ''); return s.replace(/^gpt-/, 'GPT-').replace(/^claude-/, 'Claude ').replace(/^gemini-/, 'Gemini ').replace(/^grok-/, 'Grok ').replace(/^glm-/, 'GLM-'); };

// ---- capabilities by name, for what no listing tells
const VISION_LOCAL = /(llava|vision|-vl\b|vl-|gemma-?3|gemma-?4|qwen2\.5vl|qwen3-vl|minicpm|pixtral|moondream|llama3\.2-vision|llama-?4|bakllava|mistral-small3)/i;
const NO_VISION = /(deepseek|gpt-oss|codestral|-coder|llama-3\.[13]|llama3\.[123](?!-vision)|qwen3(?!-vl|\.[5-9])|nemotron|glm-4\.[5-7](?!v)|kimi-k2-(instruct|turbo))/i;
export function sees(providerId, model) {
  const p = provider(providerId); if (p?.quirks.images === false) return false;
  if (p?.quirks.local || providerId === 'custom') return VISION_LOCAL.test(model);
  return !NO_VISION.test(model);
}

// ---- reasoning effort. Our levels: low | medium | high | xhigh | max. → { efforts: levels the model really tells apart, fields(level): request fields }
const BUDGET = { medium: 4000, high: 10000, xhigh: 20000, max: 32000 };
export function effortOf(providerId, apiMode, model) {
  const style = provider(providerId)?.quirks.effort || (apiMode === 'responses' ? 'openai' : null), m = String(model || '').toLowerCase().split('/').pop();
  const three = (lv) => (lv === 'xhigh' || lv === 'max' ? 'high' : lv);
  if (style === 'openai') {
    if (/^(?:ft:)?(?:gpt-3\.5|gpt-4(?![0-9])|chatgpt-)/.test(m)) return { efforts: [], fields: () => ({}) }; // these reject any reasoning field
    return apiMode === 'responses' ? { efforts: ['low', 'medium', 'high'], fields: (lv) => (lv ? { reasoning: { effort: three(lv), summary: 'auto' } } : {}) } : { efforts: ['low', 'medium', 'high'], fields: (lv) => (lv ? { reasoning_effort: three(lv) } : {}) };
  }
  if (style === 'chat') return { efforts: ['low', 'medium', 'high'], fields: (lv) => (lv ? { reasoning_effort: three(lv) } : {}) };
  if (style === 'grok') return /^(grok-3-mini|grok-4\.20-multi-agent|grok-4\.[3-9])/.test(m) ? { efforts: ['low', 'medium', 'high'], fields: (lv) => (lv ? { reasoning_effort: three(lv) } : {}) } : { efforts: [], fields: () => ({}) };
  if (style === 'openrouter') return { efforts: ['low', 'medium', 'high'], fields: (lv) => (lv ? { reasoning: { effort: three(lv) } } : {}) };
  if (style === 'budget') return { efforts: ['low', 'medium', 'high', 'xhigh', 'max'], fields: (lv) => (BUDGET[lv] ? { thinking: { type: 'enabled', budget_tokens: BUDGET[lv] } } : {}) };
  return { efforts: [], fields: () => ({}) };
}

// A base URL that points at this machine or the local network (a local model server, never billed).
export function isLocalUrl(u) {
  try { const h = new URL(u).hostname.replace(/^\[|\]$/g, ''); return h === 'localhost' || h.endsWith('.local') || h.endsWith('.lan') || /^(127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|169\.254\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h) || h === '::1' || /^f[cd]/i.test(h); } catch { return false; }
}
