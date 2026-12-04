// WitUI — the built-in language bots use to answer with interface instead of prose.
// One element per line, children by indentation, e.g.
//
//   card "Flights to Rome" sub="Thu 12 Dec"
//     stat "$182" "cheapest" delta=-12%
//     chart bar [["Mon",210],["Tue",182],["Wed",240]]
//     btn "Book the cheapest" say="Book the Tuesday flight"
//
// This file is the whole runtime: parser (also used by the server: no DOM needed), renderer (vanilla DOM + inline SVG),
// and a plain-text fallback for places that cannot draw (voice, notifications, the watch). It has no dependencies and
// is written as a plain script so it can be inlined into a dashboard widget page as well as loaded by the app.
(function (G) {
  'use strict';

  // ------------------------------------------------------------------ parser
  // A line is: name, then values. A value is "a string", a number, a bare word, a JSON array/object, or key=value.
  function tokens(line) {
    const out = []; let i = 0; const n = line.length;
    const value = () => {
      const c = line[i];
      if (c === '"' || c === '“' || c === '״') { // straight, curly and Hebrew gershayim quotes all open a string
        let j = i + 1, s = '';
        for (; j < n; j++) {
          const d = line[j];
          if (d === '\\' && j + 1 < n) { const e = line[++j]; s += e === 'n' ? '\n' : e === 't' ? ' ' : e; continue; }
          if (d === '"' || d === '”') { const nx = line[j + 1]; if (nx === undefined || nx === ' ' || nx === '\t') break; }
          s += d;
        }
        if (j >= n) return { bad: true };
        i = j + 1; return { v: s, q: true };
      }
      if (c === '[' || c === '{') {
        let depth = 0, j = i, inStr = false;
        for (; j < n; j++) {
          const d = line[j];
          if (inStr) { if (d === '\\') j++; else if (d === '"') inStr = false; continue; }
          if (d === '"') inStr = true; else if (d === '[' || d === '{') depth++; else if (d === ']' || d === '}') { depth--; if (!depth) break; }
        }
        if (j >= n) return { bad: true };
        const raw = line.slice(i, j + 1); i = j + 1;
        try { return { v: JSON.parse(raw) }; } catch (e) {}
        try { return { v: JSON.parse(raw.replace(/'/g, '"').replace(/,\s*([\]}])/g, '$1').replace(/([{,]\s*)([A-Za-z_֐-׿][\w֐-׿]*)\s*:/g, '$1"$2":')) }; } catch (e) {}
        return { v: raw, q: true };
      }
      let j = i; while (j < n && line[j] !== ' ' && line[j] !== '\t') j++;
      const w = line.slice(i, j); i = j;
      if (/^-?\d+(\.\d+)?$/.test(w)) return { v: Number(w) };
      if (w === 'true') return { v: true }; if (w === 'false') return { v: false };
      if (/^\$(\.?[\w.]+|\.)$/.test(w)) return { v: { $ref: w.slice(1) } }; // $path: a value taken from the widget's data
      return { v: w };
    };
    while (i < n) {
      if (line[i] === ' ' || line[i] === '\t') { i++; continue; }
      const m = /^([A-Za-z][\w-]*)=/.exec(line.slice(i, i + 40));
      if (m) { i += m[0].length; if (i >= n || line[i] === ' ') { out.push({ k: m[1], v: true }); continue; } const t = value(); if (t.bad) return { bad: true, out }; out.push({ k: m[1], v: t.v, q: t.q }); continue; }
      const t = value(); if (t.bad) return { bad: true, out }; out.push(t);
    }
    return { out };
  }

  // bare words that switch something on:  btn "Pay" primary   check "Milk" done
  const FLAGS = new Set(['primary', 'done', 'checked', 'required', 'multi', 'invert', 'zero', 'muted', 'small', 'between', 'on', 'open', 'danger']);
  /** Text → tree. Never throws; a line that cannot be read yet (the model is still writing it) is left out. */
  function parse(src) {
    const root = { name: 'root', args: [], props: {}, kids: [] };
    const stack = [{ indent: -1, node: root }];
    const lines = String(src || '').replace(/\r/g, '').replace(/\t/g, '  ').split('\n');
    let incomplete = false, count = 0;
    for (let li = 0; li < lines.length; li++) {
      const raw = lines[li]; if (!raw.trim() || /^\s*(#|\/\/)/.test(raw)) continue;
      const indent = raw.length - raw.trimStart().length;
      let line = raw.trim();
      if (line[0] === '|') line = 'text ' + JSON.stringify(line.slice(1).trim()); // "| free text" is a paragraph
      else if (line[0] === '"') line = 'text ' + line;
      if (/^[A-Za-z][\w-]*=/.test(line) && stack.length > 1) { // a line of key=value only continues the element above it
        const t = tokens(line); if (t.bad && li === lines.length - 1) { incomplete = true; continue; }
        let target = stack[stack.length - 1]; if (indent <= target.indent && stack.length > 2) target = stack[stack.length - 1];
        for (const x of t.out) if (x.k) target.node.props[x.k.toLowerCase()] = x.v;
        continue;
      }
      const m = /^([A-Za-z][\w-]*)\s*(.*)$/.exec(line);
      if (!m) { if (li === lines.length - 1) incomplete = true; continue; }
      const t = tokens(m[2]);
      if (t.bad) { if (li === lines.length - 1) { incomplete = true; continue; } } // a broken line in the middle keeps what could be read
      const node = { name: m[1].toLowerCase(), args: [], props: {}, kids: [] };
      for (const x of t.out) { if (x.k) node.props[x.k.toLowerCase()] = x.v; else if (!x.q && typeof x.v === 'string' && FLAGS.has(x.v.toLowerCase())) node.props[x.v.toLowerCase()] = true; else node.args.push(x.v); }
      while (stack.length > 1 && indent <= stack[stack.length - 1].indent) stack.pop();
      stack[stack.length - 1].node.kids.push(node);
      stack.push({ indent, node }); count++;
    }
    return { root, incomplete, count };
  }

  // ------------------------------------------------------------------ data ($path and {path})
  const dig = (o, p) => { if (p === '' || p === '.') return o; let v = o; for (const k of String(p).replace(/^\./, '').split('.')) { if (v == null) return undefined; v = v[k]; } return v; };
  function bind(v, data, item) {
    if (v && typeof v === 'object' && !Array.isArray(v) && typeof v.$ref === 'string') return v.$ref[0] === '.' ? dig(item, v.$ref) : dig(data, v.$ref);
    if (typeof v === 'string' && v.includes('{') && (data != null || item != null))
      return v.replace(/\{(\.?[\w.]+)\}/g, (all, p) => { const r = p[0] === '.' ? dig(item, p) : (item && typeof item === 'object' && dig(item, p) !== undefined ? dig(item, p) : dig(data, p)); return r === undefined || r === null ? (p[0] === '.' || /^[a-z_][\w.]*$/i.test(p) && data && typeof data === 'object' ? '' : all) : (typeof r === 'object' ? JSON.stringify(r) : String(r)); });
    return v;
  }
  /** Resolves data references and expands `each`. */
  function resolve(node, data, item) {
    const kids = [];
    for (const k of node.kids) {
      if (k.name === 'each') {
        let list = bind(k.args[0], data, item); if (!Array.isArray(list)) list = [];
        const max = Number(k.props.max) || 50;
        for (const it of list.slice(0, max)) for (const c of k.kids) kids.push(resolve({ ...c, kids: c.kids }, data, it));
      } else kids.push(resolve(k, data, item));
    }
    const props = {}; for (const key in node.props) props[key] = bind(node.props[key], data, item);
    return { name: node.name, args: node.args.map((a) => bind(a, data, item)), props, kids };
  }

  // ------------------------------------------------------------------ plain text (voice, notifications, watch, logs)
  const S = (v) => v == null ? '' : typeof v === 'object' ? '' : String(v);
  const plainInline = (t) => S(t).replace(/\*\*|__|`/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1');
  function toText(src, data) {
    const tree = resolve(parse(src).root, data, null), out = [];
    const walk = (n) => {
      const a = n.args, p = n.props; let line = '';
      switch (n.name) {
        case 'stat': line = [S(a[1] || p.label), S(a[0])].filter(Boolean).join(': ') + (p.delta != null ? ` (${p.delta})` : ''); break;
        case 'kv': case 'row-kv': line = `${S(a[0])}: ${S(a[1])}`; break;
        case 'progress': case 'ring': case 'gauge': line = (S(a[1] || p.label) ? S(a[1] || p.label) + ': ' : '') + S(a[0]) + (typeof a[0] === 'number' && !p.max ? '%' : p.max ? '/' + p.max : ''); break;
        case 'table': { const rows = Array.isArray(a[1]) ? a[1] : []; if (Array.isArray(a[0])) line = a[0].join(' | '); for (const r of rows.slice(0, 12)) if (Array.isArray(r)) line += (line ? '\n' : '') + r.map((c) => S(c)).join(' | '); break; }
        case 'chart': case 'spark': case 'bars': case 'barlist': { const d = (Array.isArray(a[0]) ? a[0] : a[1]) || []; if (p.title) line = S(p.title) + ': '; line += (Array.isArray(d) ? d : []).slice(0, 12).map((x) => Array.isArray(x) ? `${S(x[0])} ${S(x[1])}` : S(x)).join(', '); break; }
        case 'btn': case 'button': case 'chip': case 'option': case 'input': case 'select': case 'toggle': case 'slider': case 'divider': case 'spacer': case 'image': case 'avatar': case 'icon': break;
        case 'rating': line = (S(a[1]) ? S(a[1]) + ': ' : '') + S(a[0]) + '/' + (p.max || 5); break;
        case 'item': case 'step': case 'check': case 'event': case 'li': line = '• ' + [S(a[0]), S(a[1] || p.sub)].filter(Boolean).join(' — ') + (p.value != null ? ` (${S(p.value)})` : ''); break;
        default: line = a.filter((x) => typeof x === 'string' || typeof x === 'number').map(S).join(' — ') + (p.sub ? ' — ' + S(p.sub) : '');
      }
      line = plainInline(line).trim(); if (line) out.push(line);
      n.kids.forEach(walk);
    };
    tree.kids.forEach(walk);
    return out.join('\n');
  }
  const KNOWN = new Set('card section row col stack grid stats divider hr spacer tabs tab fold accordion details carousel slides title h heading text p note callout tip alert quote code badge badges tags kv link sources stat metric kpi progress bar meter ring gauge rating segments split barlist rank tracker heat heatmap chart spark graph list item li steps timeline step table compare proscons pros checklist todo check image img gallery avatar icon map place weather event contact person product flight trip route recipe stock ticker task countdown timer btn button buttons actions choices chips quick options choose option confirm form input select toggle slider stepper date textarea empty status each'.split(' '));
  /** What is wrong with a block, for whoever wrote it: unknown element names and an unfinished last line. */
  function lint(src) {
    const r = parse(src), unknown = new Set(); let n = 0;
    const walk = (x) => { n++; if (!KNOWN.has(x.name)) unknown.add(x.name); x.kids.forEach(walk); };
    r.root.kids.forEach(walk);
    return { elements: n, unknown: [...unknown], incomplete: r.incomplete };
  }
  /** Replaces every ```ui block in a message with its plain-text reading. */
  const flatten = (text) => String(text || '').replace(/```ui[^\n]*\n([\s\S]*?)(```|$)/g, (m, body) => '\n' + toText(body) + '\n');
  /** The ui blocks of a message, as source strings. */
  const blocks = (text) => { const out = []; String(text || '').replace(/```ui[^\n]*\n([\s\S]*?)(```|$)/g, (m, body) => { out.push(body); return ''; }); return out; };

  const API = { parse, resolve, toText, flatten, blocks, tokens, lint, version: 1 };
  G.WitUI = API;
  if (typeof document === 'undefined') return; // the server uses the parser and the text reading only

  // ------------------------------------------------------------------ renderer (browser)
  const E = (tag, cls, ...kids) => { const e = document.createElement(tag); if (cls) e.className = cls; for (const k of kids.flat()) if (k != null && k !== false && k !== '') e.append(k.nodeType ? k : document.createTextNode(String(k))); return e; };
  const AP = (el, ...kids) => { for (const k of kids.flat()) if (k != null && k !== false && k !== '') el.append(k); return el; }; // append that never prints "null"
  const SVGNS = 'http://www.w3.org/2000/svg';
  const V = (tag, attrs, ...kids) => { const e = document.createElementNS(SVGNS, tag); for (const k in attrs) if (attrs[k] != null) e.setAttribute(k, attrs[k]); for (const k of kids.flat()) if (k) e.append(k); return e; };
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
  const str = (v) => v == null || typeof v === 'object' ? '' : String(v);
  const num = (v) => { if (typeof v === 'number') return v; const m = /-?\d+(?:[.,]\d+)*/.exec(String(v == null ? '' : v).replace(/,(?=\d{3}\b)/g, '')); return m ? parseFloat(m[0].replace(',', '.')) : NaN; };
  const arr = (v) => Array.isArray(v) ? v : v == null || v === '' ? [] : [v];
  const fmt = (v) => typeof v === 'number' ? (Math.abs(v) >= 100000 ? new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v) : v.toLocaleString(undefined, { maximumFractionDigits: 2 })) : str(v);
  const safeUrl = (u) => { u = str(u).trim(); return /^(https?:|mailto:|tel:|geo:)/i.test(u) ? u : /^[\w.-]+\.[a-z]{2,}(\/|$)/i.test(u) ? 'https://' + u : ''; };
  const imgUrl = (u) => { u = str(u).trim(); return /^(https?:\/\/|\/api\/|data:image\/)/i.test(u) ? u : ''; };
  // ---- images from other sites. An answer must not make this browser contact a host the bot chose (the address itself
  // can carry data out). In the app such an image is a placeholder naming the host; on a press it is fetched BY THE SERVER
  // (GET /api/img?u=…) and shown from memory. Hosts the owner chose "always" for are kept in this browser (localStorage).
  // Inside a dashboard widget (its own sandboxed frame, no storage) images behave as before.
  const XI = (() => {
    let gated = false; try { gated = G.origin !== 'null' && !!G.localStorage && /^https?:$/.test(location.protocol); } catch (e) {}
    const KEY = 'cbImgHosts', done = new Map(); // address -> blob: address of an image already fetched in this session
    const hosts = () => { try { const a = JSON.parse(G.localStorage.getItem(KEY) || '[]'); return Array.isArray(a) ? a.filter((x) => typeof x === 'string' && x) : []; } catch (e) { return []; } };
    const setHosts = (a) => { try { G.localStorage.setItem(KEY, JSON.stringify([...new Set(a)].slice(0, 300))); } catch (e) {} try { G.dispatchEvent(new CustomEvent('cb-imghosts')); } catch (e) {} };
    const hostOf = (u) => { try { return new URL(u, location.href).host; } catch (e) { return ''; } };
    const isLocal = (u) => { if (/^(data:image\/|blob:)/i.test(u)) return true; try { return new URL(u, location.href).origin === location.origin; } catch (e) { return false; } };
    const he = () => /^he/i.test(document.documentElement.lang || 'he');
    const L = (a, b) => (he() ? a : b);
    const plain = (u, cls, alt) => { const im = E('img', cls); im.src = u; im.alt = alt || ''; im.loading = 'lazy'; return im; };
    // size: 'full' (a picture in the text), 'cell' (a tile: gallery, product), 'dot' (a thumbnail or a face)
    function image(u, { cls = '', alt = '', size = 'full', say = true } = {}) { // say: print the description inside the placeholder (not when a caption under it says the same)
      u = str(u).trim();
      if (!gated || isLocal(u)) return plain(u, cls, alt);
      if (done.has(u)) return plain(done.get(u), cls, alt);
      const host = hostOf(u), box = E('span', 'wu-ximg wu-ximg-' + size + (cls ? ' ' + cls : '')); box.dataset.host = host;
      const fail = (msg) => { box.classList.remove('wu-ximg-busy'); box.classList.add('wu-ximg-err'); box.replaceChildren(icon('image'), size === 'dot' ? null : E('span', 'wu-ximg-msg', msg)); box.title = msg; };
      const load = async () => {
        if (box.classList.contains('wu-ximg-busy')) return;
        box.classList.add('wu-ximg-busy'); box.replaceChildren(E('i', 'wu-ximg-sp')); box.title = host;
        try {
          let src = done.get(u);
          if (!src) {
            const r = await fetch('/api/img?u=' + encodeURIComponent(u), { headers: { 'X-CB': '1' }, credentials: 'same-origin' });
            if (r.status === 404) return fail(L('הצגת תמונות חיצוניות עוד לא זמינה בשרת הזה', 'Showing external images is not available on this server yet'));
            if (r.status === 400 || r.status === 403) return fail(L('השרת לא טוען תמונות מהכתובת הזאת', 'The server does not load images from this address'));
            if (r.status === 413) return fail(L('התמונה גדולה מדי להצגה', 'The image is too large to show'));
            const type = r.headers.get('content-type') || '';
            if (r.status === 415 || (r.ok && !/^image\//i.test(type))) return fail(L('הכתובת הזאת אינה תמונה', 'This address is not an image'));
            if (!r.ok) return fail(L('לא ניתן לטעון את התמונה', 'The image could not be loaded'));
            src = URL.createObjectURL(await r.blob()); done.set(u, src);
            if (done.size > 300) { const k = done.keys().next().value; try { URL.revokeObjectURL(done.get(k)); } catch (e) {} done.delete(k); }
          }
          const im = plain(src, cls, alt); im.style.cssText = box.style.cssText; for (const k in box.dataset) if (k !== 'host') im.dataset[k] = box.dataset[k];
          box.replaceWith(im);
        } catch (e) { fail(L('לא ניתן לטעון את התמונה', 'The image could not be loaded')); }
      };
      box._load = load;
      const show = L('הצג תמונה', 'Show image'), always = L('תמיד להציג תמונות מ-', 'Always show images from ');
      if (size === 'full') {
        const b1 = E('button', 'wu-ximg-b', show); b1.type = 'button'; b1.onclick = (e) => { e.preventDefault(); e.stopPropagation(); load(); };
        const hb = E('bdi', '', host); hb.dir = 'ltr';
        const b2 = E('button', 'wu-ximg-a', always, hb); b2.type = 'button';
        b2.onclick = (e) => { e.preventDefault(); e.stopPropagation(); setHosts([...hosts(), host]); document.querySelectorAll('.wu-ximg').forEach((x) => { if (x.dataset.host === host && x._load) x._load(); }); };
        const hh = E('bdi', 'wu-ximg-h', host); hh.dir = 'ltr';
        AP(box, E('span', 'wu-ximg-top', icon('image'), E('span', 'wu-ximg-msg', L('תמונה מ-', 'Image from '), hh)), alt && say ? E('span', 'wu-ximg-alt', alt) : null, E('span', 'wu-ximg-btns', b1, b2));
      } else {
        box.tabIndex = 0; box.setAttribute('role', 'button'); box.title = show + ' · ' + host; box.setAttribute('aria-label', show + ' · ' + host);
        AP(box, icon('image'), size === 'cell' ? E('span', 'wu-ximg-msg', show) : null);
        const go = (e) => { if (e.type === 'keydown' && e.key !== 'Enter' && e.key !== ' ') return; e.preventDefault(); e.stopPropagation(); load(); };
        box.addEventListener('click', go); box.addEventListener('keydown', go);
      }
      if (hosts().includes(host)) load();
      return box;
    }
    return { image, hosts, setHosts, hostOf, isLocal, get gated() { return gated; } };
  })();
  // inline markdown: **bold**, *italic*, `code`, [text](url)
  function inline(t) {
    const span = E('span', 'wu-t'); span.dir = 'auto';
    let h = esc(str(t)).replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?]|$)/g, '$1<i>$2</i>')
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, a, u) => { const s = safeUrl(u.replace(/&amp;/g, '&')); return s ? `<a href="${esc(s)}" target="_blank" rel="noopener noreferrer">${a}</a>` : a; }).replace(/\n/g, '<br>');
    span.innerHTML = h;
    if (/\d\s?[–\-/]\s?\d/.test(span.textContent) && /[\u0590-\u05ff\u0600-\u06ff]/.test(span.textContent)) { // "3–9.12", "68 / 100" must not flip in Hebrew
      const w = document.createTreeWalker(span, NodeFilter.SHOW_TEXT), nodes = []; while (w.nextNode()) nodes.push(w.currentNode);
      for (const tn of nodes) { if (tn.parentNode.tagName === 'A' || tn.parentNode.tagName === 'CODE') continue; const parts = tn.nodeValue.split(/(\d[\d.,:]*\s?[–\-/]\s?\d[\d.,:%]*)/); if (parts.length < 2) continue; const f = document.createDocumentFragment(); parts.forEach((x, i) => { if (!x) return; if (i % 2) { const b = document.createElement('bdi'); b.dir = 'ltr'; b.textContent = x; f.append(b); } else f.append(x); }); tn.replaceWith(f); }
    }
    return span;
  }
  const TONES = { ok: 'ok', good: 'ok', success: 'ok', green: 'ok', up: 'ok', done: 'ok', warn: 'warn', warning: 'warn', amber: 'warn', yellow: 'warn', bad: 'bad', error: 'bad', danger: 'bad', red: 'bad', down: 'bad', info: 'info', blue: 'info', accent: 'acc', primary: 'acc', muted: 'mute', gray: 'mute', grey: 'mute', purple: 'c7', pink: 'c4', orange: 'c2' };
  const tone = (v) => TONES[str(v).toLowerCase()] || '';

  const ICONS = {
    sun: 'M12 4V2M12 22v-2M4 12H2M22 12h-2M6.3 6.3 4.9 4.9M19.1 19.1l-1.4-1.4M6.3 17.7l-1.4 1.4M19.1 4.9l-1.4 1.4|c12 12 4', moon: 'M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5Z', cloud: 'M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9.5a4.2 4.2 0 0 1 .5 8.5Z',
    rain: 'M7 15a4 4 0 0 1-.5-8A6 6 0 0 1 18 6.5a4.2 4.2 0 0 1 .5 8.5ZM8 19l-1 2M12 19l-1 2M16 19l-1 2', storm: 'M7 15a4 4 0 0 1-.5-8A6 6 0 0 1 18 6.5a4.2 4.2 0 0 1 .5 8.5ZM12 13l-2.5 4h4L11 21', snow: 'M7 15a4 4 0 0 1-.5-8A6 6 0 0 1 18 6.5a4.2 4.2 0 0 1 .5 8.5ZM8 19h.01M12 20h.01M16 19h.01',
    wind: 'M3 9h10a2.5 2.5 0 1 0-2.5-2.5M3 13h15a2.5 2.5 0 1 1-2.5 2.5M3 17h7', fog: 'M4 8h16M3 12h18M5 16h14M8 20h8', partly: 'M8 5V3.5M3.5 9.5H2M4.2 5.7 3.1 4.6M11.8 5.7l1.1-1.1M5.5 11a3 3 0 0 1 5-3.3M9 19a3.5 3.5 0 0 1-.3-7A5 5 0 0 1 18 12.5a3.3 3.3 0 0 1 .5 6.5Z',
    pin: 'M12 21s7-6.2 7-11a7 7 0 1 0-14 0c0 4.800 7 11 7 11Z|c12 10 2.5', clock: 'c12 12 9|M12 7v5l3 2', calendar: 'M4 6.5h16v13H4zM4 10h16M8 4v4M16 4v4', check: 'M5 12.5l4.5 4.5L19 7.500', x: 'M6 6l12 12M18 6L6 18', plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
    up: 'M12 19V5M6 11l6-6 6 6', down: 'M12 5v14M6 13l6 6 6-6', right: 'M5 12h14M13 6l6 6-6 6', left: 'M19 12H5M11 6l-6 6 6 6', trend: 'M3 17l6-6 4 4 8-8M15 7h6v6', star: 'M12 3.500l2.600 5.400 5.900.800-4.300 4.100 1 5.900L12 16.900 6.800 19.700l1-5.900L3.500 9.700l5.900-.800Z', heart: 'M12 20s-7.500-4.600-7.500-10A4.300 4.300 0 0 1 12 7.500 4.300 4.300 0 0 1 19.500 10c0 5.400-7.500 10-7.500 10Z',
    user: 'c12 8 4|M4.500 20a7.500 7.500 0 0 1 15 0', users: 'c9 8 3.500|M2.500 20a6.500 6.500 0 0 1 13 0M16 4.800a3.500 3.500 0 0 1 0 6.400M18 14.500a6.500 6.500 0 0 1 3.500 5.500', phone: 'M6 3.500h3l1.500 4.500-2 1.500a11 11 0 0 0 6 6l1.500-2 4.500 1.500v3a2 2 0 0 1-2 2A16.500 16.500 0 0 1 4 5.500a2 2 0 0 1 2-2Z', mail: 'M3.500 6h17v12h-17zM3.500 7l8.500 6.500L20.500 7',
    link: 'M10 14a4.500 4.500 0 0 0 6.400 0l3-3a4.500 4.500 0 0 0-6.400-6.400l-1 1M14 10a4.500 4.500 0 0 0-6.400 0l-3 3a4.500 4.500 0 0 0 6.400 6.400l1-1', cart: 'M3 4h2.500l2.200 11h10.300l2-8H7M9.500 20h.01M17 20h.01', tag: 'M3.500 12.500V4h8.500l8.500 8.500-8.500 8.500ZM8 8.500h.01', card: 'M3 6h18v12H3zM3 10h18M7 15h3', cash: 'M3 7h18v10H3z|c12 12 2.500',
    chart: 'M4 20V4M4 20h16M8 16v-5M12 16V8M16 16v-3', home: 'M4 11l8-7 8 7v9h-5v-6h-6v6H4Z', car: 'M5 16V11l2-5h10l2 5v5M3.500 16h17M7 19v-3M17 19v-3M7 12.500h.01M17 12.500h.01', plane: 'M10.500 13.500 3 11l1.500-1.500 7.500 1 5.500-5.500a1.800 1.800 0 0 1 2.500 2.500L14.500 13l1 7.500L14 22l-2.500-7', train: 'M7 3.500h10a2 2 0 0 1 2 2V15a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V5.500a2 2 0 0 1 2-2ZM5 10.500h14M8.500 14h.01M15.500 14h.01M8 17l-2 3.500M16 17l2 3.500',
    bus: 'M5 5.500a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2V17H5ZM5 11h14M8 14.500h.01M16 14.500h.01M7.500 17v2.500M16.500 17v2.500', bike: 'c6 16 3.500|c18 16 3.500|M6 16l4-8h5l3 8M10 8l4 8M9 5.500h3', walk: 'c13 4.500 1.500|M9 21l2-6-2.500-2.500 1.500-4.500 3 1 2 3h3M11 15l3 2 1 4', food: 'M6 3v8a2 2 0 0 0 4 0V3M8 3v18M17 3c-2 1.500-3 4-3 7h3ZM17 3v18', coffee: 'M5 9h12v5a5 5 0 0 1-5 5h-2a5 5 0 0 1-5-5ZM17 10.500h1.500a2.500 2.500 0 0 1 0 5H17M8 3v2.500M12 3v2.500',
    gift: 'M4 9h16v4H4zM5.500 13v7.500h13V13M12 9v11.500M12 9S9 3.500 6.500 5.500 12 9 12 9Zm0 0s3-5.500 5.500-3.500S12 9 12 9Z', bell: 'M6.500 16.500V11a5.500 5.500 0 0 1 11 0v5.500l1.500 2H5ZM10 20.500h4', bolt: 'M13 2.500 5 13.500h6l-1 8 8-11h-6Z', fire: 'M12 21.500a6.500 6.500 0 0 0 6.500-6.500c0-4-3-5.500-3.500-9.500-3 1.500-4.500 4-4.500 6.500-1.500-.800-2-2-2-3.500C6.500 10.500 5.500 12.500 5.500 15A6.500 6.500 0 0 0 12 21.500Z', drop: 'M12 3s6.500 6.800 6.500 11.500a6.500 6.500 0 0 1-13 0C5.500 9.800 12 3 12 3Z', leaf: 'M5 19C5 10 10 5 20 4.500c0 10-5 15-13 14.500M5 19c2-5 5-8 9-10',
    book: 'M4.500 5a2 2 0 0 1 2-2H19v15H6.500a2 2 0 0 0-2 2ZM4.500 20a2 2 0 0 0 2 1.500H19', doc: 'M6 3h8l4.500 4.500V21H6ZM14 3v5h4.500M9 13h6M9 17h6', folder: 'M3.500 6.500h6l2 2.500h9v10h-17Z', image: 'M4 5h16v14H4zM4 16l4.500-4.500 4 4 3-3L20 17|c9 9.500 1.500', music: 'M9 18V5.500l10-2V16|c6.500 18 2.500|c16.500 16 2.500', video: 'M3.500 6.500h12v11h-12zM15.500 10.500l5-3v9l-5-3',
    code: 'M8.500 7.500 4 12l4.500 4.500M15.500 7.500 20 12l-4.500 4.500M13.500 5l-3 14', search: 'c11 11 6.500|M16 16l4.500 4.500', settings: 'c12 12 3|M12 3v2.500M12 18.500V21M3 12h2.500M18.500 12H21M5.600 5.600l1.800 1.800M16.600 16.600l1.800 1.800M5.600 18.400l1.800-1.800M16.600 7.400l1.800-1.800', lock: 'M6 11h12v9.500H6zM8.500 11V8a3.500 3.500 0 0 1 7 0v3', key: 'c8 15 4|M11 12.500 20 3.500M16.500 7l2.500 2.500', shield: 'M12 3l7.500 3v6c0 4.500-3 7.500-7.500 9.500C7.500 19.500 4.500 16.500 4.500 12V6Z',
    info: 'c12 12 9|M12 11v5.500M12 7.500h.01', warn: 'M12 3.500 21.500 20h-19ZM12 10v4.500M12 17.500h.01', flag: 'M5.500 21V4M5.500 4.500c5-2.500 7 2.500 13 0v9c-6 2.500-8-2.500-13 0', trophy: 'M8 4h8v5a4 4 0 0 1-8 0ZM8 6H4.500c0 3 1.500 4.500 3.500 4.500M16 6h3.500c0 3-1.500 4.500-3.500 4.500M12 13v4M8.500 20.500h7M10 17h4v3.500h-4z', pulse: 'M3 12h4l2.500-6 4 12 2.500-6h5', gym: 'M3.500 9.500v5M6.500 7v10M17.500 7v10M20.500 9.500v5M6.500 12h11', bed: 'M3 18.500V6M3 14h18v4.500M3 14V11h7a3 3 0 0 1 3 3M21 14v-1.500a3 3 0 0 0-3-3h-5',
    globe: 'c12 12 9|M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18', wifi: 'M2.500 9a14 14 0 0 1 19 0M5.500 12.500a9.500 9.500 0 0 1 13 0M8.500 16a5 5 0 0 1 7 0M12 19.500h.01', battery: 'M3 8h15.500v8H3zM21 11v2M6 11v2M9 11v2', bulb: 'M9 17.500h6M10 20.500h4M8.500 14.500a6 6 0 1 1 7 0c-.500 1-.500 2-.500 3h-6c0-1 0-2-.500-3Z', copy: 'M9 9h10.500v11.500H9zM5 15H4.500V3.500H15V5', send: 'M4 12 20.500 4 14 20.500 11.500 13.500Z', play: 'M7 4.500v15l12-7.500Z', pause: 'M7.500 5v14M16.500 5v14', refresh: 'M4.500 12a7.500 7.500 0 0 1 13-5l2 2M19.500 5v4h-4M19.500 12a7.500 7.500 0 0 1-13 5l-2-2M4.500 19v-4h4', external: 'M13.500 4.500H20v6.500M20 4.500l-9 9M18 13.500V20H4.500V6.500H11', bank: 'M3.500 9.500 12 4l8.500 5.500ZM5.500 10v7.500M10 10v7.500M14 10v7.500M18.500 10v7.500M3.500 20.500h17', pill: 'M10.500 3.500a4.900 4.900 0 0 1 7 7l-7 7a4.900 4.900 0 0 1-7-7ZM7 10.500l6.500 6.500', paw: 'c7 9 1.800|c12 6.500 1.800|c17 9 1.800|M12 12c-3 0-5.500 3-5 5.500s2.500 2 5 2 4.500.500 5-2-2-5.500-5-5.500Z', baby: 'c12 9 5.500|M9.500 9h.01M14.500 9h.01M10 11.500a2.500 2.500 0 0 0 4 0M7 18.500a5 5 0 0 1 10 0',
  };
  function icon(name, cls) {
    const n = str(name).trim(); if (!n) return null;
    const d = ICONS[n.toLowerCase()];
    if (!d) return /^[\w-]+$/.test(n) ? null : E('span', 'wu-emoji ' + (cls || ''), n); // an emoji or symbol is shown as it is
    const svg = V('svg', { viewBox: '0 0 24 24', class: 'wu-ic ' + (cls || ''), 'aria-hidden': 'true' });
    for (const part of d.split('|')) { if (part[0] === 'c') { const [cx, cy, r] = part.slice(1).split(' '); svg.append(V('circle', { cx, cy, r })); } else svg.append(V('path', { d: part.replace(/(\.\d)00/g, '$1') })); }
    return svg;
  }

  // ---- charts
  const series = (data) => { // [[label, v, v2…]] | [v, v, v] | {label: v}
    if (data && !Array.isArray(data) && typeof data === 'object') data = Object.entries(data);
    const rows = arr(data).map((r, i) => Array.isArray(r) ? { label: str(r[0]), vals: r.slice(1).map(num) } : (r && typeof r === 'object') ? { label: str(r.label ?? r.name ?? r.x ?? i + 1), vals: [num(r.value ?? r.v ?? r.y)] } : { label: '', vals: [num(r)] });
    return rows.filter((r) => r.vals.length && r.vals.some((v) => !isNaN(v))).map((r) => ({ label: r.label, vals: r.vals.map((v) => isNaN(v) ? 0 : v) }));
  };
  const COL = (i) => `var(--wu-c${(i % 8) + 1})`;
  function legend(names) { return names.length > 1 ? E('div', 'wu-legend', names.map((n, i) => { const d = E('i'); d.style.background = COL(i); return E('span', '', d, str(n)); })) : null; }
  function barChart(rows, p, stacked) {
    const n = rows[0]?.vals.length || 1, names = arr(p.series);
    const max = Math.max(1e-9, ...rows.map((r) => stacked ? r.vals.reduce((a, b) => a + Math.max(0, b), 0) : Math.max(...r.vals)));
    const wrap = E('div', 'wu-chart wu-bars' + (rows.length > 12 ? ' wu-dense' : ''));
    const plot = E('div', 'wu-plot'); plot.dir = 'ltr'; plot.style.height = (Number(p.h) || 132) + 'px';
    rows.forEach((r, ri) => {
      const col = E('div', 'wu-bcol'); const stack = E('div', 'wu-bstack' + (stacked ? ' wu-st' : ''));
      r.vals.forEach((v, i) => { const b = E('div', 'wu-bar'); b.style.height = Math.max(v > 0 ? 2 : 0, v / max * 100) + '%'; b.style.background = p.tone && n === 1 ? `var(--wu-${tone(p.tone) || 'acc'})` : COL(n === 1 && p.multi ? ri : i); b.style.animationDelay = ri * 25 + 'ms'; b.title = `${r.label}${names[i] ? ' · ' + names[i] : ''}: ${fmt(v)}${p.unit ? ' ' + p.unit : ''}`; AP(stack, b); });
      if (rows.length <= 8 && n === 1 && p.values !== false) AP(col, E('div', 'wu-bval', fmt(r.vals[0])));
      AP(col, stack, E('div', 'wu-blab', r.label)); AP(plot, col);
    });
    AP(wrap, plot); const lg = legend(names); if (lg) AP(wrap, lg); return wrap;
  }
  function lineChart(rows, p, area) {
    const n = rows[0]?.vals.length || 1, names = arr(p.series), W = 300, H = 100, pad = 4;
    const all = rows.flatMap((r) => r.vals); let lo = Math.min(...all), hi = Math.max(...all); if (p.zero || area && lo > 0 && lo < hi * 0.5) lo = Math.min(0, lo); if (hi === lo) { hi += 1; lo -= 1; }
    const x = (i) => rows.length < 2 ? W / 2 : pad + i * (W - 2 * pad) / (rows.length - 1), y = (v) => H - pad - (v - lo) / (hi - lo) * (H - 2 * pad);
    const svg = V('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'wu-lsvg' });
    for (const g of [0.25, 0.5, 0.75]) AP(svg, V('line', { x1: 0, x2: W, y1: H * g, y2: H * g, class: 'wu-grid' }));
    for (let s = 0; s < n; s++) {
      const pts = rows.map((r, i) => [x(i), y(r.vals[s] ?? 0)]);
      const d = pts.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('');
      if (area) { const a = V('path', { d: d + `L${pts[pts.length - 1][0].toFixed(1)} ${H}L${pts[0][0].toFixed(1)} ${H}Z`, class: 'wu-area' }); a.style.fill = COL(s); AP(svg, a); }
      const l = V('path', { d, class: 'wu-line', pathLength: 1 }); l.style.stroke = p.tone && n === 1 ? `var(--wu-${tone(p.tone) || 'acc'})` : COL(s); AP(svg, l);
    }
    const plot = E('div', 'wu-plot wu-lplot'); plot.dir = 'ltr'; plot.style.height = (Number(p.h) || 120) + 'px';
    const tip = E('div', 'wu-tip'); tip.hidden = true; const cur = E('div', 'wu-cur'); cur.hidden = true;
    const move = (ev) => { const b = svg.getBoundingClientRect(), cx = (ev.touches ? ev.touches[0].clientX : ev.clientX) - b.left; const i = Math.max(0, Math.min(rows.length - 1, Math.round((cx / b.width * W - pad) / ((W - 2 * pad) / Math.max(1, rows.length - 1))))); const r = rows[i]; cur.hidden = tip.hidden = false; cur.style.left = x(i) / W * 100 + '%'; tip.textContent = `${r.label}: ${r.vals.map((v, k) => (names[k] ? names[k] + ' ' : '') + fmt(v) + (p.unit ? ' ' + p.unit : '')).join(' · ')}`; tip.style.left = Math.max(12, Math.min(88, x(i) / W * 100)) + '%'; };
    const areaEl = E('div', 'wu-larea', svg, cur, tip);
    areaEl.addEventListener('pointermove', move); areaEl.addEventListener('pointerdown', move); areaEl.addEventListener('pointerleave', () => { cur.hidden = tip.hidden = true; });
    AP(plot, E('div', 'wu-yax', E('span', '', fmt(hi)), E('span', '', fmt((hi + lo) / 2)), E('span', '', fmt(lo))), areaEl);
    const wrap = E('div', 'wu-chart wu-linec', plot);
    const step = Math.max(1, Math.ceil((rows.length - 1) / 5)); const xl = E('div', 'wu-xax'); xl.dir = 'ltr'; const lastI = rows.length - 1; rows.forEach((r, i) => { if (i === lastI || (i % step === 0 && lastI - i >= step * 0.6)) AP(xl, E('span', '', r.label)); }); if (rows.some((r) => r.label)) AP(wrap, xl);
    const lg = legend(names); if (lg) AP(wrap, lg); return wrap;
  }
  function donut(rows, p, pie) {
    const total = rows.reduce((a, r) => a + Math.max(0, r.vals[0]), 0) || 1, R = 42, C = 2 * Math.PI * R, sw = pie ? 42 : 15, r0 = pie ? 21 : R;
    const svg = V('svg', { viewBox: '0 0 100 100', class: 'wu-donut' }); let off = 0; const c0 = 2 * Math.PI * r0;
    rows.slice(0, 8).forEach((r, i) => { const f = Math.max(0, r.vals[0]) / total; const c = V('circle', { cx: 50, cy: 50, r: r0, fill: 'none', 'stroke-width': sw, 'stroke-dasharray': `${Math.max(0, f * c0 - (pie ? 0 : 1.2)).toFixed(2)} ${c0.toFixed(2)}`, 'stroke-dashoffset': (-off * c0).toFixed(2), transform: 'rotate(-90 50 50)' }); c.style.stroke = COL(i); AP(c, V('title', {})); c.firstChild.textContent = `${r.label}: ${fmt(r.vals[0])}`; AP(svg, c); off += f; });
    const mid = E('div', 'wu-dmid'); if (!pie) AP(mid, E('b', '', str(p.center ?? fmt(total) + (p.unit ? ' ' + p.unit : ''))), p.label ? E('small', '', str(p.label)) : null);
    const lg = E('div', 'wu-dleg', rows.slice(0, 8).map((r, i) => { const d = E('i'); d.style.background = COL(i); return E('div', '', d, E('span', 'wu-grow', r.label), E('b', '', p.percent === false ? fmt(r.vals[0]) : Math.round(r.vals[0] / total * 100) + '%')); }));
    return E('div', 'wu-chart wu-donutc', E('div', 'wu-dwrap', svg, mid), lg);
  }
  function spark(vals, t, big) {
    vals = arr(vals).map(num).filter((v) => !isNaN(v)); if (vals.length < 2) return null;
    const W = 100, H = 30, lo = Math.min(...vals), hi = Math.max(...vals), sp = hi - lo || 1;
    const pts = vals.map((v, i) => [i * W / (vals.length - 1), H - 3 - (v - lo) / sp * (H - 6)]);
    const d = pts.map((q, i) => (i ? 'L' : 'M') + q[0].toFixed(1) + ' ' + q[1].toFixed(1)).join('');
    const svg = V('svg', { viewBox: `0 0 ${W} ${H}`, preserveAspectRatio: 'none', class: 'wu-spark' + (big ? ' wu-sparkbig' : '') });
    const tn = t || (vals[vals.length - 1] >= vals[0] ? 'ok' : 'bad'); svg.style.color = `var(--wu-${tn})`; svg.setAttribute('dir', 'ltr');
    AP(svg, V('path', { d: d + `L${W} ${H}L0 ${H}Z`, class: 'wu-area', fill: 'currentColor' }), V('path', { d, class: 'wu-line', stroke: 'currentColor', pathLength: 1 }));
    return svg;
  }
  function ring(value, max, p, gauge) {
    const v = num(value), m = num(max) || 100, f = Math.max(0, Math.min(1, isNaN(v) ? 0 : v / m)), R = 42, span = gauge ? 0.6667 : 1, C = 2 * Math.PI * R;
    const svg = V('svg', { viewBox: '0 0 100 100', class: 'wu-ring' }), rot = gauge ? 150 : -90;
    AP(svg, V('circle', { cx: 50, cy: 50, r: R, class: 'wu-rtrack', 'stroke-dasharray': `${(C * span).toFixed(1)} ${C.toFixed(1)}`, transform: `rotate(${rot} 50 50)` }));
    const a = V('circle', { cx: 50, cy: 50, r: R, class: 'wu-rfill', 'stroke-dasharray': `${(C * span * f).toFixed(1)} ${C.toFixed(1)}`, transform: `rotate(${rot} 50 50)` }); a.style.setProperty('--wu-len', (C * span * f).toFixed(1)); a.style.stroke = `var(--wu-${tone(p.tone) || 'acc'})`; AP(svg, a);
    const txt = p.text != null ? str(p.text) : (p.max != null ? fmt(v) : Math.round(f * 100) + '%');
    return E('div', 'wu-ringw' + (gauge ? ' wu-gauge' : ''), svg, E('div', 'wu-rmid', E('b', '', txt), p.unit ? E('small', '', str(p.unit)) : null));
  }
  const WX = { sun: 'sun', sunny: 'sun', clear: 'sun', moon: 'moon', night: 'moon', cloud: 'cloud', cloudy: 'cloud', clouds: 'cloud', overcast: 'cloud', partly: 'partly', 'partly-cloudy': 'partly', rain: 'rain', rainy: 'rain', showers: 'rain', drizzle: 'rain', storm: 'storm', thunder: 'storm', snow: 'snow', wind: 'wind', windy: 'wind', fog: 'fog', mist: 'fog', haze: 'fog' };

  // ---- the renderer
  function render(src, opts) {
    opts = opts || {};
    const st = opts.state || (opts.state = {}); // survives re-renders while the model is still writing
    const parsed = typeof src === 'string' ? parse(src) : src;
    const tree = resolve(parsed.root, opts.data, null);
    const rootEl = E('div', 'wu' + (opts.fresh ? ' wu-fresh' : '') + (opts.compact ? ' wu-compact' : '')); rootEl.dir = opts.dir || 'auto';
    if (st.locked) rootEl.classList.add('wu-locked');
    let uid = 0; const nextId = () => 'n' + (uid++);
    const act = (el, p, extra) => { // makes an element do what its say= / open= / copy= says
      const a = p.say != null ? { type: 'say', value: str(p.say) } : p.open != null ? { type: 'open', value: safeUrl(p.open) } : p.copy != null ? { type: 'copy', value: str(p.copy) } : extra || null;
      if (!a || !a.value && a.type !== 'submit') return false;
      el.classList.add('wu-act'); el.dataset.act = a.type; el.dataset.val = a.value || ''; if (el.tagName !== 'BUTTON' && el.tagName !== 'A') { el.tabIndex = 0; el.setAttribute('role', 'button'); }
      const go = (ev) => {
        if (ev.type === 'keydown' && ev.key !== 'Enter' && ev.key !== ' ') return; ev.preventDefault(); ev.stopPropagation();
        if (a.type === 'copy') { try { navigator.clipboard.writeText(a.value); } catch (e) {} el.classList.add('wu-copied'); setTimeout(() => el.classList.remove('wu-copied'), 1400); if (opts.onAction) opts.onAction({ type: 'copy', value: a.value }); return; }
        if (a.type === 'open') { if (opts.onAction && opts.onAction({ type: 'open', value: a.value }) === true) return; window.open(a.value, '_blank', 'noopener,noreferrer'); return; }
        if (st.locked || opts.readonly) return;
        if (a.type === 'say') { el.classList.add('wu-picked'); st.picked = el.dataset.k; lock(); if (opts.onAction) opts.onAction({ type: 'say', value: a.value }); }
      };
      el.addEventListener('click', go); el.addEventListener('keydown', go); return true;
    };
    const lock = () => { st.locked = true; rootEl.classList.add('wu-locked'); };
    const kids = (n, into) => { for (const k of n.kids) { const e = build(k, n); if (e) AP(into, e); } return into; };
    const head = (title, sub, ic, right) => (title || sub || ic || right) ? E('div', 'wu-head', ic ? E('span', 'wu-hic', icon(ic)) : null, E('div', 'wu-grow', title ? E('div', 'wu-h', inline(title)) : null, sub ? E('div', 'wu-sub', inline(sub)) : null), right || null) : null;
    const badge = (t, tn) => { const b = E('span', 'wu-badge', str(t)); if (tone(tn)) b.dataset.tone = tone(tn); return b; };
    const delta = (d, invert) => { if (d == null || d === '') return null; const s = str(d).trim(), v = num(s), up = /^[+▲↑]/.test(s) || v > 0 && !/^[-−▼↓]/.test(s), down = /^[-−▼↓]/.test(s) || v < 0; const e = E('span', 'wu-delta', (up ? '▲ ' : down ? '▼ ' : '') + s.replace(/^[+\-−▲▼↑↓]\s*/, '')); e.dir = 'ltr'; e.dataset.tone = !up && !down || v === 0 ? 'mute' : (up !== !!invert ? 'ok' : 'bad'); return e; };
    const stars = (v, max) => { const w = E('span', 'wu-stars'); w.dir = 'ltr'; const m = Number(max) || 5, x = num(v) || 0; for (let i = 1; i <= m; i++) { const s = E('span', 'wu-star', '★'); const f = Math.max(0, Math.min(1, x - (i - 1))); s.style.setProperty('--f', (f * 100) + '%'); AP(w, s); } w.title = `${x}/${m}`; return w; };
    const field = (label, ctl, hint) => E('label', 'wu-field', label ? E('span', 'wu-flab', str(label)) : null, ctl, hint ? E('small', '', str(hint)) : null);

    function build(n, parent) {
      const a = n.args, p = n.props, k = nextId(); let e = null;
      switch (n.name) {
        // ---------------- layout
        case 'card': { e = E('section', 'wu-card'); if (tone(p.tone)) e.dataset.tone = tone(p.tone); const h = head(a[0] ?? p.title, a[1] ?? p.sub, p.icon, p.badge != null ? badge(p.badge, p.badgetone || p.tone) : null); if (h) AP(e, h); kids(n, e); if (p.foot) AP(e, E('div', 'wu-foot', inline(p.foot))); break; }
        case 'section': { e = E('div', 'wu-section'); if (a[0]) AP(e, E('div', 'wu-sech', inline(a[0]))); kids(n, e); break; }
        case 'row': { e = kids(n, E('div', 'wu-row' + (p.wrap === false ? ' wu-nowrap' : ''))); if (p.align) e.style.alignItems = { top: 'flex-start', center: 'center', bottom: 'flex-end' }[p.align] || ''; if (p.between) e.style.justifyContent = 'space-between'; break; }
        case 'col': case 'stack': e = kids(n, E('div', 'wu-col')); break;
        case 'grid': case 'stats': { e = kids(n, E('div', 'wu-grid')); const c = Math.max(1, Math.min(4, Number(a[0] ?? p.cols) || (n.name === 'stats' ? Math.min(3, n.kids.length || 1) : 2))); e.style.setProperty('--cols', c); e.dataset.cols = c; break; }
        case 'divider': case 'hr': e = E('hr', 'wu-hr'); break;
        case 'spacer': e = E('div', 'wu-spacer'); break;
        case 'tabs': {
          const tabs = n.kids.filter((c) => c.name === 'tab'); if (!tabs.length) { e = kids(n, E('div', 'wu-col')); break; }
          let cur = Math.min(tabs.length - 1, st[k] ?? 0); const bar = E('div', 'wu-tabs'), body = E('div', 'wu-tabbody'); bar.setAttribute('role', 'tablist');
          const showTab = (i) => { cur = st[k] = i; [...bar.children].forEach((b, j) => { b.classList.toggle('wu-on', j === i); b.setAttribute('aria-selected', j === i); }); body.replaceChildren(); kids(tabs[i], body); };
          tabs.forEach((t, i) => { const b = E('button', 'wu-tab', t.props.icon ? icon(t.props.icon) : null, inline(t.args[0] ?? i + 1)); b.type = 'button'; b.setAttribute('role', 'tab'); b.onclick = () => showTab(i); AP(bar, b); });
          e = E('div', 'wu-tabsw', bar, body); showTab(cur); break;
        }
        case 'fold': case 'accordion': case 'details': {
          if (n.name === 'accordion') { e = kids(n, E('div', 'wu-acc')); break; }
          e = E('details', 'wu-fold'); e.open = st[k] ?? !!p.open; e.addEventListener('toggle', () => { st[k] = e.open; });
          AP(e, E('summary', '', p.icon ? icon(p.icon) : null, E('span', 'wu-grow', inline(a[0] ?? '…')), p.value != null ? E('span', 'wu-mute', str(p.value)) : null)); kids(n, e.appendChild(E('div', 'wu-foldbody'))); break;
        }
        case 'carousel': case 'slides': e = kids(n, E('div', 'wu-carousel')); break;
        // ---------------- text
        case 'title': case 'h': case 'heading': e = E('div', 'wu-title' + (p.size === 'sm' || a[2] === 'sm' ? ' wu-sm' : ''), p.icon ? icon(p.icon) : null, E('div', 'wu-grow', inline(a[0]), (a[1] ?? p.sub) ? E('div', 'wu-sub', inline(a[1] ?? p.sub)) : null)); break;
        case 'text': case 'p': { e = E('p', 'wu-p' + (p.muted || p.tone === 'muted' ? ' wu-mute' : '') + (p.small ? ' wu-small' : ''), inline(a.map(str).join(' '))); break; }
        case 'note': case 'callout': case 'tip': case 'alert': { const t = tone(p.tone || (n.name === 'tip' ? 'info' : a[1] && tone(a[1]) ? a[1] : 'info')) || 'info'; e = E('div', 'wu-note'); e.dataset.tone = t; AP(e, E('span', 'wu-nic', icon(p.icon || { ok: 'check', warn: 'warn', bad: 'warn', info: 'info', acc: 'bulb' }[t] || 'info')), E('div', 'wu-grow', p.title ? E('b', '', str(p.title)) : null, inline(a[0]))); kids(n, e.lastChild); break; }
        case 'quote': e = E('blockquote', 'wu-quote', inline(a[0]), (a[1] ?? p.by) ? E('cite', '', '— ' + str(a[1] ?? p.by)) : null); break;
        case 'code': { const pre = E('pre', 'wu-code'); pre.dir = 'ltr'; AP(pre, E('code', '', str(a[0]))); const b = E('button', 'wu-copy', icon('copy')); b.type = 'button'; b.title = 'Copy'; act(b, { copy: str(a[0]) }); e = E('div', 'wu-codew', pre, b); break; }
        case 'badge': e = badge(a[0], p.tone ?? a[1]); break;
        case 'badges': case 'tags': e = E('div', 'wu-chips', arr(a[0]).map((x) => Array.isArray(x) ? badge(x[0], x[1]) : badge(x, p.tone))); break;
        case 'kv': { e = E('div', 'wu-kv', E('span', 'wu-k', p.icon ? icon(p.icon) : null, inline(a[0])), E('span', 'wu-v', inline(a[1]), p.badge != null ? badge(p.badge, p.tone) : null)); if (tone(p.tone) && p.badge == null) e.lastChild.dataset.tone = tone(p.tone); if (p.copy != null) act(e, p); break; }
        case 'link': { const u = safeUrl(a[1] ?? p.url ?? p.open); e = E('a', 'wu-link', icon(p.icon || 'external'), E('span', 'wu-grow', E('b', '', str(a[0] || u)), p.sub ? E('small', '', str(p.sub)) : (u ? E('small', '', u.replace(/^https?:\/\/(www\.)?/, '').split('/')[0]) : null))); e.dir = 'auto'; if (u) { e.href = u; e.target = '_blank'; e.rel = 'noopener'; } break; }
        case 'sources': e = E('div', 'wu-sources', arr(a[0]).map((x, i) => { const u = safeUrl(Array.isArray(x) ? x[1] : x), t = Array.isArray(x) ? x[0] : str(x).replace(/^https?:\/\/(www\.)?/, '').split('/')[0]; const l = E('a', 'wu-src', E('i', '', i + 1), str(t)); if (u) { l.href = u; l.target = '_blank'; l.rel = 'noopener noreferrer'; } return l; })); break;
        // ---------------- metrics
        case 'stat': case 'metric': case 'kpi': {
          e = E('div', 'wu-stat'); if (tone(p.tone)) e.dataset.tone = tone(p.tone);
          const lab = a[1] ?? p.label; AP(e, E('div', 'wu-slab', p.icon ? icon(p.icon) : null, lab ? inline(lab) : null));
          const val = E('div', 'wu-sval', E('bdi', '', fmt(a[0])), p.unit ? E('small', '', str(p.unit)) : null); if ((fmt(a[0]) + str(p.unit || '')).length > 8) e.dataset.long = 1; AP(e, E('div', 'wu-srow', val, delta(p.delta, p.invert)));
          if (p.sub) AP(e, E('div', 'wu-sub', inline(p.sub))); const sp = spark(p.spark, tone(p.tone)); if (sp) AP(e, sp);
          if (p.progress != null) { const pr = E('div', 'wu-pbar'); const f = E('i'); f.style.width = Math.max(0, Math.min(100, num(p.progress))) + '%'; AP(pr, f); AP(e, pr); }
          act(e, p); break;
        }
        case 'progress': case 'bar': case 'meter': {
          const v = num(a[0]), m = num(p.max ?? (n.name === 'meter' ? a[1] : null)) || 100, f = Math.max(0, Math.min(1, v / m)), lab = n.name === 'meter' ? (a[2] ?? p.label) : (a[1] ?? p.label);
          let t = tone(p.tone); if (!t && n.name === 'meter') t = f > 0.9 ? 'bad' : f > 0.7 ? 'warn' : 'acc';
          const b = E('div', 'wu-pbar'), fill = E('i'); fill.style.width = f * 100 + '%'; if (t) fill.style.background = `var(--wu-${t})`; AP(b, fill);
          const pt = E('b', '', p.text != null ? str(p.text) : (p.max != null || n.name === 'meter' ? `${fmt(v)} / ${fmt(m)}${p.unit ? ' ' + p.unit : ''}` : Math.round(f * 100) + '%')); pt.dir = 'ltr'; e = E('div', 'wu-prog', E('div', 'wu-plab', lab ? E('span', 'wu-grow', inline(lab)) : E('span', 'wu-grow'), pt), b); break;
        }
        case 'ring': case 'gauge': { const lab = a[1] ?? p.label; e = E('div', 'wu-ringc', ring(a[0], p.max, p, n.name === 'gauge'), lab ? E('div', 'wu-rlab', inline(lab)) : null, p.sub ? E('div', 'wu-sub', inline(p.sub)) : null); break; }
        case 'rating': e = E('div', 'wu-rating', stars(a[0], p.max), E('b', '', fmt(num(a[0]))), (a[1] ?? p.label) ? E('span', 'wu-mute', inline(a[1] ?? p.label)) : null, p.count != null ? E('span', 'wu-mute', `(${fmt(p.count)})`) : null); break;
        case 'segments': case 'split': { const rows = series(a[0]); const total = rows.reduce((s, r) => s + Math.max(0, r.vals[0]), 0) || 1; const b = E('div', 'wu-seg'); rows.forEach((r, i) => { const s = E('i'); s.style.width = r.vals[0] / total * 100 + '%'; s.style.background = COL(i); s.title = `${r.label}: ${fmt(r.vals[0])}`; AP(b, s); }); e = E('div', 'wu-segw', (a[1] ?? p.label) ? E('div', 'wu-slab', inline(a[1] ?? p.label)) : null, b, E('div', 'wu-legend', rows.map((r, i) => { const d = E('i'); d.style.background = COL(i); return E('span', '', d, r.label + ' ', E('b', '', Math.round(r.vals[0] / total * 100) + '%')); }))); break; }
        case 'barlist': case 'rank': { const rows = series(a[0]); const max = Math.max(1e-9, ...rows.map((r) => r.vals[0])); e = E('div', 'wu-barlist', rows.slice(0, Number(p.max) || 12).map((r, i) => { const f = E('i'); f.style.width = Math.max(2, r.vals[0] / max * 100) + '%'; if (p.multi) f.style.background = COL(i); else if (tone(p.tone)) f.style.background = `var(--wu-${tone(p.tone)})`; return E('div', 'wu-bl', f, E('span', 'wu-grow', r.label), E('b', '', fmt(r.vals[0]) + (p.unit ? ' ' + p.unit : ''))); })); break; }
        case 'tracker': { const cells = arr(a[0]); e = E('div', 'wu-trackw', (a[1] ?? p.label) ? E('div', 'wu-plab', E('span', 'wu-grow', inline(a[1] ?? p.label)), p.value != null ? E('b', '', str(p.value)) : null) : null, (() => { const t = E('div', 'wu-track', cells.slice(-60).map((c) => { const i = E('i'); const t = Array.isArray(c) ? c[0] : c; i.dataset.tone = tone(t === 1 || t === true ? 'ok' : t === 0 || t === false ? 'bad' : t) || 'mute'; if (Array.isArray(c) && c[1]) i.title = str(c[1]); return i; })); t.dir = 'ltr'; return t; })()); break; }
        case 'heat': case 'heatmap': { const vals = arr(a[0]).map(num), mx = Math.max(1e-9, ...vals.filter((v) => !isNaN(v))); e = E('div', 'wu-heat', vals.map((v) => { const i = E('i'); i.style.setProperty('--o', isNaN(v) ? 0 : (0.12 + 0.88 * v / mx).toFixed(2)); i.title = fmt(v); return i; })); e.style.setProperty('--cols', Number(p.cols) || 7); e.dir = 'ltr'; break; }
        case 'chart': case 'spark': case 'graph': {
          let type = n.name === 'spark' ? 'spark' : str(typeof a[0] === 'string' ? a[0] : p.type || 'bar').toLowerCase(); const data = typeof a[0] === 'string' ? a[1] : a[0];
          if (type === 'spark' || type === 'sparkline') { e = E('div', 'wu-chart', spark(arr(data).map((x) => Array.isArray(x) ? x[x.length - 1] : x), tone(p.tone), true)); break; }
          const rows = series(data); if (!rows.length) { e = E('div', 'wu-empty', '—'); break; }
          const c = type === 'line' ? lineChart(rows, p, false) : type === 'area' ? lineChart(rows, p, true) : type === 'donut' ? donut(rows, p, false) : type === 'pie' ? donut(rows, p, true) : type === 'stack' || type === 'stacked' ? barChart(rows, p, true) : type === 'hbar' ? null : barChart(rows, p, false);
          if (!c) { e = build({ name: 'barlist', args: [data], props: p, kids: [] }); } else e = c;
          if (p.title) { const w = E('div', 'wu-chartw', E('div', 'wu-slab', inline(p.title), p.unit ? E('span', 'wu-mute', ' · ' + str(p.unit)) : null), e); e = w; }
          break;
        }
        // ---------------- lists
        case 'list': e = kids(n, E('div', 'wu-list' + (p.divided === false ? '' : ' wu-div'))); break;
        case 'item': case 'li': {
          e = E('div', 'wu-item'); const lead = p.img ? (() => { const u = imgUrl(p.img); if (!u) return null; return XI.image(u, { cls: 'wu-thumb', size: 'dot' }); })() : p.icon ? E('span', 'wu-iic', icon(p.icon)) : p.n != null ? E('span', 'wu-inum', str(p.n)) : null; if (tone(p.tone) && lead) lead.dataset.tone = tone(p.tone);
          AP(e, lead, E('div', 'wu-grow', E('div', 'wu-it', inline(a[0])), (a[1] ?? p.sub) ? E('div', 'wu-sub', inline(a[1] ?? p.sub)) : null), (p.value != null || p.badge != null) ? E('div', 'wu-iend', p.value != null ? E('b', '', fmt(p.value)) : null, p.badge != null ? badge(p.badge, p.tone) : null, p.delta != null ? delta(p.delta) : null) : null);
          if (act(e, p)) AP(e, E('span', 'wu-chev', '›')); if (n.kids.length) kids(n, e.children[lead ? 1 : 0]); break;
        }
        case 'steps': case 'timeline': {
          const cur = p.current != null ? Number(p.current) : null; e = E('ol', 'wu-steps' + (n.name === 'timeline' ? ' wu-tl' : ''));
          n.kids.forEach((c, i) => { const stt = str(c.props.state || (cur != null ? (i + 1 < cur ? 'done' : i + 1 === cur ? 'now' : 'todo') : n.name === 'timeline' ? 'done' : 'todo')); const li = E('li', 'wu-step'); li.dataset.state = stt === 'current' || stt === 'active' ? 'now' : stt; AP(li, E('span', 'wu-dot', stt === 'done' && n.name !== 'timeline' ? icon('check') : c.props.icon ? icon(c.props.icon) : n.name === 'timeline' ? null : String(i + 1)), E('div', 'wu-grow', E('div', 'wu-it', inline(c.args[0]), c.props.time ? E('span', 'wu-time', str(c.props.time)) : null), (c.args[1] ?? c.props.sub) ? E('div', 'wu-sub', inline(c.args[1] ?? c.props.sub)) : null)); if (c.kids.length) kids(c, li.lastChild); AP(e, li); });
          break;
        }
        case 'table': case 'compare': {
          const cols = arr(a[0]).map(str), rows = arr(a[1]).filter(Array.isArray), best = p.best != null && Number(p.best) > 0 ? Number(p.best) : null; let sort = st[k] || null;
          const numeric = cols.map((c, ci) => rows.length > 0 && rows.every((r) => r[ci] == null || r[ci] === '' || typeof r[ci] === 'number' || /^[\s₪$€£+\-−]?[\d.,]+\s*[%₪$€£\w°/]{0,6}$/.test(str(r[ci]))));
          const cell = (v) => v === true ? E('span', 'wu-yes', icon('check')) : v === false ? E('span', 'wu-no', '—') : Array.isArray(v) ? badge(v[0], v[1]) : inline(typeof v === 'number' ? fmt(v) : v);
          const tb = E('tbody'); const draw = () => { const rs = sort ? [...rows].sort((x, y) => { const A = x[sort.c], B = y[sort.c], d = numeric[sort.c] ? num(A) - num(B) : str(A).localeCompare(str(B)); return sort.d * d; }) : rows; tb.replaceChildren(...rs.slice(0, Number(p.max) || 40).map((r) => E('tr', '', cols.map((c, ci) => { const td = E(ci === 0 && n.name === 'compare' ? 'th' : 'td', (numeric[ci] && ci > 0 ? 'wu-num' : '') + (best === ci ? ' wu-best' : ''), cell(r[ci])); return td; })))); };
          const thead = E('thead', '', E('tr', '', cols.map((c, ci) => { const th = E('th', (numeric[ci] && ci > 0 ? 'wu-num' : '') + (best === ci ? ' wu-best' : ''), str(c)); if (p.sort !== false && rows.length > 2) { th.classList.add('wu-sort'); th.onclick = () => { sort = st[k] = sort && sort.c === ci ? (sort.d === 1 ? { c: ci, d: -1 } : null) : { c: ci, d: 1 }; [...thead.querySelectorAll('th')].forEach((x, j) => { x.dataset.sort = sort && sort.c === j ? (sort.d === 1 ? 'asc' : 'desc') : ''; }); draw(); }; } return th; })));
          draw(); e = E('div', 'wu-tablew', E('table', 'wu-table' + (n.name === 'compare' ? ' wu-cmp' : ''), cols.length ? thead : null, tb)); break;
        }
        case 'proscons': case 'pros': { const pros = arr(p.pros ?? a[0]), cons = arr(p.cons ?? a[1]); const colm = (items, cls, sign, t) => E('div', 'wu-pc ' + cls, t ? E('div', 'wu-slab', str(t)) : null, items.map((x) => E('div', 'wu-pci', E('i', '', sign), inline(x)))); e = E('div', 'wu-proscons', colm(pros, 'wu-pro', '+', p.protitle), colm(cons, 'wu-con', '−', p.contitle)); break; }
        case 'checklist': case 'todo': {
          const items = n.kids.filter((c) => c.name === 'check' || c.name === 'item'); const done = st[k] || (st[k] = items.map((c) => !!(c.props.done || c.props.checked))); const count = E('b');
          const upd = () => { count.textContent = `${done.filter(Boolean).length}/${items.length}`; };
          e = E('div', 'wu-checks', (a[0] ?? p.title) ? E('div', 'wu-plab', E('span', 'wu-grow', inline(a[0] ?? p.title)), count) : null, items.map((c, i) => { const cb = E('input'); cb.type = 'checkbox'; cb.checked = !!done[i]; const row = E('label', 'wu-check' + (done[i] ? ' wu-done' : ''), cb, E('span', 'wu-box', icon('check')), E('div', 'wu-grow', E('div', 'wu-it', inline(c.args[0])), (c.args[1] ?? c.props.sub) ? E('div', 'wu-sub', inline(c.args[1] ?? c.props.sub)) : null)); cb.onchange = () => { done[i] = cb.checked; row.classList.toggle('wu-done', cb.checked); upd(); if (opts.onState) opts.onState(st); }; return row; }));
          upd(); if (p.say != null) { const b = E('button', 'wu-btn', str(p.submit || '✓')); b.type = 'button'; b.onclick = () => { if (st.locked) return; lock(); if (opts.onAction) opts.onAction({ type: 'say', value: str(p.say).replace(/\{done\}/g, items.filter((c, i) => done[i]).map((c) => str(c.args[0])).join(', ')).replace(/\{left\}/g, items.filter((c, i) => !done[i]).map((c) => str(c.args[0])).join(', ')) }); }; AP(e, b); } break;
        }
        // ---------------- media
        case 'image': case 'img': { const u = imgUrl(a[0] ?? p.src); if (!u) break; const im = XI.image(u, { alt: str(p.alt ?? a[1] ?? ''), say: !(a[1] ?? p.caption) }); e = E('figure', 'wu-img', im, (a[1] ?? p.caption) ? E('figcaption', '', inline(a[1] ?? p.caption)) : null); if (p.ratio) im.style.aspectRatio = str(p.ratio).replace(':', '/'); if (p.open) act(e, p); break; }
        case 'gallery': e = E('div', 'wu-gallery', arr(a[0]).map((x) => { const u = imgUrl(Array.isArray(x) ? x[0] : x); if (!u) return null; return XI.image(u, { alt: Array.isArray(x) ? str(x[1]) : '', size: 'cell' }); })); break;
        case 'avatar': { // avatar "Name" "https://…/face.png" sub="…" — the picture may come first, or as src=; an address is never shown as the name
          const pos = [a[0], a[1]].map((x) => (x == null || typeof x === 'object' ? '' : str(x).trim())), isAddr = (x) => /^(https?:|data:|blob:|\/api\/|www\.)/i.test(x) || /\.(png|jpe?g|gif|webp|svg|avif)(\?|#|$)/i.test(x);
          const u = imgUrl(p.src ?? pos.find((x) => imgUrl(x)) ?? ''); let nm = str(p.name ?? pos.find((x) => x && !isAddr(x)) ?? '').trim(); if (isAddr(nm)) nm = ''; const av = E('span', 'wu-av'); if (u) AP(av, XI.image(u, { size: 'dot' })); else av.textContent = nm ? nm.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase() : '?'; e = E('div', 'wu-avrow', av, nm || p.sub ? E('div', 'wu-grow', nm ? E('div', 'wu-it', nm) : null, p.sub ? E('div', 'wu-sub', inline(p.sub)) : null) : null); break; }
        case 'icon': e = E('span', 'wu-bigic', icon(a[0])); if (tone(p.tone)) e.dataset.tone = tone(p.tone); break;
        case 'map': case 'place': {
          const q = p.q ?? p.addr ?? a[0], u = p.lat != null && p.lng != null ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(p.lat + ',' + p.lng)}` : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(str(q))}`;
          e = E('div', 'wu-place', E('span', 'wu-hic', icon('pin')), E('div', 'wu-grow', E('div', 'wu-it', inline(a[0])), E('div', 'wu-sub', [p.addr, p.dist, p.open != null && typeof p.open !== 'boolean' ? null : null].filter(Boolean).map(str).join(' · ')), E('div', 'wu-metarow', p.rating != null ? E('span', 'wu-rating', stars(p.rating), E('b', '', fmt(num(p.rating)))) : null, p.hours ? badge(p.hours, /closed|סגור/i.test(str(p.hours)) ? 'bad' : 'ok') : null, p.price ? E('span', 'wu-mute', str(p.price)) : null)), E('span', 'wu-chev', '›'));
          act(e, {}, { type: 'open', value: u }); break;
        }
        // ---------------- domain cards
        case 'weather': {
          e = E('section', 'wu-card wu-weather'); const ic = WX[str(p.icon ?? a[1]).toLowerCase()] || (ICONS[str(p.icon).toLowerCase()] ? str(p.icon).toLowerCase() : null);
          AP(e, E('div', 'wu-wnow', E('div', 'wu-grow', p.place ? E('div', 'wu-sub', inline(p.place)) : null, E('div', 'wu-wtemp', E('bdi', '', str(a[0]))), E('div', 'wu-wcond', inline(p.cond ?? (WX[str(a[1]).toLowerCase()] ? '' : a[1]) ?? ''), (str(p.hi) || str(p.lo)) ? E('span', 'wu-mute', ' · ' + [str(p.hi) ? '↑' + str(p.hi) : '', str(p.lo) ? '↓' + str(p.lo) : ''].filter(Boolean).join(' ')) : null)), ic ? E('span', 'wu-wic', icon(ic)) : (p.icon ? E('span', 'wu-wic', icon(p.icon)) : null)));
          const strip = (list, cls) => arr(list).length ? E('div', 'wu-wstrip ' + cls, arr(list).slice(0, 8).map((d) => { d = arr(d); const i2 = WX[str(d[d.length - 1]).toLowerCase()]; return E('div', '', E('small', '', str(d[0])), i2 ? icon(i2) : null, E('b', '', str(d[1])), d.length > 3 || (d.length === 3 && !i2) ? E('small', 'wu-mute', str(d[2])) : null); })) : null;
          const metas = [p.rain != null ? ['drop', p.rain] : null, p.wind != null ? ['wind', p.wind] : null, p.humidity != null ? ['cloud', p.humidity] : null, p.uv != null ? ['sun', 'UV ' + p.uv] : null].filter(Boolean); if (metas.length) AP(e, E('div', 'wu-metarow', metas.map((m) => E('span', 'wu-meta', icon(m[0]), str(m[1])))));
          AP(e, strip(p.hours, 'wu-hours'), strip(p.days, 'wu-days')); kids(n, e); break;
        }
        case 'event': {
          const d = str(p.date ?? a[1]); let mon = '', day = d; const dt = /^\d{4}-\d\d-\d\d/.test(d) ? new Date(d.slice(0, 10) + 'T12:00:00') : null; if (dt && !isNaN(dt)) { mon = dt.toLocaleDateString(opts.lang || document.documentElement.lang || undefined, { month: 'short' }); day = String(dt.getDate()); } else { const m = /^(\d{1,2})[\s./-]+(\S+)/.exec(d); if (m) { day = m[1]; mon = m[2]; } }
          e = E('div', 'wu-event', d ? E('div', 'wu-date', E('small', '', mon), E('b', '', day.length > 3 ? day.slice(0, 3) : day)) : null, E('div', 'wu-grow', E('div', 'wu-it', inline(a[0])), E('div', 'wu-metarow', p.time ? E('span', 'wu-meta', icon('clock'), str(p.time)) : null, p.place ? E('span', 'wu-meta', icon('pin'), str(p.place)) : null, p.with ? E('span', 'wu-meta', icon('users'), str(p.with)) : null), p.sub ? E('div', 'wu-sub', inline(p.sub)) : null)); if (p.badge != null) AP(e, badge(p.badge, p.tone)); if (n.kids.length) kids(n, e.children[e.children.length - (p.badge != null ? 2 : 1)]); act(e, p); break;
        }
        case 'contact': case 'person': {
          const nm = str(a[0]), u = imgUrl(p.src ?? p.img); const av = E('span', 'wu-av wu-avl'); if (u) AP(av, XI.image(u, { size: 'dot' })); else av.textContent = nm.split(/\s+/).map((w) => w[0]).slice(0, 2).join('').toUpperCase();
          const acts = E('div', 'wu-cacts'); const add = (ic, url, t) => { if (!url) return; const l = E('a', 'wu-ibtn', icon(ic)); l.href = url; l.title = t; l.target = '_blank'; l.rel = 'noopener noreferrer'; AP(acts, l); };
          add('phone', p.phone ? 'tel:' + str(p.phone).replace(/[^\d+]/g, '') : '', str(p.phone)); add('mail', p.email ? 'mailto:' + str(p.email) : '', str(p.email)); add('globe', safeUrl(p.url), str(p.url));
          e = E('div', 'wu-contact', av, E('div', 'wu-grow', E('div', 'wu-it', nm), (a[1] ?? p.role) ? E('div', 'wu-sub', inline(a[1] ?? p.role)) : null, E('div', 'wu-sub wu-ltr', [p.phone, p.email].filter(Boolean).map(str).join(' · '))), acts); if (n.kids.length) kids(n, e.children[1]); break;
        }
        case 'product': {
          const u = imgUrl(p.img ?? p.src); const im = u ? XI.image(u, { cls: 'wu-pimg', size: 'cell' }) : null;
          const body = E('div', 'wu-grow', p.badge != null ? badge(p.badge, p.tone || 'accent') : null, E('div', 'wu-it wu-clamp', inline(a[0])), (a[1] ?? p.sub) ? E('div', 'wu-sub wu-clamp', inline(a[1] ?? p.sub)) : null, p.rating != null ? E('div', 'wu-rating', stars(p.rating), E('b', '', fmt(num(p.rating))), p.count != null ? E('span', 'wu-mute', `(${fmt(p.count)})`) : null) : null, E('div', 'wu-price', E('b', '', E('bdi', '', str(p.price ?? ''))), p.was != null ? E('s', '', E('bdi', '', str(p.was))) : null, p.off != null ? badge(p.off, 'ok') : null));
          e = E('div', 'wu-product' + (im ? '' : ' wu-noimg'), im, body); kids(n, body); act(e, p); break;
        }
        case 'flight': case 'trip': case 'route': {
          const st2 = str(p.status || ''); const mid = E('div', 'wu-fmid', E('small', '', str(p.dur ?? p.duration ?? '')), E('div', 'wu-fline', E('i'), icon(n.name === 'flight' ? 'plane' : (ICONS[str(p.icon)] ? p.icon : 'right')), E('i')), E('small', '', str(p.stops ?? p.via ?? '')));
          e = E('div', 'wu-flight', E('div', 'wu-fhead', E('span', 'wu-grow', [p.code, p.airline ?? p.by, p.date].filter(Boolean).map(str).join(' · ')), st2 ? badge(st2, p.tone || (/delay|cancel|איחור|בוטל/i.test(st2) ? 'bad' : /board|on time|בזמן|עלייה/i.test(st2) ? 'ok' : 'info')) : null), E('div', 'wu-fbody', E('div', 'wu-fend', E('b', '', str(a[0])), E('span', '', str(p.dep ?? '')), p.fromname ? E('small', '', str(p.fromname)) : null), mid, E('div', 'wu-fend wu-fto', E('b', '', str(a[1])), E('span', '', str(p.arr ?? '')), p.toname ? E('small', '', str(p.toname)) : null)), (p.gate != null || p.seat != null || p.terminal != null || p.price != null) ? E('div', 'wu-metarow', p.terminal != null ? E('span', 'wu-meta', 'T' + str(p.terminal)) : null, p.gate != null ? E('span', 'wu-meta', 'Gate ' + str(p.gate)) : null, p.seat != null ? E('span', 'wu-meta', 'Seat ' + str(p.seat)) : null, p.price != null ? E('b', 'wu-fprice', E('bdi', '', str(p.price))) : null) : null); e.querySelector('.wu-fbody').dir = 'ltr'; kids(n, e); act(e, p); break;
        }
        case 'recipe': {
          e = E('section', 'wu-card wu-recipe'); const u = imgUrl(p.img); if (u) AP(e, XI.image(u, { cls: 'wu-rimg', size: 'cell' }));
          AP(e, E('div', 'wu-h', inline(a[0])), E('div', 'wu-metarow', p.time ? E('span', 'wu-meta', icon('clock'), str(p.time)) : null, p.serves != null ? E('span', 'wu-meta', icon('users'), str(p.serves)) : null, p.level ? E('span', 'wu-meta', icon('fire'), str(p.level)) : null, p.kcal != null ? E('span', 'wu-meta', icon('bolt'), str(p.kcal)) : null));
          if (arr(p.ingredients).length) AP(e, build({ name: 'checklist', args: [], props: {}, kids: arr(p.ingredients).map((x) => ({ name: 'check', args: [x], props: {}, kids: [] })) }));
          if (arr(p.steps).length) AP(e, build({ name: 'steps', args: [], props: {}, kids: arr(p.steps).map((x) => ({ name: 'step', args: [x], props: {}, kids: [] })) })); kids(n, e); break;
        }
        case 'stock': case 'ticker': { const sp = spark(p.spark, null); e = E('div', 'wu-stock', E('div', 'wu-grow', E('div', 'wu-it wu-ltr', str(a[0])), p.name ? E('div', 'wu-sub', str(p.name)) : null), sp, E('div', 'wu-send', E('b', '', E('bdi', '', str(a[1] ?? p.price ?? ''))), delta(p.delta))); act(e, p); break; }
        case 'task': { const s2 = str(p.status || ''); e = E('div', 'wu-task', E('span', 'wu-tdot'), E('div', 'wu-grow', E('div', 'wu-it', inline(a[0])), E('div', 'wu-metarow', p.due ? E('span', 'wu-meta', icon('calendar'), str(p.due)) : null, p.who ? E('span', 'wu-meta', icon('user'), str(p.who)) : null, p.sub ? E('span', 'wu-mute', str(p.sub)) : null)), s2 ? badge(s2, p.tone || (/done|הושלם|בוצע/i.test(s2) ? 'ok' : /block|late|תקוע|באיחור/i.test(s2) ? 'bad' : /progress|בתהליך|בעבודה/i.test(s2) ? 'info' : 'muted')) : null); e.dataset.tone = tone(p.tone) || (/done|הושלם|בוצע/i.test(s2) ? 'ok' : /block|late|תקוע|באיחור/i.test(s2) ? 'bad' : ''); act(e, p); break; }
        case 'countdown': case 'timer': {
          let target = st[k]; if (!target) { const to = p.to ? Date.parse(str(p.to)) : NaN; target = st[k] = !isNaN(to) ? to : Date.now() + (num(p.secs ?? (n.name === 'timer' ? a[0] : NaN)) || (num(p.mins) || 0) * 60 || 0) * 1000; }
          const out = E('b', 'wu-cdval'); out.dir = 'ltr'; const lab = n.name === 'timer' ? (a[1] ?? p.label) : (a[0] ?? p.label);
          const tick = () => { if (!out.isConnected && tick.ran) return; tick.ran = true; let s = Math.max(0, Math.round((target - Date.now()) / 1000)); const d = Math.floor(s / 86400); s -= d * 86400; const hh = Math.floor(s / 3600), mm = Math.floor(s % 3600 / 60), ss = s % 60; const z = (x) => String(x).padStart(2, '0'); out.textContent = (d ? d + 'd ' : '') + (d || hh ? z(hh) + ':' : '') + z(mm) + ':' + z(ss); if (target - Date.now() > 0) setTimeout(tick, 1000); else e.classList.add('wu-over'); };
          e = E('div', 'wu-countdown', E('span', 'wu-hic', icon(p.icon || 'clock')), E('div', 'wu-grow', lab ? E('div', 'wu-sub', inline(lab)) : null, out)); setTimeout(tick, 0); break;
        }
        // ---------------- interactive
        case 'btn': case 'button': { const lab = str(a[0] ?? p.label ?? '…'); const url = p.open != null ? safeUrl(p.open) : ''; e = E('button', 'wu-btn' + (p.primary || tone(p.tone) === 'acc' ? ' wu-primary' : '') + (p.danger || tone(p.tone) === 'bad' ? ' wu-danger' : ''), p.icon ? icon(p.icon) : null, E('span', '', lab), url ? icon('external', 'wu-ext') : null, p.copy != null ? icon('copy', 'wu-ext') : null); e.type = 'button'; e.dataset.k = k; if (st.picked === k) e.classList.add('wu-picked'); if (!act(e, p)) act(e, { say: lab }); break; }
        case 'buttons': case 'actions': e = kids(n, E('div', 'wu-btns')); break;
        case 'choices': case 'chips': case 'quick': {
          const optsL = arr(a[0]); const multi = !!p.multi, tpl = p.say != null ? str(p.say) : '{}'; const sel = st[k] || (st[k] = []);
          e = E('div', 'wu-choices' + (multi ? ' wu-multi' : ''));
          optsL.forEach((o, i) => { const lab = str(Array.isArray(o) ? o[0] : o), val = str(Array.isArray(o) ? (o[1] ?? o[0]) : o); const b = E('button', 'wu-chip' + (sel.includes(i) ? ' wu-on' : ''), lab); b.type = 'button'; b.dataset.k = k + ':' + i; if (st.picked === b.dataset.k) b.classList.add('wu-picked');
            if (multi) b.onclick = () => { if (st.locked) return; const j = sel.indexOf(i); if (j < 0) sel.push(i); else sel.splice(j, 1); b.classList.toggle('wu-on', j < 0); };
            else act(b, { say: tpl.includes('{}') ? tpl.replace(/\{\}/g, val) : tpl + ' ' + val }); AP(e, b); });
          if (multi) { const go = E('button', 'wu-btn wu-primary', str(p.submit || '→')); go.type = 'button'; go.onclick = () => { if (st.locked || !sel.length) return; const v = sel.sort((x, y) => x - y).map((i) => str(Array.isArray(optsL[i]) ? (optsL[i][1] ?? optsL[i][0]) : optsL[i])).join(', '); lock(); if (opts.onAction) opts.onAction({ type: 'say', value: tpl.includes('{}') ? tpl.replace(/\{\}/g, v) : tpl + ' ' + v }); }; AP(e, go); }
          break;
        }
        case 'options': case 'choose': e = kids(n, E('div', 'wu-options')); break;
        case 'option': { e = E('button', 'wu-option', p.icon ? E('span', 'wu-iic', icon(p.icon)) : null, E('div', 'wu-grow', E('div', 'wu-it', inline(a[0])), (a[1] ?? p.sub) ? E('div', 'wu-sub', inline(a[1] ?? p.sub)) : null), p.value != null ? E('b', '', fmt(p.value)) : null, p.badge != null ? badge(p.badge, p.tone || 'accent') : null); e.type = 'button'; e.dataset.k = k; if (st.picked === k) e.classList.add('wu-picked'); if (!act(e, p)) act(e, { say: str(a[0]) }); break; }
        case 'confirm': { e = E('div', 'wu-confirm', a[0] ? E('div', 'wu-it', inline(a[0])) : null); const row = E('div', 'wu-btns'); const mk = (lab, say, prim, key) => { const b = E('button', 'wu-btn' + (prim ? ' wu-primary' : ''), str(lab)); b.type = 'button'; b.dataset.k = k + key; if (st.picked === b.dataset.k) b.classList.add('wu-picked'); act(b, { say: str(say) }); AP(row, b); }; mk(p.yes ?? '✓', p.say ?? p.yessay ?? p.yes ?? 'yes', true, 'y'); mk(p.no ?? '✕', p.nosay ?? p.no ?? 'no', false, 'n'); AP(e, row); break; }
        case 'form': {
          e = E('form', 'wu-form'); if (a[0] ?? p.title) AP(e, E('div', 'wu-h', inline(a[0] ?? p.title))); const vals = st[k] || (st[k] = {}); e._vals = vals;
          const ctx = { vals }; n.kids.forEach((c) => { const x = buildField(c, ctx) || build(c, n); if (x) AP(e, x); });
          const b = E('button', 'wu-btn wu-primary wu-block', icon('send'), E('span', '', str(p.submit || 'OK'))); b.type = 'submit'; AP(e, b);
          e.addEventListener('submit', (ev) => { ev.preventDefault(); if (st.locked) return; const fields = n.kids.filter((c) => FIELD[c.name]).map((c) => (c.args[0] === 'name' && c.args.length > 2 ? { ...c, args: c.args.slice(1) } : c)); const missing = fields.find((c) => c.props.required && (vals[str(c.args[0])] == null || vals[str(c.args[0])] === '')); if (missing) { const inp = e.querySelector(`[name="${CSS.escape(str(missing.args[0]))}"]`); if (inp) { inp.focus(); inp.closest('.wu-field')?.classList.add('wu-miss'); } return; }
            let text; if (p.say != null && /\{[\w֐-׿]+\}/.test(str(p.say))) text = str(p.say).replace(/\{([\w֐-׿]+)\}/g, (m, key) => vals[key] != null ? String(vals[key]) : ''); else text = (p.say != null ? str(p.say) + '\n' : '') + fields.map((c) => `${str(c.args[1] ?? c.props.label ?? c.args[0])}: ${vals[str(c.args[0])] ?? ''}`).join('\n');
            lock(); if (opts.onAction) opts.onAction({ type: 'say', value: text.trim() }); });
          break;
        }
        case 'input': case 'select': case 'toggle': case 'slider': case 'stepper': case 'date': case 'textarea': { const vals = st['free'] || (st['free'] = {}); e = buildField(n, { vals }); break; }
        // ---------------- feedback
        case 'empty': e = E('div', 'wu-empty', p.icon ? E('span', 'wu-bigic', icon(p.icon)) : null, E('div', '', inline(a[0])), (a[1] ?? p.sub) ? E('div', 'wu-sub', inline(a[1] ?? p.sub)) : null); kids(n, e); break;
        case 'status': { e = E('span', 'wu-status', E('i'), str(a[0])); e.dataset.tone = tone(p.tone ?? a[1]) || 'mute'; break; }
        case 'tab': case 'step': case 'check': e = kids(n, E('div', 'wu-col', a[0] ? E('div', 'wu-it', inline(a[0])) : null)); break;
        default: { // an element this version does not know: keep its words rather than lose them
          const words = a.filter((x) => typeof x === 'string' || typeof x === 'number').map(str).join(' — '); e = E('div', 'wu-col'); if (words) AP(e, E('p', 'wu-p', inline(words))); kids(n, e); if (!e.childNodes.length) e = null;
        }
      }
      if (e && e.dataset && !e.dataset.k) e.dataset.k = k;
      return e;
    }
    const FIELD = { input: 1, select: 1, toggle: 1, slider: 1, stepper: 1, date: 1, textarea: 1 };
    function buildField(c, ctx) {
      if (!FIELD[c.name]) return null; const a = c.args[0] === 'name' && c.args.length > 2 ? c.args.slice(1) : c.args, p = c.props, name = str(a[0] ?? p.name ?? 'value'), label = a[1] ?? p.label, vals = ctx.vals; let ctl;
      const set = (v) => { vals[name] = v; };
      if (c.name === 'select') { const optsL = arr(a[2] ?? p.options); if (optsL.length <= 4 && p.dropdown == null) { ctl = E('div', 'wu-segc'); if (vals[name] == null && p.value != null) set(str(p.value)); optsL.forEach((o) => { const lab = str(Array.isArray(o) ? o[0] : o), val = str(Array.isArray(o) ? (o[1] ?? o[0]) : o); const b = E('button', 'wu-segb' + (vals[name] === val ? ' wu-on' : ''), lab); b.type = 'button'; b.onclick = () => { if (st.locked) return; set(val); [...ctl.children].forEach((x) => x.classList.toggle('wu-on', x === b)); }; AP(ctl, b); }); const hid = E('input'); hid.type = 'hidden'; hid.name = name; AP(ctl, hid); }
        else { ctl = E('select', 'wu-in'); ctl.name = name; if (p.placeholder) { const o = E('option', '', str(p.placeholder)); o.value = ''; AP(ctl, o); } optsL.forEach((o) => { const op = E('option', '', str(Array.isArray(o) ? o[0] : o)); op.value = str(Array.isArray(o) ? (o[1] ?? o[0]) : o); AP(ctl, op); }); if (vals[name] != null) ctl.value = vals[name]; else if (p.value != null) { ctl.value = str(p.value); set(ctl.value); } else if (!p.placeholder && optsL.length) set(ctl.value); ctl.onchange = () => set(ctl.value); } }
      else if (c.name === 'toggle') { const cb = E('input'); cb.type = 'checkbox'; cb.name = name; cb.checked = vals[name] != null ? vals[name] === (p.onvalue ?? 'yes') || vals[name] === true : !!(p.on ?? p.value); set(cb.checked ? str(p.onvalue ?? 'yes') : str(p.offvalue ?? 'no')); cb.onchange = () => set(cb.checked ? str(p.onvalue ?? 'yes') : str(p.offvalue ?? 'no')); return E('label', 'wu-field wu-toggle', E('span', 'wu-grow', label ? inline(label) : null, p.sub ? E('small', '', str(p.sub)) : null), cb, E('span', 'wu-sw')); }
      else if (c.name === 'slider') { const r = E('input'); r.type = 'range'; r.name = name; r.min = p.min ?? a[2] ?? 0; r.max = p.max ?? a[3] ?? 100; r.step = p.step ?? 1; r.value = vals[name] ?? p.value ?? a[4] ?? r.min; const out = E('b', 'wu-sout'); const upd = () => { out.textContent = r.value + (p.unit ? ' ' + str(p.unit) : ''); set(Number(r.value)); r.style.setProperty('--f', ((r.value - r.min) / ((r.max - r.min) || 1) * 100) + '%'); }; r.oninput = upd; upd(); return E('label', 'wu-field', E('span', 'wu-flab', E('span', 'wu-grow', str(label ?? '')), out), r); }
      else if (c.name === 'stepper') { const mn = num(p.min ?? 0), mx = num(p.max ?? 99), stp = num(p.step ?? 1) || 1; let v = num(vals[name] ?? p.value ?? a[2] ?? mn); if (isNaN(v)) v = mn; const out = E('b', '', ''); const upd = () => { out.textContent = v + (p.unit ? ' ' + str(p.unit) : ''); set(v); }; const mk = (s, d) => { const b = E('button', 'wu-stepb', s); b.type = 'button'; b.onclick = () => { if (st.locked) return; v = Math.max(mn, Math.min(mx, v + d)); upd(); }; return b; }; ctl = E('div', 'wu-stepper', mk('−', -stp), out, mk('+', stp)); ctl.dir = 'ltr'; upd(); }
      else if (c.name === 'textarea' || p.type === 'area' || p.rows) { ctl = E('textarea', 'wu-in'); ctl.name = name; ctl.rows = Number(p.rows) || 3; ctl.placeholder = str(p.placeholder ?? ''); ctl.value = vals[name] ?? str(p.value ?? ''); ctl.dir = 'auto'; ctl.oninput = () => set(ctl.value); if (ctl.value) set(ctl.value); }
      else { ctl = E('input', 'wu-in'); ctl.name = name; ctl.type = c.name === 'date' ? (p.time ? 'datetime-local' : 'date') : ({ number: 'number', email: 'email', tel: 'tel', time: 'time', date: 'date', url: 'url', password: 'text' })[str(p.type)] || 'text'; ctl.placeholder = str(p.placeholder ?? ''); ctl.value = vals[name] ?? str(p.value ?? ''); ctl.dir = 'auto'; if (p.min != null) ctl.min = p.min; if (p.max != null) ctl.max = p.max; ctl.oninput = () => { set(ctl.value); ctl.closest('.wu-field')?.classList.remove('wu-miss'); }; if (ctl.value) set(ctl.value); }
      return field(label, ctl, p.hint);
    }

    // top level: loose elements are laid out as a column; a lone text line still reads as part of the answer
    for (const kid of tree.kids) { const e = build(kid, tree); if (e) AP(rootEl, e); }
    if (parsed.incomplete || opts.streaming) rootEl.classList.add('wu-streaming');
    rootEl._state = st;
    return rootEl;
  }

  /** Where every tappable element sits, as fractions of the page: used to make a picture of a widget tappable. */
  function hits(rootEl) {
    const W = document.documentElement.clientWidth || 1, H = Math.max(document.documentElement.scrollHeight, document.documentElement.clientHeight) || 1, out = [];
    for (const e of (rootEl || document).querySelectorAll('.wu-act[data-act="say"],.wu-act[data-act="open"]')) { const r = e.getBoundingClientRect(); if (r.width < 8 || r.height < 8) continue; out.push({ x: r.left / W, y: (r.top + (window.scrollY || 0)) / H, w: r.width / W, h: r.height / H, act: e.dataset.act, value: e.dataset.val }); }
    return out;
  }

  // one live instance per place in the chat, so a block that is still being written keeps its state and is not redrawn when nothing changed
  const live = new Map();
  function mount(key, src, opts) {
    let c = live.get(key);
    if (c && c.src === src && c.dataRef === opts.data && !!c.streaming === !!opts.streaming) return c.el;
    const fresh = !c; if (!c) { c = { state: {} }; live.set(key, c); if (live.size > 400) live.delete(live.keys().next().value); }
    c.src = src; c.dataRef = opts.data; c.streaming = opts.streaming; c.el = render(src, { ...opts, state: c.state, fresh });
    return c.el;
  }
  Object.assign(API, { render, mount, hits, icon, ICONS: Object.keys(ICONS), image: XI.image, images: XI });
})(typeof globalThis !== 'undefined' ? globalThis : window);
