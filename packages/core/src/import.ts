// Image -> pixel art: resize, quantise, dither, palette merge (design.md §9). Pure; no dependencies.
import type { Cmd } from './commands.js';
import { checkInt, createSprite, DEFAULT_PALETTE, type Hex, type Sprite } from './model.js';

export interface Rgba { width: number; height: number; data: Uint8Array } // 4 bytes per pixel, row-major, not premultiplied
export type FitMode = 'fit' | 'crop';
export type PaletteStyle = 'bw' | 'sepia' | 'green4' | 'rgb15' | 'auto';
export const PALETTE_STYLES: PaletteStyle[] = ['bw', 'sepia', 'green4', 'rgb15', 'auto'];
export interface QuantizeOptions {
  style: PaletteStyle;
  colors?: number; // 2..255, only for 'rgb15' and 'auto'; default 16
  dither: boolean; // Floyd-Steinberg
  whiteToTransparent: boolean; // near-white touching the edge becomes transparent
}
export interface Quantized { colors: Hex[]; pixels: Int16Array } // -1 = transparent, else index into colors

const PRESETS: Record<'bw' | 'sepia' | 'green4', Hex[]> = {
  bw: ['#000000', '#ffffff'],
  sepia: ['#2b1d14', '#4e3524', '#7a5639', '#a67c52', '#cfa77a', '#f0dcb8'],
  green4: ['#1e3b23', '#3e6b35', '#86a83f', '#c4d68a'],
};

type Rgb = [number, number, number];
const pack = ([r, g, b]: Rgb) => (r << 16) | (g << 8) | b;
const unpack = (c: number): Rgb => [(c >> 16) & 255, (c >> 8) & 255, c & 255];
const toHex = (c: Rgb): Hex => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
const fromHex = (h: Hex): Rgb => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)) as Rgb;
const dist = (a: ArrayLike<number>, b: ArrayLike<number>) => (a[0] - b[0]) ** 2 + (a[1] - b[1]) ** 2 + (a[2] - b[2]) ** 2;
const snap5 = (v: number) => Math.round((Math.round((v * 31) / 255) * 255) / 31);

function checkRgba(img: Rgba, what: string): void {
  checkInt(img.width, `${what} width`, 1); checkInt(img.height, `${what} height`, 1);
  if (img.data.length !== img.width * img.height * 4) throw new Error(`${what}: data must be width x height x 4 bytes`);
}

/** Area-average resize into a width x height box (see design.md §9); alpha ends up 0 or 255. */
export function fitImage(src: Rgba, width: number, height: number, mode: FitMode): Rgba {
  checkRgba(src, 'image');
  checkInt(width, 'width', 1, 256); checkInt(height, 'height', 1, 256);
  const sx = width / src.width, sy = height / src.height;
  const s = mode === 'fit' ? Math.min(sx, sy) : Math.max(sx, sy);
  const ox = (width - src.width * s) / 2, oy = (height - src.height * s) / 2;
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      let r = 0, g = 0, b = 0, w = 0, a = 0, n = 0;
      const add = (i: number, j: number) => {
        const p = (j * src.width + i) * 4, al = src.data[p + 3];
        r += src.data[p] * al; g += src.data[p + 1] * al; b += src.data[p + 2] * al; w += al; a += al; n++;
      };
      const i0 = Math.max(0, Math.ceil((x - ox) / s - 0.5)), i1 = Math.min(src.width - 1, Math.ceil((x + 1 - ox) / s - 0.5) - 1);
      const j0 = Math.max(0, Math.ceil((y - oy) / s - 0.5)), j1 = Math.min(src.height - 1, Math.ceil((y + 1 - oy) / s - 0.5) - 1);
      for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) add(i, j);
      if (!n) { // upscaling: the source pixel under the centre, or the letterbox
        const i = Math.floor((x + 0.5 - ox) / s), j = Math.floor((y + 0.5 - oy) / s);
        if (i < 0 || j < 0 || i >= src.width || j >= src.height) continue;
        add(i, j);
      }
      if (a / n < 128) continue;
      const o = (y * width + x) * 4;
      out[o] = Math.round(r / w); out[o + 1] = Math.round(g / w); out[o + 2] = Math.round(b / w); out[o + 3] = 255;
    }
  }
  return { width, height, data: out };
}

