import { readFileSync } from 'node:fs';
import { createSprite } from '@ahpixeleditor/core';
import { describe, expect, test } from 'vitest';
import { extractPart, importGenerated, remapPalette } from './kit-lib.mjs';

const PAL = ['#000000', '#111111', '#888888', '#ffffff'];
const sprite = (w, h, rows, pal = PAL) => { const s = createSprite(w, h, pal); s.cels[0].image.pixels.set(rows.join('').split('').map(Number)); return s; };

describe('kit scripts (design.md §12)', () => {
  test('library palette: 32 colours, slot 0 black', () => {
    const p = JSON.parse(readFileSync(new URL('./library-palette.json', import.meta.url), 'utf8')).colors;
    expect(p).toHaveLength(32);
    expect(p[0]).toBe('#000000');
    expect(new Set(p).size).toBe(32);
  });

  test('extractPart: new pixels over transparent go to back, over the base to front; cropped; unchanged left out', () => {
    const base = sprite(4, 3, ['0000', '0220', '0220']);
    const edited = sprite(4, 3, ['0330', '0320', '0220']); // (1,0),(2,0) over transparent; (1,1) over the base
    const r = extractPart(base, edited);
    expect([r.x, r.y, r.sprite.width, r.sprite.height]).toEqual([1, 0, 2, 2]);
    expect(r.sprite.layers.map((l) => l.name)).toEqual(['back', 'front']);
    expect([...r.sprite.cels[0].image.pixels]).toEqual([3, 3, 0, 0]);
    expect([...r.sprite.cels[1].image.pixels]).toEqual([0, 0, 3, 0]);
    expect(() => extractPart(base, base)).toThrow(/no new pixels/);
    expect(() => extractPart(base, sprite(4, 3, ['0000', '0000', '0000'], ['#000000', '#123456', '#888888', '#ffffff']))).toThrow(/same palette/);
  });

  test('remapPalette: explicit map, ramp by brightness, else nearest; slot 0 stays transparent', () => {
    const s = sprite(3, 1, ['123']);
    expect([...remapPalette(s, ['#000000', '#101010', '#ff0000', '#fefefe'], { map: { 2: 2 } }).sprite.cels[0].image.pixels]).toEqual([1, 2, 3]);
    expect([...remapPalette(s, ['#000000', '#aaaaaa', '#bbbbbb', '#cccccc'], { ramp: [3, 2, 1] }).sprite.cels[0].image.pixels]).toEqual([3, 2, 1]);
    expect(() => remapPalette(s, PAL, { map: { 1: 9 } })).toThrow(/not a slot/);
  });

  test('importGenerated: reads cells at the grid, keys out green, finds a one-cell drift', () => {
    const base = sprite(2, 1, ['23']);
    const img = { width: 32, height: 16, data: new Uint8Array(32 * 16 * 4) };
    const paint = (cx, cy, c) => { for (let y = cy * 8; y < cy * 8 + 8; y++) for (let x = cx * 8; x < cx * 8 + 8; x++) img.data.set([...c, 255], (y * 32 + x) * 4); };
    for (let cy = 0; cy < 2; cy++) for (let cx = 0; cx < 4; cx++) paint(cx, cy, [0, 255, 0]);
    paint(2, 1, [0x88, 0x88, 0x88]); paint(3, 1, [255, 255, 255]); // drawn one cell right and down of at
    const r = importGenerated(img, base, { at: [8, 0] });
    expect([r.dx, r.dy]).toEqual([1, 1]);
    expect(r.sprite.palette.colors.slice(1)).toEqual(['#888888', '#ffffff']);
    expect([...r.sprite.cels[0].image.pixels]).toEqual([1, 2]);
  });
});
