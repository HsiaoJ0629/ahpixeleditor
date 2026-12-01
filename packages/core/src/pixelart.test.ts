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
