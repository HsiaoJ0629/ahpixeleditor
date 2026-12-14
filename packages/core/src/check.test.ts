import { describe, expect, test } from 'vitest';
import { checkImage, oklab } from './check.js';
import { createImage, createSprite, type Image } from './model.js';
import { flattenFrame } from './render.js';

/** Rows of digits (0 = transparent) to an image. */
const img = (rows: string[]): Image => {
  const im = createImage(rows[0].length, rows.length);
  rows.forEach((r, y) => [...r].forEach((c, x) => { im.pixels[y * im.width + x] = +c; }));
  return im;
};
const PAL = ['#000000', '#808080', '#d04040', '#40d040', '#4040d0'];
const kinds = (c: ReturnType<typeof checkImage>) => c.problems.map((p) => p.kind);

describe('flattenFrame', () => {
  test('top visible layer wins, hidden layers are skipped, 0 shows the layer below', () => {
    const s = createSprite(3, 1);
    s.layers.push({ id: 'L2', name: 'b', visible: true, locked: false }, { id: 'L3', name: 'c', visible: false, locked: false });
    s.cels[0].image.pixels.set([1, 1, 1]);
    s.cels.push({ layerId: 'L2', frame: 0, image: img(['020']) }, { layerId: 'L3', frame: 0, image: img(['333']) });
    expect(Array.from(flattenFrame(s, 0).pixels)).toEqual([1, 2, 1]);
  });
});

describe('lone and floating', () => {
  test('a diagonal 1 px outline has no lone pixel', () => {
    expect(checkImage(img(['1000', '0100', '0010', '0001']), PAL).lone).toEqual([]);
  });

  test('an eye in a face is lone, not floating; an isolated pixel is floating and listed first', () => {
    const c = checkImage(img(['11100', '12100', '11100', '00000', '00003']), PAL);
    expect(c.lone).toEqual([
      { x: 4, y: 4, index: 3, floating: true },
      { x: 1, y: 1, index: 2, floating: false },
    ]);
    expect(kinds(c)).toEqual(['floating']);
  });

  test('off-canvas counts as different', () => {
    expect(checkImage(img(['1']), PAL).lone).toHaveLength(1);
  });

  test('4 lone pixels in a small sprite are no problem, 5 are', () => {
    expect(kinds(checkImage(img(['1212']), PAL))).toEqual([]);
    expect(kinds(checkImage(img(['12121']), PAL))).toContain('lone');
  });

  test('above 133 opaque px the 3% limit applies', () => {
    const rows = (n: number) => {
      const g = Array.from({ length: 20 }, () => [...'1'.repeat(30)]);
      for (let k = 0; k < n; k++) g[3 + 4 * Math.floor(k / 7)][2 + 4 * (k % 7)] = '3';
      return g.map((r) => r.join(''));
    };
    expect(kinds(checkImage(img(rows(18)), PAL))).not.toContain('lone'); // limit 18 of 600
    expect(kinds(checkImage(img(rows(19)), PAL))).toContain('lone');
  });
});

describe('flat', () => {
  test('a 1 px ring has no inner pixels', () => {
    expect(checkImage(img(['11111', '10001', '10001', '10001', '11111']), PAL).flat?.inner).toBe(0);
  });

  test('a 10x10 block has 64 inner pixels and its box; a 6x6 block (inner 16) is under the flat limit', () => {
    const c = checkImage(img(Array(10).fill('1'.repeat(10))), PAL);
    expect(c.flat).toEqual({ index: 1, inner: 64, x: 0, y: 0, w: 10, h: 10 });
    expect(kinds(c)).toContain('flat');
    expect(kinds(checkImage(img(Array(6).fill('1'.repeat(6))), PAL))).not.toContain('flat'); // inner 16
  });
});

describe('close colours', () => {
  const pal = ['#000000', '#808080', '#828282', '#404040', '#606060'];
  test('touching close colours are reported, apart they are not, a ramp step is not', () => {
    const c = checkImage(img(['1122']), pal);
    expect(c.closeColors).toHaveLength(1);
    expect(c.closeColors[0]).toMatchObject({ a: 1, b: 2 });
    expect(c.closeColors[0].distance).toBeLessThan(0.04);
    expect(kinds(c)).toContain('close');
    expect(checkImage(img(['1002']), pal).closeColors).toEqual([]);
    expect(checkImage(img(['3344']), pal).closeColors).toEqual([]);
  });

  test('Oklab of white and black', () => {
    expect(oklab('#ffffff')[0]).toBeCloseTo(1, 3);
    expect(oklab('#000000')).toEqual([0, 0, 0]);
  });
});

describe('asymmetric', () => {
  test('a mirrored shape gives no points, about 4 and 4.5', () => {
    expect(checkImage(img(['00111100', '01111110']), PAL, { mirror: 4 }).asymmetric?.points).toEqual([]);
    expect(checkImage(img(['001111100', '011111110']), PAL, { mirror: 4.5 }).asymmetric?.points).toEqual([]);
  });

  test('one extra pixel gives exactly that pixel', () => {
    const c = checkImage(img(['00111100', '01111110', '10000000']), PAL, { mirror: 4 });
    expect(c.asymmetric).toEqual({ axis: 4, points: [{ x: 0, y: 2 }] });
  });

  test('a shaded but symmetric silhouette gives none; without mirror the field is absent', () => {
    expect(checkImage(img(['00122100', '01233210']), PAL, { mirror: 4 }).asymmetric?.points).toEqual([]);
    expect(checkImage(img(['11']), PAL).asymmetric).toBeUndefined();
  });

  test('a bad mirror throws', () => {
    expect(() => checkImage(img(['1']), PAL, { mirror: 3.3 })).toThrow();
    expect(() => checkImage(img(['1']), PAL, { mirror: NaN })).toThrow();
  });
});

describe('problems', () => {
  test('sorted by score; an empty image has none', () => {
    const rows = Array.from({ length: 12 }, (_, y) => (y < 10 ? '1'.repeat(10) + '00' : '0'.repeat(12)));
    rows[11] = '0'.repeat(11) + '3';
    const c = checkImage(img(rows), PAL);
    expect(kinds(c)).toEqual(['flat', 'floating']);
    expect(c.problems[0].score).toBeGreaterThan(c.problems[1].score);
    const e = checkImage(createImage(4, 4), PAL, { mirror: 2 });
    expect(e).toMatchObject({ opaque: 0, problems: [], flat: null });
  });
});
