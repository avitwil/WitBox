//! Minimal QR code encoder (byte mode, error correction level M, versions 1–10: up to 213
//! bytes) for the sign-in links shown by the built-in pages. Output: an SVG string.

/// (version, EC codewords per block, [(blocks, data codewords per block)]) for level M.
const VERSIONS: [(usize, usize, &[(usize, usize)]); 10] = [
    (1, 10, &[(1, 16)]),
    (2, 16, &[(1, 28)]),
    (3, 26, &[(1, 44)]),
    (4, 18, &[(2, 32)]),
    (5, 24, &[(2, 43)]),
    (6, 16, &[(4, 27)]),
    (7, 18, &[(4, 31)]),
    (8, 22, &[(2, 38), (2, 39)]),
    (9, 22, &[(3, 36), (2, 37)]),
    (10, 26, &[(4, 43), (1, 44)]),
];

fn align_centers(version: usize) -> &'static [usize] {
    match version {
        2 => &[6, 18],
        3 => &[6, 22],
        4 => &[6, 26],
        5 => &[6, 30],
        6 => &[6, 34],
        7 => &[6, 22, 38],
        8 => &[6, 24, 42],
        9 => &[6, 26, 46],
        10 => &[6, 28, 50],
        _ => &[],
    }
}

fn gf_mul(mut a: u8, mut b: u8) -> u8 {
    let mut r = 0u8;
    while b != 0 {
        if b & 1 != 0 {
            r ^= a;
        }
        let hi = a & 0x80 != 0;
        a <<= 1;
        if hi {
            a ^= 0x1d; // x^8 + x^4 + x^3 + x^2 + 1
        }
        b >>= 1;
    }
    r
}

/// Reed–Solomon remainder of `data` for `n` error-correction codewords.
fn rs_ec(data: &[u8], n: usize) -> Vec<u8> {
    // generator polynomial (x - a^0)(x - a^1)…(x - a^(n-1)), highest coefficient dropped
    let mut gen = vec![0u8; n];
    gen[n - 1] = 1;
    let mut root = 1u8;
    for _ in 0..n {
        for j in 0..n {
            gen[j] = gf_mul(gen[j], root);
            if j + 1 < n {
                gen[j] ^= gen[j + 1];
            }
        }
        root = gf_mul(root, 2);
    }
    let mut rem = vec![0u8; n];
    for &b in data {
        let f = b ^ rem.remove(0);
        rem.push(0);
        for (r, g) in rem.iter_mut().zip(&gen) {
            *r ^= gf_mul(*g, f);
        }
    }
    rem
}

struct Grid {
    n: usize,
    dark: Vec<bool>,
    /// function modules (finder, timing, format …): not masked, not used for data
    fixed: Vec<bool>,
}

impl Grid {
    fn set(&mut self, x: usize, y: usize, dark: bool) {
        self.dark[y * self.n + x] = dark;
        self.fixed[y * self.n + x] = true;
    }
    fn at(&self, x: usize, y: usize) -> bool {
        self.dark[y * self.n + x]
    }
}

fn mask_bit(mask: u8, x: usize, y: usize) -> bool {
    match mask {
        0 => (x + y) % 2 == 0,
        1 => y % 2 == 0,
        2 => x % 3 == 0,
        3 => (x + y) % 3 == 0,
        4 => (y / 2 + x / 3) % 2 == 0,
        5 => (x * y) % 2 + (x * y) % 3 == 0,
        6 => ((x * y) % 2 + (x * y) % 3) % 2 == 0,
        _ => ((x + y) % 2 + (x * y) % 3) % 2 == 0,
    }
}

fn draw_function_patterns(g: &mut Grid, version: usize) {
    let n = g.n;
    for i in 0..n {
        g.set(6, i, i % 2 == 0);
        g.set(i, 6, i % 2 == 0);
    }
    // finder patterns with their separators
    for (cx, cy) in [(3i32, 3i32), (n as i32 - 4, 3), (3, n as i32 - 4)] {
        for dy in -4..=4i32 {
            for dx in -4..=4i32 {
                let (x, y) = (cx + dx, cy + dy);
                if x < 0 || y < 0 || x >= n as i32 || y >= n as i32 {
                    continue;
                }
                let d = dx.abs().max(dy.abs());
                g.set(x as usize, y as usize, d != 2 && d != 4);
            }
        }
    }
    let centers = align_centers(version);
    for &cy in centers {
        for &cx in centers {
            let corner = (cx == 6 && cy == 6) || (cx == 6 && cy == n - 7) || (cx == n - 7 && cy == 6);
            if corner {
                continue;
            }
            for dy in -2..=2i32 {
                for dx in -2..=2i32 {
                    let d = dx.abs().max(dy.abs());
                    g.set((cx as i32 + dx) as usize, (cy as i32 + dy) as usize, d != 1);
                }
            }
        }
    }
    // reserve the format areas (filled in later) and the dark module
    for i in 0..9 {
        if !g.fixed[8 * n + i] {
            g.set(i, 8, false);
        }
        if !g.fixed[i * n + 8] {
            g.set(8, i, false);
        }
    }
    for i in 0..8 {
        g.set(n - 1 - i, 8, false);
        g.set(8, n - 1 - i, false);
    }
    g.set(8, n - 8, true);
    if version >= 7 {
        let mut rem = version as u32;
        for _ in 0..12 {
            rem = (rem << 1) ^ ((rem >> 11) * 0x1f25);
        }
        let bits = (version as u32) << 12 | rem;
        for i in 0..18 {
            let bit = bits >> i & 1 != 0;
            let (a, b) = (n - 11 + i % 3, i / 3);
            g.set(a, b, bit);
            g.set(b, a, bit);
        }
    }
}

