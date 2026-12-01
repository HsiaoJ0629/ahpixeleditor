// Import pixel art: recover the original pixels of an upscaled pixel-art image (design.md decision 21).
// Finds the pixel grid, takes one colour per cell, clears a plain background, builds a palette.
// Exact for pixel art with a visible grid; anything else is resized to fit 256 px and reported as approximate.
import { checkInt, createImage, type Hex, type Sprite } from './model.js';

export interface Rgba { width: number; height: number; data: Uint8Array } // 4 bytes per pixel, row-major
export interface PixelArtOptions {
  maxColors?: number; // median-cut colours before the accent pass, 2..247; default 40
  removeBackground?: boolean; // clear a plain background reached from the edges (light, or one colour along most of the edge); default true
  pixelSize?: number; // force the grid size (image pixels per art pixel) instead of detecting it
  /** clear a light grey halo on the outer edge, lone pixels, and odd single pixels inside flat areas; default false */
  cleanup?: boolean;
  /** detectGrid's result for this image, if the caller already has it (detection is the slow step). */
  detected?: { size: number; x: number; y: number } | null;
}
export interface PixelArt {
  width: number; height: number; // art pixels
  colors: Hex[]; // palette, at most 255
  pixels: Int16Array; // -1 = transparent, else index into colors
  grid: { size: number; x: number; y: number }; // image pixels per art pixel, and the grid's offset
  /** detected: a real pixel grid was found (exact). set: pixelSize was given. fitted: the smallest scale
   *  that fits 256 px was used (approximate), because no grid was found (e.g. the image was resized
   *  smoothly, or is not pixel art) or the art at its own grid is bigger than 256 px. */
  how: 'detected' | 'set' | 'fitted';
  fittedBecause?: 'no grid' | 'too big';
  /** with cleanup: art pixels cleared as halo or lone, and odd pixels recoloured to their surroundings */
  cleaned?: { halo: number; lone: number; stray: number };
}

/**
 * Cleanup of an import (mostly approximate ones): background-coloured halo cells on the outer edge go
 * (light and grey, within 3 cells of a dark outline; thin saturated details such as a straw stay), then
 * lone cells, then a cell whose colour none of its 8 neighbours shares takes the colour at least 5 of
 * them share, unless it is much lighter than all of them (a highlight).
 */
function cleanCells(cell: (Rgb | null)[], cols: number, rows: number): { halo: number; lone: number; stray: number } {
  const at = (x: number, y: number) => (x >= 0 && y >= 0 && x < cols && y < rows ? cell[y * cols + x] : null);
  const greyish = ([r, g, b]: Rgb) => {
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b), l = (mx + mn) / 510;
    return l > 0.6 && (mx === mn ? 0 : (mx - mn) / (255 - Math.abs(mx + mn - 255))) < 0.25;
  };
  const same = (a: Rgb, b: Rgb) => d2(a, b) < 24 ** 2;
  const lum = ([r, g, b]: Rgb) => 0.299 * r + 0.587 * g + 0.114 * b;
  // A halo hugs a dark outline; light art with no outline nearby (a white shirt's edge) is not a halo.
  const orig = cell.slice();
  const nearDark = (x: number, y: number) => {
    for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) {
      const o = x + dx >= 0 && y + dy >= 0 && x + dx < cols && y + dy < rows ? orig[(y + dy) * cols + x + dx] : null;
      if (o && lum(o) < 90) return true;
    }
    return false;
  };
  const out = { halo: 0, lone: 0, stray: 0 };
  for (let pass = 0; pass < 3; pass++) { // a halo is up to 3 cells deep
    const kill: number[] = [];
    for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
      const c = at(x, y);
      if (c && greyish(c) && (!at(x - 1, y) || !at(x + 1, y) || !at(x, y - 1) || !at(x, y + 1)) && nearDark(x, y)) kill.push(y * cols + x);
    }
    for (const i of kill) cell[i] = null;
    out.halo += kill.length;
  }
  const snap = cell.slice(), near = (x: number, y: number) => {
    const n: Rgb[] = [];
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const c = (dx || dy) && x + dx >= 0 && y + dy >= 0 && x + dx < cols && y + dy < rows ? snap[(y + dy) * cols + x + dx] : null;
      if (c) n.push(c);
    }
    return n;
  };
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) {
    const c = snap[y * cols + x];
    if (!c) continue;
    const n = near(x, y);
    if (n.length <= 1) { cell[y * cols + x] = null; out.lone++; continue; }
    if (n.some((o) => same(o, c))) continue;
    if (lum(c) > 180 && n.every((o) => lum(c) - lum(o) > 60)) continue; // a highlight such as an eye catchlight, not noise
    const best = n.map((o) => ({ o, k: n.filter((p) => same(p, o)).length })).reduce((a, b) => (b.k > a.k ? b : a));
    if (best.k >= 5) { cell[y * cols + x] = best.o; out.stray++; }
  }
  return out;
}

