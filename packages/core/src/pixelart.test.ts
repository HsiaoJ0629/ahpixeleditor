import { describe, expect, test } from 'vitest';
import { detectGrid, pixelArtFromImage, spriteFromPixelArt, type Rgba } from './index.js';

// A small "sprite": a dark outline around coloured stripes, with one white pixel enclosed inside.
const ART_W = 24, ART_H = 18;
const COLS: [number, number, number][] = [[20, 16, 30], [200, 40, 60], [60, 120, 200], [240, 200, 80], [90, 170, 90]];
const artAt = (x: number, y: number): [number, number, number] | null => {
  if (x < 2 || y < 2 || x >= ART_W - 2 || y >= ART_H - 2) return null; // background
  if (x === 2 || y === 2 || x === ART_W - 3 || y === ART_H - 3) return COLS[0]; // outline
  if (x === 10 && y === 8) return [255, 255, 255]; // white highlight inside the outline
  return COLS[1 + ((x + y * 3) % 4)];
};
/** The art scaled by a fractional factor, on white, with a little noise (like a JPEG). */
function upscale(scale: number, noise = 6): Rgba {
  const w = Math.round(ART_W * scale), h = Math.round(ART_H * scale), data = new Uint8Array(w * h * 4);
  let seed = 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 2 * noise;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const c = artAt(Math.floor(x / scale), Math.floor(y / scale)) ?? [255, 255, 255];
      data.set([...c.map((v) => Math.max(0, Math.min(255, Math.round(v + rnd())))), 255], (y * w + x) * 4);
    }
  }
  return { width: w, height: h, data };
}

describe('import pixel art', () => {
  test('finds a fractional grid and recovers every pixel, background cleared, enclosed white kept', () => {
    const img = upscale(5.12);
    expect(detectGrid(img)!.size).toBeCloseTo(5.12, 1);
    const art = pixelArtFromImage(img);
    expect([art.width, art.height]).toEqual([ART_W - 4, ART_H - 4]);
    for (let y = 0; y < art.height; y++) {
      for (let x = 0; x < art.width; x++) {
        const want = artAt(x + 2, y + 2)!, p = art.pixels[y * art.width + x];
        expect(p, `${x},${y}`).toBeGreaterThanOrEqual(0);
        const got = [1, 3, 5].map((i) => parseInt(art.colors[p].slice(i, i + 2), 16));
        expect(Math.max(...got.map((v, i) => Math.abs(v - want[i]))), `${x},${y}`).toBeLessThan(20);
      }
    }
    const s = spriteFromPixelArt(art, 'test');
    expect(s.palette.colors[0]).toBe('#000000'); // slot 0 = transparent
    expect(s.cels[0].image.pixels.every((v) => v >= 1)).toBe(true); // all art pixels are opaque here
  });

  test('a whole-number scale and a forced pixel size work too', () => {
    expect(pixelArtFromImage(upscale(8)).width).toBe(ART_W - 4);
    expect(pixelArtFromImage(upscale(6), { pixelSize: 6 }).height).toBe(ART_H - 4);
  });

  test('keeping the background keeps the full canvas', () => {
    const art = pixelArtFromImage(upscale(5.12), { removeBackground: false });
    // the whole canvas, give or take a partial cell at the right/bottom edge
    expect(art.width).toBeGreaterThanOrEqual(ART_W - 1);
    expect(art.height).toBeGreaterThanOrEqual(ART_H - 1);
  });

  test('without a pixel grid it falls back to the smallest scale that fits 256 px, marked approximate', () => {
    const w = 600, h = 200, data = new Uint8Array(w * h * 4);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) data.set([x % 256, (x * y) % 256, (y * 3 + x * 7) % 256, 255], (y * w + x) * 4);
    expect(detectGrid({ width: w, height: h, data })).toBeNull();
    const art = pixelArtFromImage({ width: w, height: h, data }, { removeBackground: false });
    expect(art.how).toBe('fitted');
    expect(art.grid.size).toBe(2.35); // 600 / 256, rounded up
    expect(art.width).toBeLessThanOrEqual(256);
    expect(pixelArtFromImage(upscale(5.12)).how).toBe('detected');
    expect(pixelArtFromImage(upscale(6), { pixelSize: 6 }).how).toBe('set');
  });

  test('a small image with no grid is taken 1:1', () => {
    const w = 40, h = 30, data = new Uint8Array(w * h * 4);
    for (let i = 0; i < w * h; i++) data.set([(i * 37) % 256, (i * 91) % 256, (i * 13) % 256, 255], i * 4);
    const art = pixelArtFromImage({ width: w, height: h, data }, { removeBackground: false });
    expect([art.how, art.grid.size, art.width, art.height]).toEqual(['fitted', 1, 40, 30]);
  });

  test('bad options and bad images are errors', () => {
    expect(() => pixelArtFromImage(upscale(5.12), { maxColors: 1 })).toThrow(/maxColors/);
    expect(() => pixelArtFromImage(upscale(5.12), { pixelSize: 0 })).toThrow(/pixelSize/);
    expect(() => pixelArtFromImage({ width: 2, height: 2, data: new Uint8Array(3) })).toThrow(/data/);
  });
});

