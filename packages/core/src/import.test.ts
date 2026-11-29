import { describe, expect, test } from 'vitest';
import { createSprite, fitImage, History, importCmds, quantize, spriteFromImage, type QuantizeOptions, type Rgba } from './index.js';

type C = [number, number, number, number?];
/** Image from rows of colours, row-major. */
const img = (w: number, h: number, px: C[]): Rgba => ({ width: w, height: h, data: Uint8Array.from(px.flatMap(([r, g, b, a = 255]) => [r, g, b, a])) });
const solid = (w: number, h: number, c: C) => img(w, h, Array<C>(w * h).fill(c));
const opts = (o: Partial<QuantizeOptions> = {}): QuantizeOptions => ({ style: 'auto', dither: false, whiteToTransparent: false, ...o });
const alphaAt = (i: Rgba, x: number, y: number) => i.data[(y * i.width + x) * 4 + 3];
const noise = (n: number): C[] => Array.from({ length: n }, (_, i) => [(i * 37) % 256, (i * 91) % 256, (i * 53) % 256]);

describe('fitImage', () => {
  test('output is box-sized; fit letterboxes a wide image, crop fills it', () => {
    const wide = solid(8, 4, [200, 0, 0]);
    const fit = fitImage(wide, 4, 4, 'fit');
    expect([fit.width, fit.height, fit.data.length]).toEqual([4, 4, 64]);
    expect([0, 1, 2, 3].map((y) => alphaAt(fit, 0, y))).toEqual([0, 255, 255, 0]); // bars top and bottom
    const crop = fitImage(wide, 4, 4, 'crop');
    expect([0, 1, 2, 3].map((y) => alphaAt(crop, 0, y))).toEqual([255, 255, 255, 255]);
    const tall = fitImage(solid(4, 8, [0, 0, 200]), 4, 4, 'fit');
    expect([0, 1, 2, 3].map((x) => alphaAt(tall, x, 0))).toEqual([0, 255, 255, 0]); // bars left and right
  });

  test('downscale averages by alpha, upscale repeats pixels, low alpha becomes transparent', () => {
    const down = fitImage(img(2, 1, [[255, 0, 0], [0, 0, 255]]), 1, 1, 'fit');
    expect(Array.from(down.data)).toEqual([128, 0, 128, 255]);
    const up = fitImage(img(2, 1, [[255, 0, 0], [0, 0, 255]]), 4, 2, 'crop');
    expect(Array.from(up.data.subarray(0, 8))).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);
    expect(up.data[8]).toBe(0); // third pixel is the blue one
    expect(alphaAt(fitImage(img(1, 1, [[9, 9, 9, 100]]), 1, 1, 'fit'), 0, 0)).toBe(0);
    expect(alphaAt(fitImage(img(1, 1, [[9, 9, 9, 200]]), 1, 1, 'fit'), 0, 0)).toBe(255);
  });

  test('bad input throws', () => {
    expect(() => fitImage({ width: 2, height: 2, data: new Uint8Array(3) }, 1, 1, 'fit')).toThrow(/width x height x 4/);
    expect(() => fitImage(solid(2, 2, [0, 0, 0]), 0, 1, 'fit')).toThrow();
    expect(() => fitImage(solid(2, 2, [0, 0, 0]), 257, 1, 'fit')).toThrow();
  });
});

describe('quantize', () => {
  const photo = img(8, 8, noise(64));
  const inPalette = (q: { colors: string[]; pixels: Int16Array }) => q.pixels.every((p) => p >= 0 && p < q.colors.length);

  test('fixed styles use only their colours', () => {
    for (const [style, n] of [['bw', 2], ['sepia', 6], ['green4', 4]] as const) {
      const q = quantize(photo, opts({ style }));
      expect(q.colors).toHaveLength(n);
      expect(inPalette(q)).toBe(true);
    }
    expect(quantize(solid(1, 1, [10, 10, 10]), opts({ style: 'bw' })).colors[0]).toBe('#000000');
  });

  test('auto and rgb15 give at most `colors` colours; rgb15 colours are 5-bit', () => {
    const a = quantize(photo, opts({ style: 'auto', colors: 5 }));
    expect(a.colors.length).toBeLessThanOrEqual(5);
    expect(inPalette(a)).toBe(true);
    const r = quantize(photo, opts({ style: 'rgb15', colors: 6 }));
    expect(r.colors.length).toBeLessThanOrEqual(6);
    const on5 = new Set(Array.from({ length: 32 }, (_, q) => Math.round((q * 255) / 31)));
    for (const c of r.colors) for (const i of [1, 3, 5]) expect(on5.has(parseInt(c.slice(i, i + 2), 16))).toBe(true);
    expect(() => quantize(photo, opts({ colors: 1 }))).toThrow();
    expect(() => quantize(photo, opts({ colors: 256 }))).toThrow();
  });

  test('k-means is deterministic and returns fewer colours when the image has fewer', () => {
    const q1 = quantize(photo, opts({ colors: 4 })), q2 = quantize(photo, opts({ colors: 4 }));
    expect(q2).toEqual(q1);
    const two = quantize(img(2, 2, [[255, 0, 0], [255, 0, 0], [0, 0, 255], [0, 255, 0]]), opts({ colors: 16 }));
    expect(two.colors).toEqual(['#ff0000', '#0000ff', '#00ff00']); // most used first, ties by value
    expect(Array.from(two.pixels)).toEqual([0, 0, 1, 2]);
  });

  test('transparent pixels stay -1', () => {
    const q = quantize(img(2, 1, [[10, 10, 10, 0], [250, 0, 0]]), opts());
    expect(Array.from(q.pixels)).toEqual([-1, 0]);
    expect(quantize(solid(2, 1, [1, 1, 1, 0]), opts()).colors).toEqual([]);
  });

  test('near-white becomes transparent only when connected to the edge', () => {
    const W: C = [255, 255, 255], B: C = [0, 0, 0];
    // 5x5: white border, black ring, white spot in the middle
    const px: C[] = [];
    for (let y = 0; y < 5; y++) for (let x = 0; x < 5; x++) px.push(x === 0 || y === 0 || x === 4 || y === 4 ? W : x === 2 && y === 2 ? W : B);
    const q = quantize(img(5, 5, px), opts({ style: 'bw', whiteToTransparent: true }));
    expect(q.pixels[0]).toBe(-1);
    expect(q.pixels[12]).toBeGreaterThanOrEqual(0); // enclosed white spot kept
    expect(quantize(img(5, 5, px), opts({ style: 'bw' })).pixels[0]).toBeGreaterThanOrEqual(0);
  });

  test('Floyd-Steinberg: 50% grey in black and white mixes both; without dither it is one colour', () => {
    const grey = solid(8, 8, [128, 128, 128]);
    const plain = new Set(quantize(grey, opts({ style: 'bw' })).pixels);
    expect(plain.size).toBe(1);
    const d = quantize(grey, opts({ style: 'bw', dither: true }));
    expect(new Set(d.pixels)).toEqual(new Set([0, 1]));
    const whites = d.pixels.filter((p) => p === 1).length;
    expect(whites).toBeGreaterThan(20);
    expect(whites).toBeLessThan(44);
  });
});

