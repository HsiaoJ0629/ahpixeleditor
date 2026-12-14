import type { Hex, Image } from './model.js';

export const CHECK_LIMITS = { lonePercent: 3, loneMin: 4, flatPercent: 10, flatMin: 36, closeColor: 0.04, asymPercent: 2, asymMin: 4 };

export interface Problem { kind: 'floating' | 'lone' | 'flat' | 'close' | 'asymmetric'; score: number }
export interface SpriteCheck {
  opaque: number;
  colorsUsed: number; paletteSize: number;
  lone: { x: number; y: number; index: number; floating: boolean }[];
  flat: { index: number; inner: number; x: number; y: number; w: number; h: number } | null;
  closeColors: { a: number; b: number; distance: number }[];
  asymmetric?: { axis: number; points: { x: number; y: number }[] };
  problems: Problem[];
}

/** Oklab (L, a, b) of a #rrggbb colour, from the published sRGB to Oklab transform. */
export function oklab(color: Hex): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(color.slice(i, i + 2), 16) / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

/** Measures a flattened frame (index 0 is transparent). Limits and meaning: docs/design.md section 14. */
export function checkImage(img: Image, palette: Hex[], opts: { mirror?: number } = {}): SpriteCheck {
  const { width: w, height: h, pixels: px } = img;
  const L = CHECK_LIMITS, mirror = opts.mirror;
  if (mirror !== undefined && (!Number.isFinite(mirror) || !Number.isInteger(mirror * 2))) {
    throw new Error('mirror must be a whole or half pixel');
  }
  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : px[y * w + x]);
  let opaque = 0;
  const used = new Set<number>();
  for (const v of px) if (v) { opaque++; used.add(v); }

  // lone and floating
  const lone: SpriteCheck['lone'] = [];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = px[y * w + x];
    if (!v) continue;
    let same = false, empty = true;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      if (!dx && !dy) continue;
      const n = at(x + dx, y + dy);
      if (n === v) same = true;
      if (n > 0) empty = false;
    }
    if (!same) lone.push({ x, y, index: v, floating: empty });
  }
  const floating = lone.filter((p) => p.floating);
  lone.sort((a, b) => Number(b.floating) - Number(a.floating)); // stable: row order inside each group

  // flat: largest 4-connected one-index region by inner pixels
  let flat: SpriteCheck['flat'] = null;
  const seen = new Uint8Array(w * h);
  for (let s = 0; s < px.length; s++) {
    if (!px[s] || seen[s]) continue;
    const v = px[s];
    let inner = 0, x0 = w, y0 = h, x1 = 0, y1 = 0;
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const i = stack.pop()!, x = i % w, y = (i - x) / w;
      x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y);
      let all = true;
      for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
        if (at(x + dx, y + dy) !== v) { all = false; continue; }
        const j = (y + dy) * w + x + dx;
        if (!seen[j]) { seen[j] = 1; stack.push(j); }
      }
      if (all) inner++;
    }
    if (!flat || inner > flat.inner) flat = { index: v, inner, x: x0, y: y0, w: x1 - x0 + 1, h: y1 - y0 + 1 };
  }

  // touching colours that are close in Oklab
  const pairs = new Set<number>();
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const v = px[y * w + x];
    if (!v) continue;
    for (const n of [at(x + 1, y), at(x, y + 1)]) if (n > 0 && n !== v) pairs.add(Math.min(v, n) * 256 + Math.max(v, n));
  }
  const closeColors: SpriteCheck['closeColors'] = [];
  for (const k of pairs) {
    const a = k >> 8, b = k & 255;
    if (!palette[a] || !palette[b]) continue;
    const p = oklab(palette[a]), q = oklab(palette[b]);
    const distance = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]);
    if (distance < L.closeColor) closeColors.push({ a, b, distance });
  }
  closeColors.sort((p, q) => p.distance - q.distance);

  // silhouette asymmetry
  let asymmetric: SpriteCheck['asymmetric'];
  if (mirror !== undefined) {
    const points: { x: number; y: number }[] = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (px[y * w + x] && at(2 * mirror - 1 - x, y) <= 0) points.push({ x, y });
    }
    asymmetric = { axis: mirror, points };
  }

  const problems: Problem[] = [];
  if (floating.length) problems.push({ kind: 'floating', score: floating.length });
  const loneMax = Math.max(L.loneMin, opaque * L.lonePercent / 100);
  if (lone.length > loneMax) problems.push({ kind: 'lone', score: lone.length / loneMax });
  const flatMax = Math.max(L.flatMin, opaque * L.flatPercent / 100);
  if (flat && flat.inner > flatMax) problems.push({ kind: 'flat', score: flat.inner / flatMax });
  if (closeColors.length) problems.push({ kind: 'close', score: L.closeColor / Math.max(closeColors[0].distance, 1e-6) });
  if (asymmetric) {
    const max = Math.max(L.asymMin, opaque * L.asymPercent / 100);
    if (asymmetric.points.length > max) problems.push({ kind: 'asymmetric', score: asymmetric.points.length / max });
  }
  problems.sort((a, b) => b.score - a.score);
  return { opaque, colorsUsed: used.size, paletteSize: palette.length, lone, flat, closeColors, asymmetric, problems };
}
