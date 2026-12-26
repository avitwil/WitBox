// The look WitBox shares with WitMesh ("two voices, one thread"): the face of a bot with its states, the braid of the
// two voices, and the colour themes. A theme is thirteen values (duet.css); everything else is worked out from them.
//  · the user's voice is the light strand (--you), the bot's is the theme's colour (--co) or the bot's own colour;
//  · amber always means "waiting for you", red always means "stop";
//  · the face is in the bot's colour and shape; its eyes and the ring around it say what it is doing.
// This file imports nothing, so ui.js can build on it.

export const THEMES = [['coral', 'קורל', 'Coral'], ['sea', 'ים', 'Sea'], ['lilac', 'לילך', 'Lilac'], ['sage', 'מרווה', 'Sage'], ['graphite', 'גרפיט', 'Graphite'], ['morning', 'בוקר', 'Morning'], ['coral-light', 'קורל בהיר', 'Light coral']];
const LIGHT = new Set(['morning', 'coral-light']);
const sysLight = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: light)').matches;
/** What the user chose on this device: a theme's id, or "system" (coral by day or by night, as the device says). */
export function themeChoice() {
  const t = localStorage.wbTheme;
  if (t === 'system' || THEMES.some((x) => x[0] === t)) return t;
  return { light: 'coral-light', system: 'system' }[localStorage.cbTheme] || 'coral'; // the older dark / light / system setting
}
/** The theme that is drawn now. */
export const themeNow = () => { const t = themeChoice(); return t === 'system' ? (sysLight() ? 'coral-light' : 'coral') : t; };
export const isLight = (t = themeNow()) => LIGHT.has(t);
export function setTheme(t) { localStorage.wbTheme = t; localStorage.cbTheme = t === 'system' ? 'system' : LIGHT.has(t) ? 'light' : 'dark'; }

