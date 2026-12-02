import { describe, expect, test } from 'vitest';
import { createSprite, executeCmd, getCel, pasteCmds, undoCmd, type Cmd, type Sprite } from './index.js';

const px = (s: Sprite, layerId: string, x: number, y: number) => { const img = getCel(s, layerId, 0).image; return img.pixels[y * img.width + x]; };
const run = (s: Sprite, cmds: Cmd[]) => cmds.map((c) => executeCmd(s, c));
let seq = 0;
const ids = () => `P${++seq}`;

/** A 2x2 source: layer "back" with colour 2 at (0,0), layer "front" with colour 3 at (1,1). */
function part(): Sprite {
  const s = createSprite(2, 2);
  executeCmd(s, { type: 'setLayerProps', layerId: 'L1', name: 'back' });
  executeCmd(s, { type: 'addLayer', id: 'L2', name: 'front' });
  getCel(s, 'L1', 0).image.pixels[0] = 2;
  getCel(s, 'L2', 0).image.pixels[3] = 3;
  return s;
}

describe('addLayer index', () => {
  test('inserts at the index; undo removes it; bad indexes throw', () => {
    const s = createSprite(2, 2);
    executeCmd(s, { type: 'addLayer', id: 'T', name: 'top' });
    const u = executeCmd(s, { type: 'addLayer', id: 'B', name: 'bottom', index: 0 });
    expect(s.layers.map((l) => l.id)).toEqual(['B', 'L1', 'T']);
    undoCmd(s, u);
    expect(s.layers.map((l) => l.id)).toEqual(['L1', 'T']);
    for (const index of [-1, 1.5, 3]) expect(() => executeCmd(s, { type: 'addLayer', id: 'X', name: 'x', index })).toThrow(/layer index/);
    expect(s.layers).toHaveLength(2);
  });
});

describe('moveLayer', () => {
  test('moves a layer in the stack; undo puts it back; bad index or id throws', () => {
    const s = createSprite(2, 2);
    executeCmd(s, { type: 'addLayer', id: 'B', name: 'b' });
    executeCmd(s, { type: 'addLayer', id: 'C', name: 'c' });
    const u = executeCmd(s, { type: 'moveLayer', layerId: 'C', index: 0 });
    expect(s.layers.map((l) => l.id)).toEqual(['C', 'L1', 'B']);
    undoCmd(s, u);
    expect(s.layers.map((l) => l.id)).toEqual(['L1', 'B', 'C']);
    for (const index of [-1, 3, 0.5]) expect(() => executeCmd(s, { type: 'moveLayer', layerId: 'B', index })).toThrow(/layer index/);
    expect(() => executeCmd(s, { type: 'moveLayer', layerId: 'nope', index: 0 })).toThrow(/no layer/);
    expect(s.layers.map((l) => l.id)).toEqual(['L1', 'B', 'C']);
  });
});

describe('pasteCmds', () => {
  test('offset lands pixels; overhang and negative offsets clip; index 0 never written', () => {
    const t = createSprite(4, 4);
    getCel(t, 'L1', 0).image.pixels.fill(1);
    run(t, pasteCmds(t, part(), { x: 2, y: 2, frame: 0, newLayerId: ids }));
    const [back, front] = t.layers.slice(1);
    expect([back.name, front.name]).toEqual(['back', 'front']);
    expect(px(t, back.id, 2, 2)).toBe(2);
    expect(px(t, front.id, 3, 3)).toBe(3);
    expect(px(t, back.id, 3, 3)).toBe(0); // 0 stays transparent
    const cmds = pasteCmds(t, part(), { x: -1, y: -1, frame: 0, newLayerId: ids }); // only "front" (1,1) -> (0,0) lands
    expect(cmds.map((c) => c.type)).toEqual(['addLayer', 'setPixels']);
    expect(cmds[1]).toMatchObject({ points: [{ x: 0, y: 0, index: 3 }] });
  });

  test('layer pastes only that layer; below puts the layers under it in source order', () => {
    const t = createSprite(4, 4);
    executeCmd(t, { type: 'addLayer', id: 'L2', name: 'hat' });
    const only = pasteCmds(t, part(), { x: 0, y: 0, frame: 0, layer: 'front', newLayerId: ids });
    expect(only.filter((c) => c.type === 'addLayer')).toMatchObject([{ name: 'front' }]);
    run(t, pasteCmds(t, part(), { x: 0, y: 0, frame: 0, below: 'L2', newLayerId: ids }));
    expect(t.layers.map((l) => l.name)).toEqual(['Layer 1', 'back', 'front', 'hat']);
  });

  test('frame picks the target frame; clip drops pixels outside the AI area', () => {
    const t = createSprite(4, 4);
    executeCmd(t, { type: 'addFrame', duration: 100, copy: false });
    const cmds = pasteCmds(t, part(), { x: 0, y: 0, frame: 1, newLayerId: ids });
    expect(cmds.filter((c) => c.type === 'setPixels').map((c) => (c as { frame: number }).frame)).toEqual([1, 1]);
    expect(() => pasteCmds(t, part(), { x: 0, y: 0, frame: 2, newLayerId: ids })).toThrow(/frame must be/);
    const clipped = pasteCmds(t, part(), { x: 0, y: 0, frame: 0, clip: { x: 1, y: 1, w: 3, h: 3 }, newLayerId: ids });
    expect(clipped.filter((c) => c.type === 'addLayer')).toMatchObject([{ name: 'front' }]); // "back" (0,0) is outside
    expect(() => pasteCmds(t, part(), { x: 0, y: 0, frame: 0, clip: { x: 3, y: 3, w: 1, h: 1 }, newLayerId: ids })).toThrow(/nothing to paste.*selection/);
  });

  test('throws, no commands: index past the palette, nothing to paste, unknown layer or below', () => {
    const t = createSprite(4, 4, ['#000000', '#ffffff', '#ff0000']); // 3 colours: 0..2
    expect(() => pasteCmds(t, part(), { x: 0, y: 0, frame: 0, newLayerId: ids })).toThrow(/uses colour 3 but this sprite has 3 colours/);
    const t2 = createSprite(4, 4);
    expect(() => pasteCmds(t2, part(), { x: 10, y: 10, frame: 0, newLayerId: ids })).toThrow(/nothing to paste/);
    expect(() => pasteCmds(t2, createSprite(2, 2), { x: 0, y: 0, frame: 0, newLayerId: ids })).toThrow(/nothing to paste/);
    expect(() => pasteCmds(t2, part(), { x: 0, y: 0, frame: 0, layer: 'nope', newLayerId: ids })).toThrow(/no layer named "nope"/);
    expect(() => pasteCmds(t2, part(), { x: 0, y: 0, frame: 0, below: 'nope', newLayerId: ids })).toThrow(/no layer/);
    expect(t2.layers).toHaveLength(1);
  });
});