/** Deterministic k-means over distinct colours (design.md §9): centres, most used first, with their pixel counts. */
function kmeans(counts: Map<number, number>, k: number): { rgb: Rgb; n: number }[] {
  // Cost is distinct colours x k per round; above 4096 colours, first merge into 15-bit buckets
  // (weighted mean per bucket), which keeps a 256x256 photo well under a second.
  if (counts.size > 4096) {
    const b = new Map<number, number[]>();
    for (const [c, n] of counts) {
      const [r, g, bl] = unpack(c), key = ((r >> 3) << 10) | ((g >> 3) << 5) | (bl >> 3);
      const s = b.get(key) ?? [0, 0, 0, 0];
      s[0] += r * n; s[1] += g * n; s[2] += bl * n; s[3] += n;
      b.set(key, s);
    }
    counts = new Map();
    for (const s of b.values()) {
      const c = pack([0, 1, 2].map((i) => Math.round(s[i] / s[3])) as Rgb);
      counts.set(c, (counts.get(c) ?? 0) + s[3]);
    }
  }
  const cols = [...counts].map(([c, n]) => ({ c, n, rgb: unpack(c) })).sort((a, b) => b.n - a.n || a.c - b.c);
  if (cols.length <= k) return cols.map(({ rgb, n }) => ({ rgb, n }));
  const byValue = [...cols].sort((a, b) => a.c - b.c);
  const cent: number[][] = [[...cols[0].rgb]];
  const near = byValue.map((x) => dist(x.rgb, cent[0]));
  while (cent.length < k) {
    let best = 0;
    for (let i = 1; i < byValue.length; i++) if (near[i] > near[best]) best = i;
    cent.push([...byValue[best].rgb]);
    byValue.forEach((x, i) => { near[i] = Math.min(near[i], dist(x.rgb, cent[cent.length - 1])); });
  }
  const assign = new Array<number>(cols.length).fill(-1);
  for (let it = 0; it < 20; it++) {
    let moved = false;
    cols.forEach((x, i) => {
      let best = 0;
      for (let c = 1; c < k; c++) if (dist(x.rgb, cent[c]) < dist(x.rgb, cent[best])) best = c;
      if (assign[i] !== best) { assign[i] = best; moved = true; }
    });
    if (!moved) break;
    const sum = cent.map(() => [0, 0, 0, 0]);
    cols.forEach((x, i) => { const s = sum[assign[i]]; s[0] += x.rgb[0] * x.n; s[1] += x.rgb[1] * x.n; s[2] += x.rgb[2] * x.n; s[3] += x.n; });
    sum.forEach((s, c) => { if (s[3]) cent[c] = [s[0] / s[3], s[1] / s[3], s[2] / s[3]]; });
  }
  const merged = new Map<number, number>(); // rounded centre -> pixel count, first duplicate wins the slot
  cent.forEach((c, ci) => {
    const key = pack(c.map(Math.round) as Rgb);
    merged.set(key, (merged.get(key) ?? 0) + cols.reduce((n, x, i) => n + (assign[i] === ci ? x.n : 0), 0));
  });
  return [...merged].map(([c, n]) => ({ rgb: unpack(c), n })).sort((a, b) => b.n - a.n);
}

/** Edge-connected near-white (flooding through transparent too, so a letterbox does not hide the background). */
function clearWhiteBackground(data: Uint8Array, w: number, h: number): void {
  const ok = (i: number) => data[i * 4 + 3] < 128 || Math.min(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]) >= 240;
  const seen = new Uint8Array(w * h), stack: number[] = [];
  const push = (x: number, y: number) => { const i = y * w + x; if (x >= 0 && y >= 0 && x < w && y < h && !seen[i] && ok(i)) { seen[i] = 1; stack.push(i); } };
  for (let x = 0; x < w; x++) { push(x, 0); push(x, h - 1); }
  for (let y = 0; y < h; y++) { push(0, y); push(w - 1, y); }
  while (stack.length) {
    const i = stack.pop()!, x = i % w, y = (i - x) / w;
    data[i * 4 + 3] = 0;
    push(x + 1, y); push(x - 1, y); push(x, y + 1); push(x, y - 1);
  }
}