fn draw_format(g: &mut Grid, mask: u8) {
    let n = g.n;
    let data = mask as u32; // level M = 00
    let mut rem = data;
    for _ in 0..10 {
        rem = (rem << 1) ^ ((rem >> 9) * 0x537);
    }
    let bits = (data << 10 | rem) ^ 0x5412;
    let bit = |i: usize| bits >> i & 1 != 0;
    for i in 0..6 {
        g.set(8, i, bit(i));
    }
    g.set(8, 7, bit(6));
    g.set(8, 8, bit(7));
    g.set(7, 8, bit(8));
    for i in 9..15 {
        g.set(14 - i, 8, bit(i));
    }
    for i in 0..8 {
        g.set(n - 1 - i, 8, bit(i));
    }
    for i in 8..15 {
        g.set(8, n - 15 + i, bit(i));
    }
    g.set(8, n - 8, true);
}

fn penalty(g: &Grid) -> u32 {
    let n = g.n;
    let mut score = 0u32;
    let line = |get: &dyn Fn(usize) -> bool| -> u32 {
        let mut s = 0;
        let mut run = 1;
        for i in 1..n {
            if get(i) == get(i - 1) {
                run += 1;
            } else {
                if run >= 5 {
                    s += run as u32 - 2;
                }
                run = 1;
            }
        }
        if run >= 5 {
            s += run as u32 - 2;
        }
        // finder-like 1:1:3:1:1 with four light modules on one side
        const A: [bool; 11] = [true, false, true, true, true, false, true, false, false, false, false];
        for i in 0..n.saturating_sub(10) {
            if (0..11).all(|k| get(i + k) == A[k]) || (0..11).all(|k| get(i + k) == A[10 - k]) {
                s += 40;
            }
        }
        s
    };
    for y in 0..n {
        score += line(&|x| g.at(x, y));
    }
    for x in 0..n {
        score += line(&|y| g.at(x, y));
    }
    for y in 0..n - 1 {
        for x in 0..n - 1 {
            let c = g.at(x, y);
            if c == g.at(x + 1, y) && c == g.at(x, y + 1) && c == g.at(x + 1, y + 1) {
                score += 3;
            }
        }
    }
    let dark = g.dark.iter().filter(|d| **d).count();
    let pct = dark * 100 / (n * n);
    let (lo, hi) = (pct - pct % 5, pct - pct % 5 + 5);
    score += 10 * ((lo as i32 - 50).unsigned_abs().min((hi as i32 - 50).unsigned_abs()) / 5);
    score
}

