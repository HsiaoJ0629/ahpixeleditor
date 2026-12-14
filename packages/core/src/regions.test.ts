import { describe, expect, test } from 'vitest';
import { regionPixels, type RegionsSpec } from './regions.js';

const T = { width: 32, height: 32, colors: 16 };
const grid = (pts: { x: number; y: number; index: number }[], w = T.width, h = T.height) => {
  const g = new Uint8Array(w * h);
  for (const p of pts) g[p.y * w + p.x] = p.index;
  return g;
};
const disc = (cx: number, cy: number, r: number, extra = {}) => ({ ramp: [1, 2, 3, 4], shapes: [{ type: 'ellipse' as const, cx, cy, rx: r, ry: r }], ...extra });
const spec = (s: Partial<RegionsSpec> = {}): RegionsSpec => ({ regions: [disc(16, 16, 8)], ...s });

describe('regionPixels', () => {
  test('deterministic: same spec, same points in the same order, row by row', () => {
    const s = spec({ regions: [disc(12, 12, 7, { shine: true }), disc(18, 18, 6)], details: [{ x: 3, y: 3, index: 5 }] });
    const a = regionPixels(T, s);
    expect(regionPixels(T, structuredClone(s))).toEqual(a);
    const keys = a.map((p) => p.y * T.width + p.x);
    expect(keys).toEqual([...new Set(keys)].sort((m, n) => m - n));
  });

  test('mirror with light top and a vertical axis is exactly symmetric; the right half is ignored', () => {
    const s = spec({
      light: 'top', mirror: { axis: 'vertical', at: 16 },
      regions: [disc(11, 14, 6, { shine: true }), { ramp: [5, 6], shapes: [{ type: 'rect', x: 20, y: 2, w: 8, h: 8 }] }], // the rect is on the right: ignored
    });
    const g = grid(regionPixels(T, s));
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) expect(g[y * 32 + x]).toBe(g[y * 32 + (31 - x)]);
    expect(g.some((v) => v === 5 || v === 6)).toBe(false);
    expect(g.some((v) => v > 0)).toBe(true);
    // a horizontal axis works too
    const h = grid(regionPixels(T, spec({ light: 'left', mirror: { axis: 'horizontal', at: 16 }, regions: [disc(16, 10, 6)] })));
    for (let y = 0; y < 32; y++) for (let x = 0; x < 32; x++) expect(h[y * 32 + x]).toBe(h[(31 - y) * 32 + x]);
  });

  test('z-order: a later region covers an earlier one; the inner border takes the front darkest shade', () => {
    const back = { ramp: [1, 2], shapes: [{ type: 'rect' as const, x: 4, y: 4, w: 20, h: 20 }] };
    const front = { ramp: [7, 8], shapes: [{ type: 'rect' as const, x: 10, y: 10, w: 8, h: 8 }] };
    const g = grid(regionPixels(T, spec({ regions: [back, front] })));
    expect(g[14 * 32 + 14]).toBeGreaterThanOrEqual(7); // front shows
    expect(g[10 * 32 + 14]).toBe(7); // inner border: front's darkest
    expect(g[14 * 32 + 10]).toBe(7);
    expect(g[4 * 32 + 8]).toBe(1); // silhouette: back's darkest
    expect(regionPixels(T, spec({ regions: [front, back] })).find((p) => p.x === 14 && p.y === 14)!.index).toBeLessThanOrEqual(2);
  });

  test('outline modes', () => {
    const regs = [{ ramp: [1, 2, 3], shapes: [{ type: 'rect' as const, x: 4, y: 4, w: 20, h: 20 }] }, { ramp: [5, 6], shapes: [{ type: 'rect' as const, x: 10, y: 10, w: 8, h: 8 }] }];
    const at = (s: Partial<RegionsSpec>, x: number, y: number) => grid(regionPixels(T, spec({ regions: regs, ...s })))[y * 32 + x];
    expect(at({ outlineIndex: 9 }, 4, 8)).toBe(9); // selective with outlineIndex: silhouette
    expect(at({ outlineIndex: 9 }, 14, 10)).toBe(5); // inner border stays the front's darkest
    expect(at({ outline: 'dark', outlineIndex: 9 }, 4, 8)).toBe(9);
    expect(at({ outline: 'dark', outlineIndex: 9 }, 14, 10)).toBe(9);
    const none = grid(regionPixels(T, spec({ regions: regs, outline: 'none' })));
    expect(none[8 * 32 + 4]).not.toBe(1);
    expect(none[10 * 32 + 14]).not.toBe(5);
    const noLine = grid(regionPixels(T, spec({ regions: [{ ...regs[0], noOutline: true }] })));
    expect(noLine[8 * 32 + 4]).not.toBe(1);
  });

  test('shading: from the lit edge to the far edge of an ellipse the ramp index never rises', () => {
    const g = grid(regionPixels(T, spec({ outline: 'none', regions: [disc(16, 16, 10)] })));
    // light is top-left: walk the diagonal from the lit rim to the far rim (rim pixels excluded: the far rim is one darker still)
    const line: number[] = [];
    for (let k = 0; k < 20; k++) { const v = g[(16 - 7 + k) * 32 + (16 - 7 + k)]; if (v) line.push(v); }
    expect(line.length).toBeGreaterThan(8);
    for (let i = 1; i < line.length; i++) expect(line[i]).toBeLessThanOrEqual(line[i - 1]);
    expect(line[0]).toBeGreaterThan(line.at(-1)!);
    // flat: the middle shade only
    expect(new Set(regionPixels(T, spec({ outline: 'none', regions: [disc(16, 16, 8, { flat: true })] })).map((p) => p.index))).toEqual(new Set([3]));
  });

  test('details are drawn last, are not mirrored, and index 0 erases', () => {
    const s = spec({ mirror: { axis: 'vertical', at: 16 }, regions: [disc(12, 16, 6)], details: [{ x: 8, y: 16, index: 9 }, { x: 14, y: 16, index: 0 }, { x: 0, y: 0, index: 7 }, { x: 99, y: 0, index: 7 }] });
    const g = grid(regionPixels(T, s));
    expect(g[16 * 32 + 8]).toBe(9);
    expect(g[16 * 32 + 23]).not.toBe(9); // the mirror side has none
    expect(g[16 * 32 + 14]).toBe(0);
    expect(regionPixels(T, s).some((p) => p.x === 14 && p.y === 16 && p.index === 0)).toBe(true); // erase is returned
    expect(g[0]).toBe(7); // detail on empty space
  });

  test('shapes: polygon, stroke, partly off canvas', () => {
    const g = grid(regionPixels(T, spec({ outline: 'none', regions: [
      { ramp: [1], shapes: [{ type: 'polygon', points: [[2, 2], [10, 2], [2, 10]] }] },
      { ramp: [2], shapes: [{ type: 'stroke', points: [[14, 4], [28, 4]], width: 3 }, { type: 'ellipse', cx: -2, cy: 30, rx: 6, ry: 6 }] },
    ] })));
    expect(g[3 * 32 + 3]).toBe(1);
    expect(g[9 * 32 + 9]).toBe(0);
    expect(g[4 * 32 + 20]).toBe(2);
    expect(g[30 * 32 + 0]).toBe(2);
  });

  test('throws on bad input', () => {
    const bad = (s: unknown, msg: RegExp, t = T) => expect(() => regionPixels(t, s as RegionsSpec)).toThrow(msg);
    bad(spec({ regions: [disc(16, 16, 8, { ramp: [0, 2] })] }), /ramp index/);
    bad(spec({ regions: [disc(16, 16, 8, { ramp: [2, 16] })] }), /ramp index/);
    bad(spec({ regions: [disc(16, 16, 8, { ramp: [] })] }), /ramp/);
    bad(spec({ regions: [disc(16, 16, 8, { ramp: [1, 2, 3, 4, 5, 6, 7, 8, 9] })] }), /ramp/);
    bad(spec({ regions: [] }), /1\.\.32 regions/);
    bad(spec({ regions: Array(33).fill(disc(16, 16, 8)) }), /1\.\.32 regions/);
    bad(spec({ regions: Array(5).fill({ ramp: [1], shapes: Array(26).fill({ type: 'rect', x: 0, y: 0, w: 1, h: 1 }) }) }), /128 shapes/);
    bad(spec({ regions: [{ ramp: [1], shapes: [] }] }), /at least one shape/);
    bad(spec({ regions: [{ ramp: [1], shapes: [{ type: 'polygon', points: [[0, 0], [1, 1]] }] }] }), /3\.\.64 points/);
    bad(spec({ regions: [{ ramp: [1], shapes: [{ type: 'polygon', points: Array(65).fill([0, 0]) }] }] }), /3\.\.64 points/);
    bad(spec({ regions: [{ ramp: [1], shapes: [{ type: 'ellipse', cx: NaN, cy: 0, rx: 1, ry: 1 }] }] }), /ellipse cx/);
    bad(spec({ regions: [{ ramp: [1], shapes: [{ type: 'ellipse', cx: 5000, cy: 0, rx: 1, ry: 1 }] }] }), /ellipse cx/);
    bad(spec({ regions: [{ ramp: [1], shapes: [{ type: 'stroke', points: [[0, 0], [5, 5]], width: 40 }] }] }), /stroke width/);
    bad(spec({ outline: 'dark' }), /needs outlineIndex/);
    bad(spec({ mirror: { axis: 'vertical', at: 16.3 } }), /whole or half pixel/);
    bad(spec({ details: Array(4097).fill({ x: 0, y: 0, index: 1 }) }), /4096/);
    bad(spec({ details: [{ x: 0, y: 0, index: 16 }] }), /detail index/);
    bad(spec({ regions: [disc(200, 200, 8)] }), /nothing to draw/);
    bad(spec({ mirror: { axis: 'vertical', at: 2 }, regions: [disc(20, 16, 4)] }), /nothing to draw/); // only the ignored half
  });
});