export function quantize(img: Rgba, opts: QuantizeOptions): Quantized {
  checkRgba(img, 'image');
  const k = opts.colors === undefined ? 16 : checkInt(opts.colors, 'colors', 2, 255);
  const { width: w, height: h } = img;
  const data = Uint8Array.from(img.data);
  if (opts.whiteToTransparent) clearWhiteBackground(data, w, h);
  const opaque = (i: number) => data[i * 4 + 3] >= 128;

  let palette: Hex[];
  if (opts.style === 'rgb15' || opts.style === 'auto') {
    const counts = new Map<number, number>();
    for (let i = 0; i < w * h; i++) {
      if (!opaque(i)) continue;
      const c: Rgb = [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]];
      const key = pack(opts.style === 'rgb15' ? (c.map(snap5) as Rgb) : c);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    const rgb = kmeans(counts, k).map((c) => (opts.style === 'rgb15' ? (c.rgb.map(snap5) as Rgb) : c.rgb));
    palette = [...new Set(rgb.map(toHex))];
  } else if (opts.style in PRESETS) {
    palette = [...PRESETS[opts.style]];
  } else throw new Error(`unknown palette style ${JSON.stringify(opts.style)}`);

  const pal = palette.map(fromHex);
  const nearest = (c: ArrayLike<number>) => {
    let best = 0;
    for (let p = 1; p < pal.length; p++) if (dist(c, pal[p]) < dist(c, pal[best])) best = p;
    return best;
  };
  const pixels = new Int16Array(w * h).fill(-1);
  const buf = Float32Array.from(data, (v) => v); // error-diffusion working copy (rgb used)
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!opaque(i) || !pal.length) continue;
      const c = [0, 1, 2].map((ch) => Math.min(255, Math.max(0, buf[i * 4 + ch])));
      const p = nearest(opts.dither ? c : [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]]);
      pixels[i] = p;
      if (!opts.dither) continue;
      const err = c.map((v, ch) => v - pal[p][ch]);
      for (const [dx, dy, f] of [[1, 0, 7], [-1, 1, 3], [0, 1, 5], [1, 1, 1]]) {
        const nx = x + dx, ny = y + dy, j = ny * w + nx;
        if (nx < 0 || nx >= w || ny >= h || !opaque(j)) continue;
        for (let ch = 0; ch < 3; ch++) buf[j * 4 + ch] += (err[ch] * f) / 16;
      }
    }
  }
  return { colors: palette, pixels };
}

/** [setPalette (only if colours were appended), addLayer, setPixels (only if any pixel is opaque)]. */
export function importCmds(sprite: Sprite, img: Rgba, opts: QuantizeOptions, layerId: string, name: string, frame: number): Cmd[] {
  checkRgba(img, 'image');
  if (img.width !== sprite.width || img.height !== sprite.height) throw new Error(`image must be ${sprite.width}x${sprite.height}`);
  checkInt(frame, 'frame', 0, sprite.frames.length - 1);
  const q = quantize(img, opts);
  const used = new Set(q.pixels);
  const colors = [...sprite.palette.colors], slot = new Map<number, number>();
  const added: Hex[] = [];
  q.colors.forEach((c, i) => {
    if (!used.has(i)) return;
    let at = colors.findIndex((e, s) => s >= 1 && e.toLowerCase() === c);
    if (at < 0) { added.push(c); at = colors.length + added.length - 1; }
    slot.set(i, at);
  });
  if (colors.length + added.length > 256) {
    throw new Error(`palette full: needs ${added.length} new colours, ${256 - colors.length} slots free`);
  }
  const points = [];
  for (let i = 0; i < q.pixels.length; i++) {
    if (q.pixels[i] >= 0) points.push({ x: i % img.width, y: Math.floor(i / img.width), index: slot.get(q.pixels[i])! });
  }
  return [
    ...(added.length ? [{ type: 'setPalette', colors: [...colors, ...added] } as Cmd] : []),
    { type: 'addLayer', id: layerId, name },
    ...(points.length ? [{ type: 'setPixels', layerId, frame, points } as Cmd] : []),
  ];
}

/** New one-layer, one-frame sprite from an image already fitted to its size; the caller resets the session with it. */
export function spriteFromImage(img: Rgba, opts: QuantizeOptions, name: string): Sprite {
  checkRgba(img, 'image');
  const q = quantize(img, opts);
  const sprite = createSprite(img.width, img.height, [DEFAULT_PALETTE[0], ...q.colors]);
  sprite.layers[0].name = name;
  const px = sprite.cels[0].image.pixels;
  q.pixels.forEach((v, i) => { px[i] = v + 1; });
  return sprite;
}
