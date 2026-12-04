// A small QR code generator, with nothing of the browser in it: the web app draws it on a canvas (providers.js), and
// `witbox net` on the server prints it in the terminal (bin/witbox-net.mjs).
// Byte mode, error-correction level L, versions 1–40 — enough for any sign-in link. The algorithm follows the QR
// standard the way Project Nayuki's reference implementation lays it out (MIT). → a square matrix of booleans, or null
// when the text is too long.
const QR_ECC = [7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30];
const QR_BLK = [1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25];
export function qrMatrix(text, forceMask = -1) {
  const data = [...new TextEncoder().encode(String(text))];
  const rawBits = (v) => { let r = (16 * v + 128) * v + 64; if (v >= 2) { const n = Math.floor(v / 7) + 2; r -= (25 * n - 10) * n - 55; if (v >= 7) r -= 36; } return r; };
  const dataCw = (v) => Math.floor(rawBits(v) / 8) - QR_ECC[v - 1] * QR_BLK[v - 1];
  let v = 1; while (v <= 40 && 4 + (v < 10 ? 8 : 16) + data.length * 8 > dataCw(v) * 8) v++;
  if (v > 40) return null;
  // the data codewords: mode, length, bytes, terminator, padding
  const bits = [], put = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >>> i) & 1); };
  put(4, 4); put(data.length, v < 10 ? 8 : 16); for (const b of data) put(b, 8);
  const cap = dataCw(v) * 8; put(0, Math.min(4, cap - bits.length)); put(0, (8 - bits.length % 8) % 8);
  for (let pad = 0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
  const cw = []; for (let i = 0; i < bits.length; i += 8) cw.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  // Reed–Solomon error correction per block, then the blocks interleaved
  const mul = (x, y) => { let z = 0; for (let i = 7; i >= 0; i--) { z = (z << 1) ^ ((z >>> 7) * 0x11D); z ^= ((y >>> i) & 1) * x; } return z; };
  const ecl = QR_ECC[v - 1], nb = QR_BLK[v - 1], raw = Math.floor(rawBits(v) / 8), nShort = nb - raw % nb, shortLen = Math.floor(raw / nb);
  const div = Array(ecl).fill(0); div[ecl - 1] = 1;
  for (let i = 0, root = 1; i < ecl; i++, root = mul(root, 2)) for (let j = 0; j < ecl; j++) { div[j] = mul(div[j], root); if (j + 1 < ecl) div[j] ^= div[j + 1]; }
  const blocks = [];
  for (let i = 0, k = 0; i < nb; i++) {
    const d = cw.slice(k, k + shortLen - ecl + (i < nShort ? 0 : 1)), r = Array(ecl).fill(0); k += d.length;
    for (const b of d) { const f = b ^ r.shift(); r.push(0); div.forEach((c, x) => { r[x] ^= mul(c, f); }); }
    if (i < nShort) d.push(0); blocks.push(d.concat(r));
  }
  const all = []; for (let i = 0; i < blocks[0].length; i++) blocks.forEach((b, j) => { if (i !== shortLen - ecl || j >= nShort) all.push(b[i]); });
  // the fixed patterns: timing, finders, alignment, version
  const size = v * 4 + 17, M = Array.from({ length: size }, () => Array(size).fill(false)), F = Array.from({ length: size }, () => Array(size).fill(false));
  const fn = (x, y, dark) => { if (x >= 0 && x < size && y >= 0 && y < size) { M[y][x] = !!dark; F[y][x] = true; } };
  for (let i = 0; i < size; i++) { fn(6, i, i % 2 === 0); fn(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); fn(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const al = []; if (v > 1) { const n = Math.floor(v / 7) + 2, step = v === 32 ? 26 : Math.ceil((v * 4 + 4) / (n * 2 - 2)) * 2; al.push(6); for (let p = size - 7; al.length < n; p -= step) al.splice(1, 0, p); }
  al.forEach((ax, i) => al.forEach((ay, j) => { if (i === 0 && j === 0 || i === 0 && j === al.length - 1 || i === al.length - 1 && j === 0) return; for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) fn(ax + dx, ay + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  if (v >= 7) { let rem = v; for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25); const vb = (v << 12) | rem; for (let i = 0; i < 18; i++) { const a = size - 11 + i % 3, b = Math.floor(i / 3), c = (vb >>> i) & 1; fn(a, b, c); fn(b, a, c); } }
  const format = (mask) => {
    const d = (1 << 3) | mask; let rem = d; for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const fb = ((d << 10) | rem) ^ 0x5412, bit = (i) => (fb >>> i) & 1;
    for (let i = 0; i <= 5; i++) fn(8, i, bit(i)); fn(8, 7, bit(6)); fn(8, 8, bit(7)); fn(7, 8, bit(8)); for (let i = 9; i < 15; i++) fn(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) fn(size - 1 - i, 8, bit(i)); for (let i = 8; i < 15; i++) fn(8, size - 15 + i, bit(i)); fn(8, size - 8, 1);
  };
  format(0);
  // the codewords, in the zigzag from the bottom right
  for (let right = size - 1, i = 0; right >= 1; right -= 2) { if (right === 6) right = 5; for (let vert = 0; vert < size; vert++) for (let j = 0; j < 2; j++) { const x = right - j, y = ((right + 1) & 2) === 0 ? size - 1 - vert : vert; if (!F[y][x] && i < all.length * 8) { M[y][x] = ((all[i >>> 3] >>> (7 - (i & 7))) & 1) === 1; i++; } } }
  const MASK = [(x, y) => (x + y) % 2 === 0, (x, y) => y % 2 === 0, (x) => x % 3 === 0, (x, y) => (x + y) % 3 === 0, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0, (x, y) => x * y % 2 + x * y % 3 === 0, (x, y) => (x * y % 2 + x * y % 3) % 2 === 0, (x, y) => ((x + y) % 2 + x * y % 3) % 2 === 0];
  const flip = (m) => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!F[y][x] && MASK[m](x, y)) M[y][x] = !M[y][x]; };
  // the mask that leaves the calmest picture: long runs, 2×2 blocks and an uneven dark share are counted against it
  const penalty = () => {
    let p = 0, dark = 0;
    for (let y = 0; y < size; y++) { let rx = 1, ry = 1; for (let x = 0; x < size; x++) { if (M[y][x]) dark++; if (x) { if (M[y][x] === M[y][x - 1]) { rx++; if (rx === 5) p += 3; else if (rx > 5) p++; } else rx = 1; if (M[x][y] === M[x - 1][y]) { ry++; if (ry === 5) p += 3; else if (ry > 5) p++; } else ry = 1; } if (x && y && M[y][x] === M[y][x - 1] && M[y][x] === M[y - 1][x] && M[y][x] === M[y - 1][x - 1]) p += 3; } }
    return p + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
  };
  let best = forceMask, low = Infinity;
  if (best < 0) for (let m = 0; m < 8; m++) { flip(m); format(m); const p = penalty(); if (p < low) { low = p; best = m; } flip(m); }
  flip(best); format(best);
  return M;
}