test('a half-pixel mirror axis keeps its own centre column', () => {
  const g = grid(regionPixels(T, { light: 'top', mirror: { axis: 'vertical', at: 15.5 }, regions: [disc(12, 14, 6)] }));
  for (let y = 0; y < 32; y++) for (let x = 0; x < 31; x++) expect(g[y * 32 + x]).toBe(g[y * 32 + (30 - x)]);
});

test('polygon fill is pinned: triangle, concave C, bowtie, self-crossing star, partly off canvas', () => {
  const polys: [number, number][][] = [
    [[2, 2], [10, 2], [2, 10]],
    [[12, 1], [22, 1], [22, 4], [15, 4], [15, 9], [22, 9], [22, 12], [12, 12]],
    [[2, 14], [10, 22], [10, 14], [2, 22]],
    [[14, 14.5], [23, 17.3], [16.2, 23], [18, 15], [12.5, 20]],
    [[-6, 8], [6, 12], [-6, 14]],
  ];
  const pts = regionPixels({ width: 24, height: 24, colors: 8 }, { outline: 'none', regions: polys.map((p, i) => ({ ramp: [1 + (i % 7)], flat: true, shapes: [{ type: 'polygon', points: p }] })) });
  const g = Array.from({ length: 24 }, () => Array(24).fill('.'));
  for (const p of pts) g[p.y][p.x] = String(p.index);
  expect(g.map((r) => r.join(''))).toEqual([
    "........................",
    "............2222222222..",
    "..1111111...2222222222..",
    "..111111....2222222222..",
    "..11111.....222.........",
    "..1111......222.........",
    "..111.......222.........",
    "..11........222.........",
    "..1.........222.........",
    "............2222222222..",
    "5...........2222222222..",
    "5555........2222222222..",
    "555.....................",
    "........................",
    ".........3..............",
    "..3.....33....4444......",
    "..33...333...444..44....",
    "..333.3333...44..444444.",
    "..333.3333...4...44444..",
    "..33...333.......444....",
    "..3.....33.......44.....",
    ".........3.......4......",
    "................4.......",
    "........................"
  ]);
});

test('shine gives the lightest shade near the lit edge; light from the right and top-right shades the right side lighter', () => {
  const ramp = [1, 2, 3, 4], r = (light: 'top-left' | 'right' | 'top-right', shine: boolean) =>
    grid(regionPixels(T, { light, outline: 'none', regions: [disc(16, 16, 10, { shine })] }));
  const plain = r('top-left', false), shiny = r('top-left', true);
  const diff = Array.from(shiny).map((v, i) => (v !== plain[i] ? i : -1)).filter((i) => i >= 0);
  expect(diff.length).toBeGreaterThan(0);
  for (const i of diff) { expect(shiny[i]).toBe(ramp[3]); expect(i % 32 + Math.floor(i / 32)).toBeLessThan(32); } // lit (top-left) half
  for (const light of ['right', 'top-right'] as const) {
    const g = r(light, false);
    expect(g[16 * 32 + 25]).toBeGreaterThan(g[16 * 32 + 7]); // right side lighter than left
  }
});