type Rgb = [number, number, number];
const d2 = (a: ArrayLike<number>, b: ArrayLike<number>) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const hex = (c: ArrayLike<number>): Hex => '#' + [0, 1, 2].map((i) => Math.round(c[i]).toString(16).padStart(2, '0')).join('');

function checkImage(img: Rgba): void {
  checkInt(img.width, 'image width', 1, 4096); checkInt(img.height, 'image height', 1, 4096);
  if (img.data.length !== img.width * img.height * 4) throw new Error('image data must be width x height x 4 bytes');
}

/** Colour change between neighbours, summed per column (axis x) or per row (axis y). */
function edges(img: Rgba, axis: 'x' | 'y'): Float64Array {
  const { width: w, height: h, data: d } = img, out = new Float64Array(axis === 'x' ? w : h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (axis === 'x' ? x === 0 : y === 0) continue;
      const p = (y * w + x) * 4, q = axis === 'x' ? p - 4 : p - w * 4;
      out[axis === 'x' ? x : y] += Math.abs(d[p] - d[q]) + Math.abs(d[p + 1] - d[q + 1]) + Math.abs(d[p + 2] - d[q + 2]) + Math.abs(d[p + 3] - d[q + 3]);
    }
  }
  return out;
}

/**
 * How strongly edges line up on a grid of this period, the best offset, and `spread`: whether edge lines
 * fall on every residue class of the line number mod 2, 3 and 5. On the true grid they do (about 1); on a
 * fraction of it (1/2, 1/3, 1/4, 1/5, 1/6 of the true size) only one class in m carries edges (near 0).
 */
function comb(sig: Float64Array, mean: number, p: number): { score: number; offset: number; oddEven: number } {
  let best = { score: 0, offset: 0, oddEven: 0 };
  const steps = Math.max(4, Math.ceil(p * 4));
  for (let s = 0; s < steps; s++) {
    const o = (s * p) / steps;
    let tot = 0, lines = 0;
    const edgeLines: boolean[] = []; // lines with an above-average edge
    for (let k = 0; o + k * p < sig.length - 1; k++) {
      const v = sig[Math.round(o + k * p)];
      tot += v; lines++;
      edgeLines.push(v > mean);
    }
    const score = lines ? tot / lines / mean : 0;
    if (score > best.score) {
      // counts of edge lines per residue class, not strengths: one strong outline must not decide it
      let spread = 1;
      for (const m of [2, 3, 5]) {
        if (edgeLines.filter(Boolean).length < 4 * m) continue; // too few edge lines to judge this m
        const hits = new Array<number>(m).fill(0), n = new Array<number>(m).fill(0);
        edgeLines.forEach((e, k) => { n[k % m]++; if (e) hits[k % m]++; });
        const rates = hits.map((h, i) => (n[i] ? h / n[i] : 0));
        spread = Math.min(spread, Math.min(...rates) / (Math.max(...rates) || 1));
      }
      best = { score, offset: o, oddEven: spread };
    }
  }
  return best;
}

/** Mean colour variance inside cells (their inner part), ignoring near-white and transparent cells. */
function cellSpread(img: Rgba, size: number, ox: number, oy: number): number {
  const { width: w, height: h, data: d } = img;
  let tot = 0, n = 0;
  for (let y0 = oy; y0 + size <= h; y0 += size) {
    for (let x0 = ox; x0 + size <= w; x0 += size) {
      const xs = Math.floor(x0 + size * 0.2), xe = Math.ceil(x0 + size * 0.8), ys = Math.floor(y0 + size * 0.2), ye = Math.ceil(y0 + size * 0.8);
      let m = [0, 0, 0], c = 0;
      for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) { const p = (y * w + x) * 4; m[0] += d[p]; m[1] += d[p + 1]; m[2] += d[p + 2]; c++; }
      if (c < 2) continue;
      m = m.map((v) => v / c);
      if (Math.min(...m) > 235) continue;
      let v = 0;
      for (let y = ys; y < ye; y++) for (let x = xs; x < xe; x++) { const p = (y * w + x) * 4; v += d2([d[p], d[p + 1], d[p + 2]], m); }
      tot += v / c; n++;
    }
  }
  return n ? tot / n : Infinity;
}

