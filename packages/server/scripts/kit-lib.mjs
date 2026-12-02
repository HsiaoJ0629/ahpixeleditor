// Helpers for making character-kit sprites (design.md §12). Dev tools only: not in the npm package ("files").
// Pure functions on sprites from @ahpixeleditor/core; the CLI scripts next to this file do the file IO.
import { createImage, createSprite } from '@ahpixeleditor/core';

const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const dist2 = (a, b) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const luma = ([r, g, b]) => 0.299 * r + 0.587 * g + 0.114 * b;
const hex = (c) => `#${c.map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** One-layer, one-frame sprite from a palette and index pixels. */
function spriteOf(width, height, colors, pixels, name = 'Layer 1') {
  const s = createSprite(width, height, colors);
  s.layers[0].name = name;
  s.cels[0].image.pixels.set(pixels);
  return s;
}

/**
 * A generated image (RGBA, grid `grid` image pixels per art pixel, the base drawn with its top-left at `at`)
 * back to art pixels on the base's canvas grown by `pad` on each side. Each cell takes the most common
 * colour of its centre; `key` (the flat background) becomes transparent. Searches `shift` cells around
 * `at` for the offset where the base's opaque pixels match best, since a generator can drift.
 * Returns { sprite, dx, dy, score }: sprite has its own palette (near colours merged), the base's top-left at (pad, pad).
 */
export function importGenerated(img, base, { grid = 8, at = [0, 0], pad = 0, key = [0, 255, 0], keyTol = 90, shift = 1, merge = 18 } = {}) {
  const W = base.width + 2 * pad, H = base.height + 2 * pad;
  const cell = (cx, cy) => {
    const counts = new Map();
    const q = Math.max(1, grid >> 2);
    for (let y = cy * grid + q; y < (cy + 1) * grid - q; y++) for (let x = cx * grid + q; x < (cx + 1) * grid - q; x++) {
      if (x < 0 || y < 0 || x >= img.width || y >= img.height) return null;
      const i = (y * img.width + x) * 4;
      const k = (img.data[i] << 16) | (img.data[i + 1] << 8) | img.data[i + 2];
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    let best = 0, n = -1;
    for (const [k, c] of counts) if (c > n) { n = c; best = k; }
    const c = [best >> 16, (best >> 8) & 255, best & 255];
    return dist2(c, key) <= keyTol * keyTol ? null : c;
  };
  const baseRgb = base.palette.colors.map(rgb), bpx = base.cels[0].image.pixels;
  const grab = (ox, oy) => { // ox, oy: cell of the base's top-left
    const out = [];
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out.push(cell(ox - pad + x, oy - pad + y));
    return out;
  };
  const score = (cells) => { // how well the base's opaque pixels are matched (smaller is better)
    let s = 0;
    for (let y = 0; y < base.height; y++) for (let x = 0; x < base.width; x++) {
      const p = bpx[y * base.width + x]; if (!p) continue;
      const c = cells[(y + pad) * W + x + pad];
      s += c ? Math.min(dist2(c, baseRgb[p]), 30000) : 30000;
    }
    return s;
  };
  let best = null;
  for (let dy = -shift; dy <= shift; dy++) for (let dx = -shift; dx <= shift; dx++) {
    const cells = grab(Math.round(at[0] / grid) + dx, Math.round(at[1] / grid) + dy), s = score(cells);
    if (!best || s < best.score) best = { cells, dx, dy, score: s };
  }
  // palette: merge colours closer than `merge`
  const colors = [[0, 0, 0]], idx = new Uint8Array(W * H);
  best.cells.forEach((c, i) => {
    if (!c) return;
    let j = colors.findIndex((p, k) => k > 0 && dist2(p, c) <= merge * merge);
    if (j < 0) { if (colors.length >= 256) throw new Error('more than 255 colours; raise merge'); j = colors.push(c) - 1; }
    idx[i] = j;
  });
  return { sprite: spriteOf(W, H, colors.map(hex), idx), dx: best.dx, dy: best.dy, score: best.score };
}

/**
 * Rewrites a sprite's colour indexes into `palette` (the library palette): `map` (old index -> slot) first;
 * other used colours go onto `ramp` (slots, dark to light) by brightness rank when given, else to the
 * nearest colour of `palette` (slot 0 never). Every layer and frame. Returns a new sprite and the map used.
 */
export function remapPalette(sprite, palette, { map = {}, ramp } = {}) {
  const used = new Set();
  for (const c of sprite.cels) for (const p of c.image.pixels) if (p) used.add(p);
  const full = new Map(Object.entries(map).map(([k, v]) => [Number(k), Number(v)]));
  const free = [...used].filter((i) => !full.has(i)).sort((a, b) => luma(rgb(sprite.palette.colors[a])) - luma(rgb(sprite.palette.colors[b])));
  const lib = palette.map(rgb);
  free.forEach((i, k) => {
    if (ramp?.length) full.set(i, ramp[Math.min(ramp.length - 1, Math.floor((k * ramp.length) / free.length))]);
    else {
      const c = rgb(sprite.palette.colors[i]);
      let best = 1; for (let j = 2; j < lib.length; j++) if (dist2(lib[j], c) < dist2(lib[best], c)) best = j;
      full.set(i, best);
    }
  });
  for (const [k, v] of full) if (!Number.isInteger(v) || v < 1 || v >= palette.length) throw new Error(`map: colour ${k} -> ${v} is not a slot 1..${palette.length - 1}`);
  const out = structuredClone(sprite);
  out.palette = { colors: [...palette] };
  for (const c of out.cels) c.image.pixels = c.image.pixels.map((p) => (p ? full.get(p) : 0));
  return { sprite: out, map: Object.fromEntries(full) };
}

/**
 * The pixels of `edited` that differ from `base` (same size and palette), as a part: those where the base is
 * transparent go to layer "back", the rest to "front" (a layer with no pixels is left out); cropped to their
 * bounding box. Returns { sprite, x, y } where (x, y) is the crop's top-left on the base canvas.
 */
export function extractPart(base, edited) {
  if (base.width !== edited.width || base.height !== edited.height) throw new Error('base and edited must be the same size');
  if (base.palette.colors.join() !== edited.palette.colors.join()) throw new Error('base and edited must have the same palette (remap first)');
  const W = base.width, b = base.cels[0].image.pixels, e = edited.cels[0].image.pixels;
  let x0 = W, y0 = base.height, x1 = -1, y1 = -1;
  for (let i = 0; i < b.length; i++) if (e[i] && e[i] !== b[i]) {
    const x = i % W, y = (i - x) / W;
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  }
  if (x1 < 0) throw new Error('edited has no new pixels');
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const back = new Uint8Array(w * h), front = new Uint8Array(w * h);
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    const i = y * W + x; if (!e[i] || e[i] === b[i]) continue;
    (b[i] ? front : back)[(y - y0) * w + x - x0] = e[i];
  }
  const layers = [['back', back], ['front', front]].filter(([, p]) => p.some(Boolean));
  const s = spriteOf(w, h, base.palette.colors, layers[0][1], layers[0][0]);
  if (layers[1]) {
    s.layers.push({ id: 'L2', name: layers[1][0], visible: true, locked: false });
    const img = createImage(w, h); img.pixels.set(layers[1][1]);
    s.cels.push({ layerId: 'L2', frame: 0, image: img });
  }
  return { sprite: s, x: x0, y: y0 };
}