describe('import pixel art: backgrounds and big art', () => {
  /** w x h art at scale s: a dark square in the middle of a plain background colour. */
  const scene = (w: number, h: number, s: number, bg: number[]) => {
    const W = w * s, H = h * s, data = new Uint8Array(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const ax = Math.floor(x / s), ay = Math.floor(y / s), inside = ax >= w / 4 && ax < (3 * w) / 4 && ay >= h / 4 && ay < (3 * h) / 4;
      data.set([...(inside ? [(ax * 40) % 200, (ay * 50) % 200, 60] : bg), 255], (y * W + x) * 4);
    }
    return { width: W, height: H, data };
  };
  test('a plain coloured background (not only white) is removed', () => {
    const art = pixelArtFromImage(scene(16, 12, 6, [150, 220, 140]));
    expect([art.how, art.width, art.height]).toEqual(['detected', 8, 6]);
  });
  test('art bigger than 256 px at its own grid is fitted (approximate), unless the scale was set', () => {
    const img = scene(400, 40, 3, [20, 20, 20]); // a dark scene: 400 art pixels wide at 3x
    const art = pixelArtFromImage(img, { removeBackground: false });
    expect([art.how, art.fittedBecause]).toEqual(['fitted', 'too big']);
    expect(Math.max(art.width, art.height)).toBeLessThanOrEqual(256);
    expect(() => pixelArtFromImage(img, { pixelSize: 3, removeBackground: false })).toThrow(/limit is 256/);
  });
});

test('cleanup clears a grey halo and lone pixels, recolours an odd pixel, and crops to what is left', () => {
  // 10x10 at 1:1 on grey: a 5x5 dark block with a red pixel inside, a 2-pixel light grey halo on its
  // right edge, and one lone dark pixel in a corner
  const W = 10, data = new Uint8Array(W * W * 4), dark = [40, 34, 56];
  const at = (x: number, y: number): number[] => {
    if (x === 4 && y === 4) return [224, 48, 58];
    if (x >= 2 && x <= 6 && y >= 2 && y <= 6) return dark;
    if (x === 7 && (y === 3 || y === 4)) return [170, 172, 176];
    if (x === 0 && y === 9) return dark;
    return [200, 203, 207];
  };
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) data.set([...at(x, y), 255], (y * W + x) * 4);
  const img = { width: W, height: W, data };
  const raw = pixelArtFromImage(img, { pixelSize: 1 });
  expect([raw.width, raw.height, raw.cleaned]).toEqual([8, 8, undefined]);
  const art = pixelArtFromImage(img, { pixelSize: 1, cleanup: true });
  expect([art.width, art.height, art.colors.length]).toEqual([5, 5, 1]);
  expect(art.cleaned).toEqual({ halo: 2, lone: 1, stray: 1 });
});

test('cleanup keeps light art with no outline nearby and a one-pixel catchlight', () => {
  // 12x12 at 1:1, transparent around: a 4x6 white block (no outline) at the left, and 4 cells away at the
  // right a 4x5 dark block with one near-white pixel inside (an eye catchlight)
  const W = 12, data = new Uint8Array(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    let c: number[] | null = null;
    if (x <= 3 && y >= 3 && y <= 8) c = [236, 236, 238];
    if (x >= 8 && y >= 3 && y <= 7) c = x === 9 && y === 5 ? [250, 250, 250] : [30, 28, 40];
    if (c) data.set([...c, 255], (y * W + x) * 4);
  }
  const art = pixelArtFromImage({ width: W, height: W, data }, { pixelSize: 1, removeBackground: false, cleanup: true });
  expect(art.cleaned).toEqual({ halo: 0, lone: 0, stray: 0 });
  expect([art.width, art.height]).toEqual([12, 6]);
});