/**
 * The pixel grid: image pixels per art pixel (may be fractional, e.g. 5.12) and its offset, or null.
 * See the comment in the body for how the true size is told apart from its multiples and fractions.
 */
/**
 * Pixel size from colour runs: in pixel art nearly every run of one colour along a row or column is a
 * whole number of art pixels long. Scores each size by how close the runs are to whole multiples of it,
 * and takes the LARGEST size scoring near the best (halves and thirds also fit every run; double the
 * size misses half of them). Null when no size fits clearly (smoothed images, photos).
 */
function runLengthSize(img: Rgba): number | null {
  const { width: w, height: h, data: d } = img, runs: number[] = [];
  const near = (p: number, q: number) => Math.abs(d[p] - d[q]) + Math.abs(d[p + 1] - d[q + 1]) + Math.abs(d[p + 2] - d[q + 2]) + Math.abs(d[p + 3] - d[q + 3]) <= 36;
  const scan = (count: number, len: number, at: (line: number, i: number) => number) => {
    const step = Math.max(1, Math.floor(count / 200)); // up to 200 lines each way
    for (let line = 0; line < count; line += step) {
      let start = 0;
      for (let i = 1; i <= len; i++) {
        if (i < len && near(at(line, i), at(line, start))) continue;
        if (start > 0 && i < len && i - start >= 2) runs.push(i - start); // runs touching the image edge are cut off
        start = i;
      }
    }
  };
  scan(h, w, (y, x) => (y * w + x) * 4);
  scan(w, h, (x, y) => (y * w + x) * 4);
  if (runs.length < 20) return null;
  const byLen = new Map<number, number>(); // length -> count, so scoring costs per distinct length
  for (const r of runs) byLen.set(r, (byLen.get(r) ?? 0) + 1);
  const lens = [...byLen];
  const maxP = Math.min(256, Math.floor(Math.min(w, h) / 3));
  const scores: { p: number; s: number }[] = [];
  for (let p = 2; p <= maxP; p = Math.round((p + 0.02) * 100) / 100) {
    let s = 0, n = 0;
    for (const [r, c] of lens) {
      if (r > p * 16) continue; // long runs (backgrounds) fit almost any size
      const q = r / p, k = Math.round(q);
      n += c;
      if (k >= 1) s += c * Math.max(0, 1 - 4 * Math.abs(q - k));
    }
    if (n >= 20) scores.push({ p, s: s / n });
  }
  if (!scores.length) return null;
  const best = Math.max(...scores.map((x) => x.s));
  if (best < 0.6) return null;
  // the largest size scoring near the best, then the centre of its peak (sizes within 3 % of it that
  // score highest; ties: their middle), since the score stays high for a little either side
  const pick = scores.filter((x) => x.s >= best * 0.95).reduce((a, b) => (b.p > a.p ? b : a)).p;
  const peak = scores.filter((x) => Math.abs(x.p - pick) <= pick * 0.03);
  const top = Math.max(...peak.map((x) => x.s)), tops = peak.filter((x) => x.s >= top - 1e-9);
  return tops[Math.floor(tops.length / 2)].p;
}