/// The module matrix (row-major, `true` = dark) and its side length. `force_mask` is for tests.
pub fn encode(data: &[u8], force_mask: Option<u8>) -> Option<(usize, Vec<bool>)> {
    let &(version, ec_len, blocks) = VERSIONS.iter().find(|(v, _, blocks)| {
        let cap: usize = blocks.iter().map(|(count, len)| count * len).sum();
        data.len() + if *v < 10 { 2 } else { 3 } <= cap
    })?;
    let capacity: usize = blocks.iter().map(|(count, len)| count * len).sum();

    // bit stream: mode 0100, length, data, terminator, padding
    let mut bits: Vec<bool> = Vec::with_capacity(capacity * 8);
    let mut push = |value: u32, len: usize| {
        for i in (0..len).rev() {
            bits.push(value >> i & 1 != 0);
        }
    };
    push(0b0100, 4);
    push(data.len() as u32, if version < 10 { 8 } else { 16 });
    for &b in data {
        push(b as u32, 8);
    }
    let term = (capacity * 8 - bits.len()).min(4);
    bits.resize(bits.len() + term, false);
    bits.resize(bits.len().div_ceil(8) * 8, false);
    let mut bytes: Vec<u8> = bits
        .chunks(8)
        .map(|c| c.iter().fold(0u8, |acc, b| acc << 1 | *b as u8))
        .collect();
    for pad in [0xec, 0x11].into_iter().cycle().take(capacity - bytes.len()) {
        bytes.push(pad);
    }

    // split into blocks, add error correction, interleave
    let mut data_blocks: Vec<&[u8]> = Vec::new();
    let mut rest = bytes.as_slice();
    for &(count, len) in blocks {
        for _ in 0..count {
            let (block, tail) = rest.split_at(len);
            data_blocks.push(block);
            rest = tail;
        }
    }
    let ec_blocks: Vec<Vec<u8>> = data_blocks.iter().map(|b| rs_ec(b, ec_len)).collect();
    let mut stream = Vec::new();
    let longest = data_blocks.iter().map(|b| b.len()).max().unwrap_or(0);
    for i in 0..longest {
        for b in &data_blocks {
            if let Some(v) = b.get(i) {
                stream.push(*v);
            }
        }
    }
    for i in 0..ec_len {
        for b in &ec_blocks {
            stream.push(b[i]);
        }
    }

    let n = 17 + 4 * version;
    let mut base = Grid { n, dark: vec![false; n * n], fixed: vec![false; n * n] };
    draw_function_patterns(&mut base, version);
    // zigzag placement, two columns at a time from the right, skipping the timing column
    let mut bit = 0usize;
    let total = stream.len() * 8;
    let mut right = n as i32 - 1;
    let mut up = true;
    while right > 0 {
        if right == 6 {
            right -= 1;
        }
        for step in 0..n {
            let y = if up { n - 1 - step } else { step };
            for x in [right as usize, right as usize - 1] {
                if !base.fixed[y * n + x] {
                    if bit < total {
                        base.dark[y * n + x] = stream[bit / 8] >> (7 - bit % 8) & 1 != 0;
                    }
                    bit += 1;
                }
            }
        }
        up = !up;
        right -= 2;
    }

    let mut best: Option<(u32, Vec<bool>)> = None;
    for mask in 0..8u8 {
        if force_mask.is_some_and(|m| m != mask) {
            continue;
        }
        let mut g = Grid { n, dark: base.dark.clone(), fixed: base.fixed.clone() };
        for y in 0..n {
            for x in 0..n {
                if !g.fixed[y * n + x] && mask_bit(mask, x, y) {
                    g.dark[y * n + x] ^= true;
                }
            }
        }
        draw_format(&mut g, mask);
        let p = penalty(&g);
        if best.as_ref().is_none_or(|(bp, _)| p < *bp) {
            best = Some((p, g.dark));
        }
    }
    best.map(|(_, dark)| (n, dark))
}

/// SVG (dark modules on white, 4-module quiet zone); empty string when `text` is too long.
pub fn svg(text: &str) -> String {
    let Some((n, dark)) = encode(text.as_bytes(), None) else {
        return String::new();
    };
    let size = n + 8;
    let mut path = String::new();
    for y in 0..n {
        let mut x = 0;
        while x < n {
            if dark[y * n + x] {
                let start = x;
                while x < n && dark[y * n + x] {
                    x += 1;
                }
                path.push_str(&format!("M{} {}h{}v1h-{}z", start + 4, y + 4, x - start, x - start));
            } else {
                x += 1;
            }
        }
    }
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 {size} {size}\" shape-rendering=\"crispEdges\">\
         <rect width=\"{size}\" height=\"{size}\" fill=\"#fff\"/><path d=\"{path}\" fill=\"#000\"/></svg>"
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rows(text: &str, mask: u8) -> Vec<String> {
        let (n, dark) = encode(text.as_bytes(), Some(mask)).unwrap();
        dark.chunks(n).map(|r| r.iter().map(|d| if *d { '1' } else { '0' }).collect()).collect()
    }

    /// Reference matrices from python-qrcode 8 (`QRCode(error_correction=M, mask_pattern=m)`):
    /// SHA-256 of the rows joined by "\n". Covers one block, several blocks, version info
    /// (v7+) and the 16-bit length (v10).
    #[test]
    fn matches_the_reference_encoder() {
        let hash = |rows: &[String]| {
            let d = ring::digest::digest(&ring::digest::SHA256, rows.join("\n").as_bytes());
            d.as_ref().iter().map(|b| format!("{b:02x}")).collect::<String>()
        };
        for (text, mask, want) in REFERENCE {
            assert_eq!(hash(&rows(text, *mask)), *want, "{text:?} mask {mask}");
        }
    }

    include!("qr_reference.in");

    #[test]
    fn limits_and_svg() {
        assert!(encode(&[b'a'; 213], None).is_some());
        assert!(encode(&[b'a'; 214], None).is_none());
        assert_eq!(encode(b"", None).unwrap().0, 21);
        let s = svg("https://login.tailscale.com/a/1a2b3c4d5e6f");
        assert!(s.starts_with("<svg") && s.contains("viewBox=\"0 0 37 37\""), "{}", &s[..80]);
        assert_eq!(svg(&"x".repeat(300)), "");
    }
}