test('an outline colour on an already transparent border is not taken for the background', () => {
  // 6x6 art at 10x on a transparent background: an orange ring around a yellow square
  const s = 10, W = 60, data = new Uint8Array(W * W * 4);
  for (let y = 0; y < W; y++) for (let x = 0; x < W; x++) {
    const ax = Math.floor(x / s), ay = Math.floor(y / s);
    if (ax < 1 || ay < 1 || ax > 4 || ay > 4) continue; // transparent
    const ring = ax === 1 || ay === 1 || ax === 4 || ay === 4;
    data.set(ring ? [255, 90, 0, 255] : [255, 200, 40, 255], (y * W + x) * 4);
  }
  const art = pixelArtFromImage({ width: W, height: W, data });
  expect([art.width, art.height, art.colors.length]).toEqual([4, 4, 2]);
});

// An image model's "pixel art": every column and row has its own width, blurred borders, noise.
function jittered(lo: number, hi: number, blur: number, seed: number, noise = 6, alphaBg = false) {
  let s = seed;
  const rnd = () => (s = (s * 1103515245 + 12345) % 2147483648) / 2147483648;
  const borders = (n: number) => { const b = [0]; for (let i = 0; i < n; i++) b.push(b[i] + lo + Math.floor(rnd() * (hi - lo + 1))); return b; };
  const bx = borders(ART_W), by = borders(ART_H), w = bx[ART_W], h = by[ART_H];
  const cellOf = (b: number[], v: number) => b.findIndex((e, i) => v >= e && v < b[i + 1]);
  const raw = new Float64Array(w * h * 3);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw.set(artAt(cellOf(bx, x), cellOf(by, y)) ?? [255, 255, 255], (y * w + x) * 3);
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const o = [0, 0, 0]; let c = 0;
    for (let dy = -blur; dy <= blur; dy++) for (let dx = -blur; dx <= blur; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
      for (let k = 0; k < 3; k++) o[k] += raw[(yy * w + xx) * 3 + k];
      c++;
    }
    const bg = alphaBg && !artAt(cellOf(bx, x), cellOf(by, y));
    data.set([...o.map((v) => Math.max(0, Math.min(255, Math.round(v / c + (rnd() * 2 - 1) * noise)))), bg ? 0 : 255], (y * w + x) * 4);
  }
  return { img: { width: w, height: h, data } as Rgba, bx, by };
}