export function detectGrid(img: Rgba): { size: number; x: number; y: number } | null {
  checkImage(img);
  const cx = edges(img, 'x'), cy = edges(img, 'y');
  const mx = cx.reduce((a, b) => a + b, 0) / cx.length, my = cy.reduce((a, b) => a + b, 0) / cy.length;
  if (!mx || !my) return null;
  // 1. clean pixel art: the size from colour runs, its offset from the edges, if the cells are uniform
  const rl = runLengthSize(img);
  if (rl !== null) {
    const ox = comb(cx, mx, rl).offset, oy = comb(cy, my, rl).offset;
    const inner = cellSpread(img, rl, ox, oy), twice = cellSpread(img, rl * 2, ox, oy);
    if (inner < 400 && (inner < twice * 0.5 || inner < 4)) return { size: Math.abs(rl - Math.round(rl)) <= 0.03 ? Math.round(rl) : rl, x: ox, y: oy };
  }
  // 2. otherwise: edge-strength search over sizes (see below)
  const maxP = Math.min(64, Math.floor(Math.min(img.width, img.height) / 3)); // at least 3 cells per side
  const found: { p: number; score: number; x: number; y: number; oddEven: number }[] = [];
  for (let p = 2; p <= maxP; p = Math.round((p + 0.02) * 100) / 100) {
    const a = comb(cx, mx, p), b = comb(cy, my, p);
    found.push({ p, score: (a.score + b.score) / 2, x: a.offset, y: b.offset, oddEven: Math.min(a.oddEven, b.oddEven) });
  }
  if (!found.length) return null;
  const top = Math.max(...found.map((f) => f.score));
  if (top < 1.5) return null; // edges do not line up on any grid
  // Scores alone cannot decide: multiples of the true size hit its edges too (and can outscore it by
  // landing on just the strongest lines), and big sizes sample few lines. So: every size scoring
  // reasonably (neighbours 0.02 apart count once), smallest first, and the first that is a real grid wins:
  //  - its odd and even lines both carry edges (rules out half the true size), and
  //  - its cells are uniform, clearly more than at double the size (rules out noise and mismatches).
  // Multiples are larger than the true size, so they are only reached if it fails.
  const byKey = new Map<number, (typeof found)[number]>();
  for (const f of found) {
    if (f.score < Math.max(1.5, top * 0.3)) continue; // low bar: one strong outline can lift a multiple far above the true size
    const key = Math.round(f.p * 4), had = byKey.get(key);
    if (!had || f.score > had.score) byKey.set(key, f);
  }
  const candidates = [...byKey.values()].filter((c) => c.oddEven >= 0.35).sort((a, b) => a.p - b.p).slice(0, 40);
  for (const c of candidates) {
    const inner = cellSpread(img, c.p, c.x, c.y), twice = cellSpread(img, c.p * 2, c.x, c.y);
    // (flat, noise-free art is uniform at double the size too; then exact uniformity is enough)
    if (inner < 400 && (inner < twice * 0.5 || inner < 4)) {
      const size = Math.abs(c.p - Math.round(c.p)) <= 0.03 ? Math.round(c.p) : c.p; // 3.98 is a 4x scale
      return { size, x: c.x, y: c.y };
    }
  }
  return null; // no grid with uniform cells: not pixel art
}

/** Median cut: split the box with the widest channel range at its weighted median, until k boxes. */
function medianCut(colors: { c: Rgb; n: number }[], k: number): Rgb[] {
  let boxes = [colors];
  while (boxes.length < k) {
    let bi = -1, bch = 0, brange = 0;
    boxes.forEach((b, i) => {
      if (b.length < 2) return;
      for (let ch = 0; ch < 3; ch++) {
        const vs = b.map((x) => x.c[ch]), range = Math.max(...vs) - Math.min(...vs);
        if (range > brange) { brange = range; bi = i; bch = ch; }
      }
    });
    if (bi < 0) break;
    const b = [...boxes[bi]].sort((u, v) => u.c[bch] - v.c[bch]);
    const half = b.reduce((s, x) => s + x.n, 0) / 2;
    let acc = 0, cut = 1;
    for (let i = 0; i < b.length - 1; i++) { acc += b[i].n; if (acc >= half) { cut = i + 1; break; } }
    boxes.splice(bi, 1, b.slice(0, cut), b.slice(cut));
  }
  return boxes.map((b) => {
    const n = b.reduce((s, x) => s + x.n, 0);
    return [0, 1, 2].map((ch) => Math.round(b.reduce((s, x) => s + x.c[ch] * x.n, 0) / n)) as Rgb;
  });
}

