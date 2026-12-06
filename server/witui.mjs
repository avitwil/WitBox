// The built-in answer interface (WitUI) on the server: the same parser the app uses (web/witui.js), for checking what
// a bot wrote and for reading an interface block as plain text where nothing can draw it (voice, watch, logs, memory).
import fs from 'node:fs';
import path from 'node:path';
import { ROOT } from './store.mjs';
import '../web/witui.js';

export const WitUI = globalThis.WitUI;
export const flatten = (text) => (/```ui/.test(String(text || '')) ? WitUI.flatten(text) : String(text || ''));

// the runtime as text, for pages that must carry it inside themselves (a dashboard widget runs in a sandbox)
let cache = { key: '', js: '', css: '' };
export function runtime() {
  const fj = path.join(ROOT, 'web', 'witui.js'), fc = path.join(ROOT, 'web', 'witui.css');
  const key = fs.statSync(fj).mtimeMs + ':' + fs.statSync(fc).mtimeMs;
  if (cache.key !== key) cache = { key, js: fs.readFileSync(fj, 'utf8'), css: fs.readFileSync(fc, 'utf8') };
  return cache;
}

/** Problems a bot should fix before the user sees the block: [] when it is fine. */
export function check(src) {
  const r = WitUI.parse(src), out = [];
  if (!r.count) out.push('the ui source has no elements — one element per line: name "text" key=value');
  if (r.incomplete) out.push('the last line is not finished (an unclosed quote or bracket)');
  const l = WitUI.lint(src); if (l.unknown.length) out.push('unknown element' + (l.unknown.length > 1 ? 's' : '') + ': ' + l.unknown.join(', ') + ' — use only the elements listed under "Answering with interface"');
  return out;
}

// What a round watch can draw: a short list of simple items taken from the first interface block of an answer.
export function watchCards(text) {
  const src = WitUI.blocks(text)[0]; if (!src) return [];
  return cardsOf(src, null);
}
// The same, for a dashboard widget: its interface source with its data.
export function widgetCards(src, data) {
  try { return src ? cardsOf(src, data ?? null) : []; } catch { return []; }
}
function cardsOf(src, data) {
  const tree = WitUI.resolve(WitUI.parse(src).root, data, null), out = [];
  const S = (v) => (v == null || typeof v === 'object' ? '' : String(v));
  const push = (o) => { if (out.length < 14) out.push(o); };
  const walk = (n) => {
    const a = n.args, p = n.props;
    switch (n.name) {
      case 'card': case 'title': case 'section': if (S(a[0])) push({ t: 'title', text: S(a[0]), sub: S(a[1] ?? p.sub) }); break;
      case 'stat': case 'metric': case 'kpi': push({ t: 'stat', value: S(a[0]) + (p.unit ? ' ' + S(p.unit) : ''), label: S(a[1] ?? p.label), delta: S(p.delta) }); return;
      case 'weather': push({ t: 'stat', value: S(a[0]), label: [S(p.place), S(p.cond)].filter(Boolean).join(' · '), delta: '' }); return;
      case 'kv': push({ t: 'kv', k: S(a[0]), v: S(a[1]) }); return;
      case 'progress': case 'ring': case 'gauge': case 'meter': { const v = Number(a[0]) || 0, m = Number(p.max ?? (n.name === 'meter' ? a[1] : 0)) || 100; push({ t: 'progress', value: Math.max(0, Math.min(100, Math.round(v / m * 100))), label: S(n.name === 'meter' ? a[2] : a[1]) || S(p.label), text: p.max != null || n.name === 'meter' ? `${v}/${m}` : '' }); return; }
      case 'item': case 'step': case 'check': case 'event': case 'task': case 'option': push(p.say != null && n.name === 'option' ? { t: 'button', label: S(a[0]), say: S(p.say) } : { t: 'item', text: S(a[0]), sub: S(a[1] ?? p.sub ?? p.time ?? p.due), value: S(p.value ?? p.status), done: !!(p.done || p.checked) }); return;
      case 'note': case 'callout': case 'text': case 'p': case 'quote': if (S(a[0])) push({ t: 'note', text: a.map(S).join(' ').replace(/\*\*|`/g, '').slice(0, 220), tone: S(p.tone) }); return;
      case 'chart': case 'spark': { const d = typeof a[0] === 'string' ? a[1] : a[0]; const vals = (Array.isArray(d) ? d : []).map((x) => Number(Array.isArray(x) ? x[1] : x)).filter((x) => !isNaN(x)).slice(-7); if (vals.length > 1) push({ t: 'bars', values: vals, label: S(p.title) }); return; }
      case 'btn': case 'button': if (p.say != null || (p.open == null && p.copy == null)) push({ t: 'button', label: S(a[0]), say: S(p.say ?? a[0]) }); return;
      case 'choices': case 'chips': for (const o of (Array.isArray(a[0]) ? a[0] : []).slice(0, 4)) { const lab = S(Array.isArray(o) ? o[0] : o), val = S(Array.isArray(o) ? (o[1] ?? o[0]) : o), tpl = p.say != null ? S(p.say) : '{}'; push({ t: 'button', label: lab, say: tpl.includes('{}') ? tpl.replace(/\{\}/g, val) : tpl + ' ' + val }); } return;
      case 'confirm': if (S(a[0])) push({ t: 'note', text: S(a[0]), tone: '' }); push({ t: 'button', label: S(p.yes ?? '✓'), say: S(p.say ?? p.yes ?? 'yes') }); push({ t: 'button', label: S(p.no ?? '✕'), say: S(p.nosay ?? p.no ?? 'no') }); return;
      case 'form': case 'table': case 'compare': case 'image': case 'gallery': case 'code': return; // not for a watch: the text of the answer covers them
      default: break;
    }
    n.kids.forEach(walk);
  };
  tree.kids.forEach(walk);
  // at most three buttons, and they come last
  const btns = out.filter((x) => x.t === 'button').slice(0, 3);
  return [...out.filter((x) => x.t !== 'button').slice(0, 9), ...btns];
}
