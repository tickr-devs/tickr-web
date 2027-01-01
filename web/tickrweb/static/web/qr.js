// A QR code as SVG, made in the browser: the authenticator's otpauth:// link (its secret) never
// goes to the site's server. Byte mode, error correction level M, versions 1 to 10 (up to 213
// bytes), the mask with the lowest penalty (ISO/IEC 18004). TickrQR.svg(text) returns an <svg>
// element of dark modules on a light ground with a 4-module quiet zone, or throws when the text is
// too long.
(function () {
  // Level M per version: [EC codewords per block, blocks in group 1, data codewords per group-1
  // block, blocks in group 2, data codewords per group-2 block].
  const BLOCKS = [null,
    [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
    [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44]];
  const ALIGN = [null, [], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42],
    [6, 26, 46], [6, 28, 50]];
  const REMAINDER = [0, 0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
  const MAX_VERSION = 10;
  const QUIET = 4;
  const EC_M = 0; // the two format bits of level M
  const FORMAT_GEN = 0x537;
  const FORMAT_MASK = 0x5412;
  const VERSION_GEN = 0x1f25;
  const PAD = [0xec, 0x11];

  // GF(256) with the QR polynomial x^8+x^4+x^3+x^2+1.
  const EXP = new Array(512);
  const LOG = new Array(256);
  for (let i = 0, x = 1; i < 255; i += 1) {
    EXP[i] = x; LOG[x] = i;
    x <<= 1; if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255];
  const mul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);
  const generator = (n) => {
    let g = [1];
    for (let i = 0; i < n; i += 1) {
      const next = new Array(g.length + 1).fill(0);
      g.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= mul(c, EXP[i]); });
      g = next;
    }
    return g;
  };
  const ecc = (data, n) => {
    const g = generator(n);
    const r = [...data, ...new Array(n).fill(0)];
    for (let i = 0; i < data.length; i += 1) {
      const f = r[i];
      if (f) for (let j = 0; j < g.length; j += 1) r[i + j] ^= mul(g[j], f);
    }
    return r.slice(data.length);
  };
  const bch = (value, gen, bits) => {
    const genBits = gen.toString(2).length;
    let v = value << (genBits - 1);
    while (v.toString(2).length >= genBits) v ^= gen << (v.toString(2).length - genBits);
    return (value << (genBits - 1)) | v;
  };

  const capacity = (v) => { const b = BLOCKS[v]; return b[1] * b[2] + b[3] * b[4]; };
  const codewords = (bytes, v) => {
    const countBits = v < 10 ? 8 : 16;
    const bits = [];
    const put = (val, n) => { for (let i = n - 1; i >= 0; i -= 1) bits.push((val >>> i) & 1); };
    put(0b0100, 4); put(bytes.length, countBits); bytes.forEach((b) => put(b, 8));
    const total = capacity(v) * 8;
    put(0, Math.min(4, total - bits.length));
    while (bits.length % 8) bits.push(0);
    const data = [];
    for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
    for (let i = 0; data.length < capacity(v); i += 1) data.push(PAD[i % 2]);
    const [ecn, b1, d1, b2, d2] = BLOCKS[v];
    const blocks = [];
    let at = 0;
    for (let i = 0; i < b1 + b2; i += 1) {
      const n = i < b1 ? d1 : d2;
      const d = data.slice(at, at + n); at += n;
      blocks.push({ d, e: ecc(d, ecn) });
    }
    const out = [];
    for (let i = 0; i < Math.max(d1, d2); i += 1) blocks.forEach((b) => { if (i < b.d.length) out.push(b.d[i]); });
    for (let i = 0; i < ecn; i += 1) blocks.forEach((b) => out.push(b.e[i]));
    return out;
  };

  const MASKS = [
    (r, c) => (r + c) % 2 === 0, (r) => r % 2 === 0, (r, c) => c % 3 === 0, (r, c) => (r + c) % 3 === 0,
    (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
    (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
  ];

  const build = (v, words, maskNo) => {
    const n = v * 4 + 17;
    const m = Array.from({ length: n }, () => new Array(n).fill(null));
    const fixed = Array.from({ length: n }, () => new Array(n).fill(false));
    const set = (r, c, on) => { m[r][c] = on; fixed[r][c] = true; };
    const finder = (r0, c0) => {
      for (let r = -1; r <= 7; r += 1) for (let c = -1; c <= 7; c += 1) {
        const rr = r0 + r; const cc = c0 + c;
        if (rr < 0 || cc < 0 || rr >= n || cc >= n) continue;
        const ring = Math.max(Math.abs(r - 3), Math.abs(c - 3));
        set(rr, cc, ring !== 2 && ring !== 4);
      }
    };
    finder(0, 0); finder(0, n - 7); finder(n - 7, 0);
    for (let i = 8; i < n - 8; i += 1) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
    const al = ALIGN[v];
    al.forEach((r) => al.forEach((c) => {
      const last = al[al.length - 1];
      if ((r === 6 && c === 6) || (r === 6 && c === last) || (r === last && c === 6)) return; // under a finder
      for (let y = -2; y <= 2; y += 1) for (let x = -2; x <= 2; x += 1) set(r + y, c + x, Math.max(Math.abs(y), Math.abs(x)) !== 1);
    }));
    set(n - 8, 8, true); // the dark module
    // Format info, then version info (v7+).
    const fmt = bch((EC_M << 3) | maskNo, FORMAT_GEN, 10) ^ FORMAT_MASK;
    const fbit = (i) => ((fmt >>> i) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) set(i, 8, fbit(i));
    set(7, 8, fbit(6)); set(8, 8, fbit(7)); set(8, 7, fbit(8));
    for (let i = 9; i < 15; i += 1) set(8, 14 - i, fbit(i));
    for (let i = 0; i < 8; i += 1) set(8, n - 1 - i, fbit(i));
    for (let i = 8; i < 15; i += 1) set(n - 15 + i, 8, fbit(i));
    if (v >= 7) {
      const ver = bch(v, VERSION_GEN, 12);
      for (let i = 0; i < 18; i += 1) {
        const on = ((ver >>> i) & 1) === 1;
        const a = Math.floor(i / 3); const b = (i % 3) + n - 11;
        set(a, b, on); set(b, a, on);
      }
    }
    // Data, in two-column strips from the bottom right, skipping the timing column.
    const bits = [];
    words.forEach((w) => { for (let i = 7; i >= 0; i -= 1) bits.push((w >>> i) & 1); });
    for (let i = 0; i < REMAINDER[v]; i += 1) bits.push(0);
    let k = 0; let up = true;
    for (let col = n - 1; col > 0; col -= 2) {
      if (col === 6) col -= 1;
      for (let t = 0; t < n; t += 1) {
        const r = up ? n - 1 - t : t;
        for (let x = 0; x < 2; x += 1) {
          const c = col - x;
          if (fixed[r][c]) continue;
          const bit = k < bits.length ? bits[k] === 1 : false; k += 1;
          m[r][c] = MASKS[maskNo](r, c) ? !bit : bit;
        }
      }
      up = !up;
    }
    return m;
  };

  const penalty = (m) => {
    const n = m.length; let p = 0;
    const line = (get) => {
      for (let i = 0; i < n; i += 1) {
        let run = 1;
        for (let j = 1; j <= n; j += 1) {
          if (j < n && get(i, j) === get(i, j - 1)) run += 1;
          else { if (run >= 5) p += run - 2; run = 1; }
        }
        for (let j = 0; j + 10 < n; j += 1) {
          const s = Array.from({ length: 11 }, (_, x) => (get(i, j + x) ? 1 : 0)).join('');
          if (s === '10111010000' || s === '00001011101') p += 40;
        }
      }
    };
    line((i, j) => m[i][j]); line((i, j) => m[j][i]);
    let dark = 0;
    for (let r = 0; r < n; r += 1) for (let c = 0; c < n; c += 1) {
      if (m[r][c]) dark += 1;
      if (r + 1 < n && c + 1 < n && m[r][c] === m[r + 1][c] && m[r][c] === m[r][c + 1] && m[r][c] === m[r + 1][c + 1]) p += 3;
    }
    p += Math.floor(Math.abs((dark * 20) / (n * n) - 10)) * 10;
    return p;
  };

  const matrix = (text, maskNo) => {
    const bytes = Array.from(new TextEncoder().encode(text));
    let v = 1;
    while (v <= MAX_VERSION && capacity(v) < bytes.length + (v < 10 ? 2 : 3)) v += 1;
    if (v > MAX_VERSION) throw new Error('qr-too-long');
    const words = codewords(bytes, v);
    if (maskNo !== undefined) return build(v, words, maskNo);
    let best = null; let bestP = Infinity;
    for (let i = 0; i < MASKS.length; i += 1) {
      const mm = build(v, words, i); const p = penalty(mm);
      if (p < bestP) { best = mm; bestP = p; }
    }
    return best;
  };

  const svg = (text) => {
    const m = matrix(text);
    const size = m.length + QUIET * 2;
    let d = '';
    m.forEach((row, r) => row.forEach((on, c) => { if (on) d += `M${c + QUIET} ${r + QUIET}h1v1h-1z`; }));
    const ns = 'http://www.w3.org/2000/svg';
    const el = document.createElementNS(ns, 'svg');
    el.setAttribute('viewBox', `0 0 ${size} ${size}`);
    el.setAttribute('shape-rendering', 'crispEdges');
    el.setAttribute('role', 'img');
    const bg = document.createElementNS(ns, 'rect');
    bg.setAttribute('width', size); bg.setAttribute('height', size); bg.setAttribute('fill', '#fff');
    const path = document.createElementNS(ns, 'path');
    path.setAttribute('d', d); path.setAttribute('fill', '#000');
    el.append(bg, path);
    return el;
  };

  window.TickrQR = { svg, matrix };
})();