export function pixelArtFromImage(img: Rgba, opts: PixelArtOptions = {}): PixelArt {
  checkImage(img);
  const k = opts.maxColors === undefined ? 40 : checkInt(opts.maxColors, 'maxColors', 2, 247);
  // at 1:1 every image pixel is an art pixel, so there is no offset to find
  const atScale = (s: number) => (s === 1 ? { size: 1, x: 0, y: 0 } : { size: s, x: comb(edges(img, 'x'), 1, s).offset, y: comb(edges(img, 'y'), 1, s).offset });
  let grid: { size: number; x: number; y: number } | null, how: PixelArt['how'];
  if (opts.pixelSize !== undefined) {
    if (!(typeof opts.pixelSize === 'number' && opts.pixelSize >= 1 && opts.pixelSize <= 256)) throw new Error('pixelSize must be a number from 1 to 256');
    grid = atScale(opts.pixelSize); how = 'set';
  } else {
    grid = opts.detected !== undefined ? opts.detected : detectGrid(img); how = 'detected';
    // No clear grid (pixel art resized smoothly, or not pixel art): the smallest scale that fits the
    // 256 px limit, 1 for small images. Approximate, and reported as such.
    if (!grid) { grid = atScale(Math.max(1, Math.ceil((Math.max(img.width, img.height) / 256) * 100) / 100)); how = 'fitted'; }
  }

  // 1. one colour per cell: the most common 4-bit bucket of the cell's inner pixels, as that bucket's mean
  const { size: P } = grid, { width: W, height: H, data: d } = img;
  // keep a partial first cell when more than half of it is inside the image (offset 3.5 on a 4 px grid)
  const OX = grid.x > P / 2 ? grid.x - P : grid.x, OY = grid.y > P / 2 ? grid.y - P : grid.y;
  const cols = Math.floor((W - OX) / P + 0.01), rows = Math.floor((H - OY) / P + 0.01);
  const cell = new Array<Rgb | null>(cols * rows);
  const count = new Map<number, { n: number; s: Rgb }>();
  for (let cy = 0; cy < rows; cy++) {
    for (let cx = 0; cx < cols; cx++) {
      count.clear();
      const m = P >= 3 ? 0.22 : 0; // skip the blurred cell borders when cells are big enough
      const xs = Math.floor(OX + (cx + m) * P), xe = Math.max(xs + 1, Math.ceil(OX + (cx + 1 - m) * P));
      const ys = Math.floor(OY + (cy + m) * P), ye = Math.max(ys + 1, Math.ceil(OY + (cy + 1 - m) * P));
      for (let y = Math.max(0, ys); y < Math.min(ye, H); y++) {
        for (let x = Math.max(0, xs); x < Math.min(xe, W); x++) {
          const p = (y * W + x) * 4, key = d[p + 3] < 128 ? -1 : ((d[p] >> 4) << 8) | ((d[p + 1] >> 4) << 4) | (d[p + 2] >> 4);
          const e = count.get(key) ?? { n: 0, s: [0, 0, 0] as Rgb };
          e.n++; e.s[0] += d[p]; e.s[1] += d[p + 1]; e.s[2] += d[p + 2];
          count.set(key, e);
        }
      }
      let best = -2, bn = 0;
      for (const [key, e] of count) if (e.n > bn) { bn = e.n; best = key; }
      const e = count.get(best);
      cell[cy * cols + cx] = best === -1 || !e ? null : (e.s.map((v) => v / e.n) as Rgb);
    }
  }

  // 2. plain background -> transparent: flood in from the edges through background cells. The background
  // is anything light and low in colour (white, a sticker border and its pale shadow), plus the colour
  // most edge cells share if at least 75 % do (a sprite on a plain colour; not a scene or a photo).
  if (opts.removeBackground ?? true) {
    const edge: (Rgb | null)[] = [];
    for (let x = 0; x < cols; x++) edge.push(cell[x], cell[(rows - 1) * cols + x]);
    for (let y = 1; y < rows - 1; y++) edge.push(cell[y * cols], cell[y * cols + cols - 1]);
    const groups = new Map<number, { n: number; s: Rgb }>();
    for (const c of edge) {
      if (!c) continue;
      const key = ((c[0] >> 5) << 6) | ((c[1] >> 5) << 3) | (c[2] >> 5), e = groups.get(key) ?? { n: 0, s: [0, 0, 0] as Rgb };
      e.n++; e.s[0] += c[0]; e.s[1] += c[1]; e.s[2] += c[2];
      groups.set(key, e);
    }
    const top = [...groups.values()].sort((a, b) => b.n - a.n)[0];
    // of ALL edge cells: a border that is already transparent has no plain colour to remove
    const plain = top && top.n >= edge.length * 0.75 ? (top.s.map((v) => v / top.n) as Rgb) : null;
    const light = (c: Rgb) => Math.min(...c) >= 205 && Math.max(...c) - Math.min(...c) <= 30;
    const bg = (c: Rgb | null) => !c || light(c) || (!!plain && d2(c, plain) <= 40 ** 2);
    const seen = new Uint8Array(cols * rows), stack: number[] = [];
    for (let x = 0; x < cols; x++) stack.push(x, (rows - 1) * cols + x);
    for (let y = 0; y < rows; y++) stack.push(y * cols, y * cols + cols - 1);
    while (stack.length) {
      const i = stack.pop()!;
      if (seen[i] || !bg(cell[i])) continue;
      seen[i] = 1; cell[i] = null;
      const x = i % cols, y = (i - x) / cols;
      if (x > 0) stack.push(i - 1); if (x < cols - 1) stack.push(i + 1);
      if (y > 0) stack.push(i - cols); if (y < rows - 1) stack.push(i + cols);
    }
  }

  const cleaned = opts.cleanup ? cleanCells(cell, cols, rows) : undefined;

  // crop to the art
  let x0 = cols, x1 = -1, y0 = rows, y1 = -1;
  for (let y = 0; y < rows; y++) for (let x = 0; x < cols; x++) if (cell[y * cols + x]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  if (x1 < 0) throw new Error('nothing left after removing the background');
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  if (w > 256 || h > 256) {
    if (how === 'set') throw new Error(`at that scale the art is ${w}x${h} pixels; the editor's limit is 256x256`);
    // too big at its own grid (or at the first fitted guess): fit the art's own extent into 256 px
    const scale = Math.ceil(((Math.max(w, h) * grid.size) / 256) * 100) / 100 + (how === 'fitted' ? 0.01 : 0);
    const r = pixelArtFromImage(img, { ...opts, pixelSize: scale });
    return { ...r, how: 'fitted', fittedBecause: how === 'detected' ? 'too big' : 'no grid' };
  }
  const art: (Rgb | null)[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) art.push(cell[y * cols + x]);

  // 3. palette: median cut, then give badly matched colour groups (small accents) their own colour
  const hist = new Map<string, { c: Rgb; n: number }>();
  for (const c of art) {
    if (!c) continue;
    const r = c.map(Math.round) as Rgb, key = r.join();
    const e = hist.get(key); if (e) e.n++; else hist.set(key, { c: r, n: 1 });
  }
  const palette = medianCut([...hist.values()], k);
  const nearest = (c: Rgb) => { let b = 0; for (let i = 1; i < palette.length; i++) if (d2(c, palette[i]) < d2(c, palette[b])) b = i; return b; };
  for (let extra = 0; extra < 20 && palette.length < 255; extra++) {
    const groups = new Map<number, { n: number; s: Rgb }>();
    for (const c of art) {
      if (!c || d2(c, palette[nearest(c)]) < 32 ** 2) continue;
      const key = ((c[0] >> 5) << 6) | ((c[1] >> 5) << 3) | (c[2] >> 5);
      const e = groups.get(key) ?? { n: 0, s: [0, 0, 0] as Rgb };
      e.n++; e.s[0] += c[0]; e.s[1] += c[1]; e.s[2] += c[2];
      groups.set(key, e);
    }
    const top = [...groups.values()].sort((a, b) => b.n - a.n)[0];
    if (!top || top.n < 3) break;
    palette.push(top.s.map((v) => Math.round(v / top.n)) as Rgb);
  }
  const idx = art.map((c) => (c ? nearest(c) : -1));
  // most used colour first, unused ones dropped
  const uses = new Map<number, number>();
  for (const i of idx) if (i >= 0) uses.set(i, (uses.get(i) ?? 0) + 1);
  const order = [...uses.keys()].sort((a, b) => uses.get(b)! - uses.get(a)! || a - b);
  const remap = new Map(order.map((old, i) => [old, i]));
  return {
    width: w, height: h, colors: order.map((i) => hex(palette[i])),
    pixels: Int16Array.from(idx, (i) => (i < 0 ? -1 : remap.get(i)!)), grid, how,
    ...(how === 'fitted' ? { fittedBecause: 'no grid' as const } : {}),
    ...(cleaned ? { cleaned } : {}),
  };
}

/** A one-layer, one-frame sprite of the art: palette slot 0 transparent, then the art's colours. */
export function spriteFromPixelArt(art: PixelArt, name: string): Sprite {
  const colors = ['#000000', ...art.colors];
  const image = createImage(art.width, art.height);
  art.pixels.forEach((p, i) => { image.pixels[i] = p + 1; });
  return {
    width: art.width, height: art.height, colorMode: 'indexed', palette: { colors },
    layers: [{ id: 'L1', name: name.slice(0, 200) || 'image', visible: true, locked: false }],
    frames: [{ duration: 100 }], cels: [{ layerId: 'L1', frame: 0, image }],
  };
}