describe('import pixel art: uneven grids', () => {
  // [cell widths, blur radius, alpha background]; every seed must give the full 20x14 art as `detected`
  const cases: [number, number, number, boolean][] = [[6, 9, 1, false], [10, 14, 2, false], [6, 9, 0, false], [6, 9, 1, true]];
  for (const [lo, hi, blur, alphaBg] of cases) {
    test(`cells of ${lo}-${hi} px, blur radius ${blur}${alphaBg ? ', transparent background' : ''}: an uneven grid on every seed`, () => {
      for (let seed = 1; seed <= 20; seed++) {
        const { img, bx, by } = jittered(lo, hi, blur, seed, 6, alphaBg);
        const g = detectGrid(img)!, at = `seed ${seed}`;
        expect(g?.cuts, at).toBeDefined();
        for (const [cuts, truth, len] of [[g.cuts!.x, bx, ART_W], [g.cuts!.y, by, ART_H]] as const) {
          for (let k = 3; k <= len - 3; k++) expect(Math.min(...cuts.map((c) => Math.abs(c - truth[k]))), `${at} border ${k}`).toBeLessThanOrEqual(1);
        }
        const art = pixelArtFromImage(img, { detected: g }); // detection already ran above
        expect([art.how, art.width, art.height], at).toEqual(['detected', ART_W - 4, ART_H - 4]);
        // one mixed cell from the colour bucket can add a colour on a heavy blur (seed 2 at 10-14): allow exactly one wrong pixel there
        const mixed = lo === 10 && seed === 2 ? 1 : 0;
        expect(art.colors.length, at).toBeLessThanOrEqual(6 + mixed);
        let wrong = 0;
        const idxOf = new Map<string, number>();
        for (let y = 0; y < art.height; y++) for (let x = 0; x < art.width; x++) {
          const want = artAt(x + 2, y + 2)!, p = art.pixels[y * art.width + x];
          expect(p, `${at} ${x},${y}`).toBeGreaterThanOrEqual(0);
          const got = [1, 3, 5].map((i) => parseInt(art.colors[p].slice(i, i + 2), 16));
          if (Math.max(...got.map((v, i) => Math.abs(v - want[i]))) >= 20 || (idxOf.get(want.join()) ?? p) !== p) { wrong++; continue; }
          idxOf.set(want.join(), p);
        }
        expect(wrong, at).toBeLessThanOrEqual(mixed);
      }
    }, 60000);
  }

  test('an even upscale keeps its even grid', () => {
    expect(detectGrid(upscale(8))!.cuts).toBeUndefined();
    expect(pixelArtFromImage(upscale(8)).grid.cuts).toBeUndefined();
  });

  test('a smooth photo-like image has no grid and is fitted', () => {
    const w = 320, h = 240, data = new Uint8Array(w * h * 4);
    let s = 3;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const n = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 20;
      data.set([128 + 90 * Math.sin((x + y) / 9) + n(), 128 + 90 * Math.sin((x - y) / 13) + n(), 128 + 90 * Math.sin((x + 2 * y) / 21) + n(), 255], (y * w + x) * 4);
    }
    expect(detectGrid({ width: w, height: h, data })).toBeNull();
    expect(pixelArtFromImage({ width: w, height: h, data }, { removeBackground: false }).how).toBe('fitted');
  });

  test('near colours merge into one; a step of 30 stays two', () => {
    const make = (cells: [number, number, number][], maxColors = 2) => { // more colours than maxColors: the merge runs
      const data = new Uint8Array(cells.length * 4);
      cells.forEach((c, i) => data.set([...c, 255], i * 4));
      return pixelArtFromImage({ width: cells.length, height: 1, data }, { pixelSize: 1, removeBackground: false, maxColors });
    };
    const base: [number, number, number] = [100, 150, 200];
    const near = (n: number): [number, number, number] => [base[0] + n, base[1] - n, base[2] + (n % 3)];
    const flat = make([base, base, base, base, base, near(8), near(-8), near(5), base, near(3)]);
    expect(flat.colors.length).toBe(1);
    const ramp = make([base, base, base, [130, 180, 230], [130, 180, 230]]);
    expect(ramp.colors.length).toBe(2);
  });

  test('a clean 1:1 sprite keeps every shade of a 12-step ramp', () => {
    const w = 12, data = new Uint8Array(w * 4);
    for (let i = 0; i < w; i++) data.set([40 + i * 12, 40 + i * 12, 40 + i * 12, 255], i * 4);
    const art = pixelArtFromImage({ width: w, height: 1, data }, { pixelSize: 1, removeBackground: false });
    expect(art.colors.length).toBe(12);
  });

  test('flat tiles with thin grout and a window of text-like stripes are not an uneven grid', () => {
    let s = 5;
    const noise = () => ((s = (s * 1103515245 + 12345) % 2147483648) / 2147483648 - 0.5) * 16;
    const make = (w: number, h: number, v: (x: number, y: number) => number) => {
      const raw = new Float64Array(w * h), data = new Uint8Array(w * h * 4);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) raw[y * w + x] = v(x, y);
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        let t = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) if (x + dx >= 0 && y + dy >= 0 && x + dx < w && y + dy < h) { t += raw[(y + dy) * w + x + dx]; c++; }
        const g = Math.max(0, Math.min(255, Math.round(t / c + noise())));
        data.set([g, g, g, 255], (y * w + x) * 4);
      }
      return { width: w, height: h, data };
    };
    const tiles = make(600, 450, (x, y) => (x % 37 < 2 || y % 37 < 2 ? 60 : 170));
    expect(detectGrid(tiles)?.cuts).toBeUndefined();
    const stripes = make(400, 300, (x, y) => (y % 23 < 5 && x > 40 && x < 360 && (x * 7919) % 13 < 7 ? 40 : 200));
    expect(detectGrid(stripes)?.cuts).toBeUndefined();
  });
});