describe('importCmds', () => {
  const two = img(2, 1, [[255, 0, 0], [0, 255, 0]]);

  test('appends new colours, adds a layer and sets pixels; one undo reverts all', () => {
    const s = createSprite(2, 1, ['#000000', '#ff0000']);
    const cmds = importCmds(s, two, opts(), 'L2', 'pic', 0);
    expect(cmds.map((c) => c.type)).toEqual(['setPalette', 'addLayer', 'setPixels']);
    expect(cmds[0]).toMatchObject({ colors: ['#000000', '#ff0000', '#00ff00'] }); // red reused at slot 1
    const h = new History(s);
    h.apply({ id: 1, label: 'import', author: 'ai', cmds });
    expect(Array.from(h.sprite.cels.find((c) => c.layerId === 'L2')!.image.pixels)).toEqual([1, 2]);
    h.undo();
    expect(h.sprite.layers).toHaveLength(1);
    expect(h.sprite.palette.colors).toEqual(['#000000', '#ff0000']);
  });

  test('no setPalette when every colour exists; no setPixels when nothing is opaque; slot 0 is not matched', () => {
    const s = createSprite(2, 1, ['#000000', '#ff0000', '#00ff00']);
    expect(importCmds(s, two, opts(), 'L2', 'p', 0).map((c) => c.type)).toEqual(['addLayer', 'setPixels']);
    expect(importCmds(s, solid(2, 1, [0, 0, 0, 0]), opts(), 'L2', 'p', 0).map((c) => c.type)).toEqual(['addLayer']);
    const black = importCmds(createSprite(1, 1, ['#000000']), img(1, 1, [[0, 0, 0]]), opts(), 'L2', 'p', 0);
    expect(black[0]).toMatchObject({ type: 'setPalette', colors: ['#000000', '#000000'] });
  });

  test('palette full throws before building anything; size and frame are checked', () => {
    const s = createSprite(2, 1, Array.from({ length: 255 }, (_, i) => `#${(i + 1).toString(16).padStart(6, '0')}`));
    expect(() => importCmds(s, two, opts(), 'L2', 'p', 0)).toThrow(/palette full: needs 2 new colours, 1 slots free/);
    const t = createSprite(2, 1);
    expect(() => importCmds(t, solid(3, 1, [1, 2, 3]), opts(), 'L2', 'p', 0)).toThrow(/2x1/);
    expect(() => importCmds(t, two, opts(), 'L2', 'p', 1)).toThrow(/frame/);
  });
});

describe('spriteFromImage', () => {
  test('requested size, one layer and frame, palette = transparent + colours, transparent pixels are 0', () => {
    const s = spriteFromImage(img(3, 1, [[255, 0, 0], [0, 0, 0, 0], [0, 0, 255]]), opts(), 'ninja');
    expect([s.width, s.height, s.layers.length, s.frames.length, s.cels.length]).toEqual([3, 1, 1, 1, 1]);
    expect(s.layers[0]).toMatchObject({ id: 'L1', name: 'ninja' });
    expect(s.palette.colors).toEqual(['#000000', '#0000ff', '#ff0000']); // equal counts: lowest value first
    expect(Array.from(s.cels[0].image.pixels)).toEqual([2, 0, 1]);
    expect(spriteFromImage(photo2(), opts({ style: 'sepia' }), 'x').palette.colors).toHaveLength(7);
  });
});
function photo2(): Rgba { return img(4, 4, noise(16)); }