// ---- colour helpers ----------------------------------------------------------------------------------------------------------------------
const rgb = (hex) => { const m = /^#?([0-9a-f]{6})$/i.exec(hex || ''); if (!m) return null; const n = parseInt(m[1], 16); return [n >> 16, (n >> 8) & 255, n & 255]; };
/** A colour moved toward white (t > 0) or toward black (t < 0); a colour that is not #rrggbb stays as it is. */
export const tone = (hex, t) => { const c = rgb(hex); if (!c) return hex; const to = t > 0 ? 255 : 0, k = Math.abs(t); return '#' + c.map((v) => Math.round(v + (to - v) * k).toString(16).padStart(2, '0')).join(''); };
const luma = (hex) => { const c = rgb(hex); return c ? (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255 : 0.5; };
/** The colour of what is drawn on top of a colour: dark on a light one, light on a dark one. */
export const inkOf = (hex) => (luma(hex) < 0.36 ? '#ffffff' : '#17110d');

// ---- the face ----------------------------------------------------------------------------------------------------------------------------
// Drawn in a 120 box: the body is 88 wide around (60,60); the rings sit between it and the edge of the box.
const SQUIRCLE = 'M50 6C83.4 6 94 16.6 94 50C94 83.4 83.4 94 50 94C16.6 94 6 83.4 6 50C6 16.6 16.6 6 50 6Z'; // in the 100 box the bots' shapes are drawn in
const EYES = {
  idle: '<g class="ey wink"><rect x="52.2" y="46.5" width="7.5" height="17" rx="3.8" transform="rotate(-21 56 55)"/><rect x="72.2" y="42.5" width="9.5" height="23" rx="4.8" transform="rotate(-21 77 54)"/></g>',
  listen: '<g class="ey"><rect x="45.8" y="44" width="10.5" height="22" rx="5.2" transform="rotate(-8 51 55)"/><rect x="68" y="41" width="12" height="26" rx="6" transform="rotate(-8 74 54)"/></g>',
  think: '<g class="ey"><rect x="57.2" y="39" width="7.5" height="13" rx="3.8" transform="rotate(-30 61 45.5)"/><rect x="75" y="36" width="9" height="16" rx="4.5" transform="rotate(-30 79.5 44)"/></g>',
  speak: '<g class="ey talk"><path class="eo" d="M41.5 62.5C41.5 47.9 56.5 47.9 56.5 62.5Q49 59.2 41.5 62.5Z" transform="rotate(-6 49 57)"/><path class="eo" d="M65.2 62C65.2 44.7 82.8 44.7 82.8 62Q74 58.1 65.2 62Z" transform="rotate(-6 74 55.5)"/></g>',
  wait: '<g class="ey"><rect x="42.2" y="47.8" width="11.5" height="20.5" rx="5.8"/><rect x="66" y="44.8" width="12" height="23.5" rx="6"/></g>',
  muted: '<g class="ey"><path class="el" d="M41 57Q48.5 62.5 56 57"/><path class="el" d="M66 56Q74.5 61.5 83 56"/></g>',
  done: '<g class="ey"><path class="el" d="M41 60Q48.5 49 56 60"/><path class="el" d="M66 59Q74.5 47.5 83 59"/></g>',
};
EYES.hear = EYES.listen; EYES.work = EYES.think;
// a ring is the body's own outline, larger: k is how far out it sits
const ring = (d, k, attrs) => `<path d="${d}" transform="translate(60 60) scale(${k}) translate(-50 -50)" vector-effect="non-scaling-stroke" ${attrs}/>`;
const RING = {
  idle: () => '', muted: () => '', done: () => '',
  listen: (d) => `<g class="rg in slow ry">${ring(d, 1.136, 'stroke-width="2.4" opacity=".9"')}</g>`,
  hear: (d) => `<g class="rg in ry">${ring(d, 1.136, 'stroke-width="2.8" opacity=".96"')}${ring(d, 1.3, 'stroke-width="1.5" opacity=".42"')}</g>`,
  think: (d) => `<g class="ra">${ring(d, 1.18, 'stroke-opacity=".22" stroke-width="3"')}${ring(d, 1.18, 'class="orbit" pathLength="100" stroke-width="3.6" stroke-linecap="round" stroke-dasharray="22 78" stroke-dashoffset="-6"')}</g>`,
  speak: (d) => `<g class="rg out ra">${ring(d, 1.136, 'stroke-width="3" opacity=".96"')}${ring(d, 1.3, 'stroke-width="1.8" opacity=".45"')}</g>`,
  wait: (d) => `<g class="rw">${ring(d, 1.136, 'stroke-width="3.4"')}<g class="rg out slow">${ring(d, 1.3, 'stroke-width="1.6" opacity=".5"')}</g></g>`,
};
RING.work = RING.think;
let shadeN = 0;
/**
 * The picture of a face, as SVG text. state: idle | listen | hear | think | work | speak | wait | muted | done.
 * color: the bot's own colour (without it the theme's colour is used); shape: the bot's outline, a path in a 100 box
 * (without it, the rounded square); badge: a number on the amber mark of a waiting face.
 */
export function faceSvg(state = 'idle', { color, shape, badge, size } = {}) {
  const st = EYES[state] ? state : 'idle', id = 'fs' + (++shadeN).toString(36), d = shape || SQUIRCLE, c = rgb(color) ? color : null;
  const vars = c ? ` style="--fc:${c};--fc2:${tone(c, 0.45)};--fi:${inkOf(c)}"` : '';
  const body = `<g transform="translate(10 10)"><path class="fb" d="${d}"/><path d="${d}" fill="url(#${id})"/><path class="fe" d="${d}" transform="translate(50 50) scale(.986) translate(-50 -50)"/></g><g class="fgaze" data-rx="0" data-ry="0">${EYES[st]}</g>`;
  const mark = st === 'wait' ? `<path class="bq" d="M22 8C32.6 8 36 11.4 36 22C36 32.6 32.6 36 22 36C11.4 36 8 32.6 8 22C8 11.4 11.4 8 22 8Z"/><text class="bqt" x="22" y="29.5" text-anchor="middle" direction="ltr">${badge > 1 ? Math.min(9, badge) : '?'}</text>`
    : st === 'muted' ? '<path class="bm" d="M22 84C32.6 84 36 87.4 36 98C36 108.6 32.6 112 22 112C11.4 112 8 108.6 8 98C8 87.4 11.4 84 22 84Z"/><g class="bmi"><rect x="19.2" y="90" width="5.6" height="9" rx="2.8"/><path d="M16 96.5a6 6 0 0 0 12 0M22 102.5v2.5M14.5 90.5l15 15"/></g>' : '';
  const dim = size ? ` width="${size}" height="${size}"` : '';
  return `<svg${dim} viewBox="0 0 120 120" aria-hidden="true"${vars}><defs><radialGradient id="${id}" cx="34%" cy="24%" r="92%"><stop offset="0" stop-color="#fff" stop-opacity=".78"/><stop offset=".22" stop-color="#fff" stop-opacity=".3"/><stop offset=".48" stop-color="#fff" stop-opacity="0"/><stop offset=".48" stop-color="#000" stop-opacity="0"/><stop offset=".78" stop-color="#000" stop-opacity=".24"/><stop offset="1" stop-color="#000" stop-opacity=".55"/></radialGradient></defs>${RING[st](d)}<g${st === 'muted' ? ' class="fmute"' : ''}>${body}</g>${mark}</svg>`;
}
/** The face as an element of its own size (the voice stage, the first screens). */
export function face(state = 'idle', size = 40, opts = {}) {
  const el = document.createElement('span');
  el.className = 'dface s-' + (EYES[state] ? state : 'idle'); el.style.width = el.style.height = size + 'px';
  if (opts.title) el.title = opts.title;
  el.innerHTML = faceSvg(state, { ...opts, size });
  return el;
}

// ---- the braid ---------------------------------------------------------------------------------------------------------------------------
// Two strands that always meet on the axis and pass over each other in turn. Each strand's swell is the voice of its
// side: the user's grows while they are heard, the bot's while it speaks; both are slack at rest and tight and even
// while it thinks.
const SHAPE = { // [waves, the user's height, the bot's height, the user's width, the bot's width]
  listen: [3, 0.14, 0.14, 1.9, 1.9], idle: [3, 0.12, 0.12, 1.9, 1.9], hear: [5, 0.82, 0.3, 2.8, 2], think: [9, 0.26, 0.26, 2.1, 2.1], work: [9, 0.26, 0.26, 2.1, 2.1],
  speak: [5, 0.3, 0.82, 2, 2.8], wait: [3, 0.12, 0.12, 1.9, 1.9], muted: [3, 0.1, 0.12, 1.9, 1.9],
};
function strand(w, mid, n, amp, sign, from, to) { // the piece of one strand between two x positions, as a path
  const step = 3, pts = [];
  for (let x = from; x <= to + 0.01; x += step) {
    const t = x / w, env = Math.sin(Math.PI * t) ** 0.7 * (0.55 + 0.45 * Math.sin(Math.PI * t * 2.3 + 0.6) ** 2); // fuller in the middle, uneven like a voice
    pts.push([x, mid + sign * amp * env * Math.sin(Math.PI * n * t)]);
  }
  return 'M' + pts.map((p) => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join('L');
}
/** state as for the face; color: the bot's own colour for its strand. */
export function braid(state = 'listen', w = 420, ht = 86, { color } = {}) {
  const [n, ay, aa, wy, wa] = SHAPE[state] || SHAPE.listen, mid = ht / 2, max = ht / 2 - 4;
  const A = { y: ay * max, a: aa * max };
  const full = (who) => strand(w, mid, n, A[who], who === 'y' ? 1 : -1, 0, w);
  // at every crossing one strand passes over: a short piece of it is drawn again on top, with a gap around it
  let over = '';
  for (let i = 1; i < n; i++) {
    const x = (w * i) / n, who = i % 2 ? 'y' : 'a', d = strand(w, mid, n, A[who], who === 'y' ? 1 : -1, Math.max(0, x - 7), Math.min(w, x + 7));
    over += `<path class="cs" stroke-width="${(who === 'y' ? wy : wa) + 4}" d="${d}"/><path class="${who === 'y' ? 'by' : 'ba'}" stroke-width="${who === 'y' ? wy : wa}" d="${d}"/>`;
  }
  const knot = state === 'wait' ? `<circle class="kn" cx="${w / 2}" cy="${mid}" r="6.5"/>` : '';
  const el = document.createElement('span');
  el.className = 'dbraid b-' + state; if (rgb(color)) el.style.setProperty('--fc', color);
  el.innerHTML = `<svg class="braid" width="${w}" height="${ht}" viewBox="0 0 ${w} ${ht}" aria-hidden="true"><path class="by" stroke-width="${wy}" d="${full('y')}"/><path class="ba" stroke-width="${wa}" d="${full('a')}"/>${over}${knot}</svg>`;
  return el;
}
