import { describe, expect, test } from 'vitest';
import {
  createSprite, deserializeSprite, executeCmd, getCel, History, render, renderSheet, resizeCmd, resolvePixels, revertOf, serializeSprite, undoCmd,
  type Cmd, type Sprite, type Transaction,
} from './index.js';

const L = 'L1';
const px = (s: Sprite, x: number, y: number, layer = L, frame = 0) => {
  const img = getCel(s, layer, frame).image;
  return img.pixels[y * img.width + x];
};
/** Rows of digits for the cel, for readable expectations. */
const grid = (s: Sprite, layer = L, frame = 0) => {
  const img = getCel(s, layer, frame).image;
  return Array.from({ length: img.height }, (_, y) =>
    Array.from(img.pixels.subarray(y * img.width, (y + 1) * img.width)).map((v) => v.toString(36)).join(''));
};
const snapshot = (s: Sprite) => JSON.stringify(s, (_, v) => (v instanceof Uint8Array ? Array.from(v) : v));
let nextId = 1;
const tx = (cmds: Cmd[], author: 'ai' | 'user' = 'ai'): Transaction => ({ id: nextId++, label: 't', author, cmds });

describe('createSprite', () => {
  test('one layer, one frame, one empty cel', () => {
    const s = createSprite(4, 3);
    expect(s.layers).toHaveLength(1);
    expect(s.frames).toEqual([{ duration: 100 }]);
    expect(s.cels).toHaveLength(1);
    expect(grid(s)).toEqual(['0000', '0000', '0000']);
    expect(s.palette.colors).toHaveLength(16);
  });
  test('rejects bad sizes and colours', () => {
    expect(() => createSprite(0, 4)).toThrow();
    expect(() => createSprite(4, 4, ['red'])).toThrow();
  });
});

describe('commands: execute then undo restores the exact state', () => {
  const cases: [string, Cmd, string[]][] = [
    ['setPixels', { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }, { x: 3, y: 3, index: 2 }] },
      ['1000', '0000', '0000', '0002']],
    ['pixelMap', { type: 'pixelMap', layerId: L, frame: 0, x: 1, y: 1, rows: ['ab', '.a'], legend: { a: 1, b: 2 } },
      ['0000', '0120', '0010', '0000']],
    ['line', { type: 'line', layerId: L, frame: 0, from: { x: 0, y: 0 }, to: { x: 3, y: 3 }, index: 5 },
      ['5000', '0500', '0050', '0005']],
    ['rect outline', { type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 4, h: 3, index: 1, filled: false },
      ['1111', '1001', '1111', '0000']],
    ['rect filled', { type: 'rect', layerId: L, frame: 0, x: 1, y: 1, w: 2, h: 2, index: 3, filled: true },
      ['0000', '0330', '0330', '0000']],
    ['fill', { type: 'fill', layerId: L, frame: 0, x: 0, y: 0, index: 4 },
      ['4444', '4444', '4444', '4444']],
  ];
  test.each(cases)('%s', (_, cmd, expected) => {
    const s = createSprite(4, 4);
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [] });
    const before = snapshot(s);
    const undo = executeCmd(s, cmd);
    expect(grid(s)).toEqual(expected);
    undoCmd(s, undo);
    expect(snapshot(s)).toBe(before);
  });

  test('line includes both ends and goes either direction', () => {
    const s = createSprite(5, 1);
    expect(resolvePixels(s, { type: 'line', layerId: L, frame: 0, from: { x: 4, y: 0 }, to: { x: 1, y: 0 }, index: 1 })
      .map((p) => p.x)).toEqual([4, 3, 2, 1]);
  });

  test('fill is 4-connected and stays inside a boundary', () => {
    const s = createSprite(5, 5);
    executeCmd(s, { type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 5, h: 5, index: 1, filled: false });
    executeCmd(s, { type: 'fill', layerId: L, frame: 0, x: 2, y: 2, index: 2 });
    expect(grid(s)).toEqual(['11111', '12221', '12221', '12221', '11111']);
    // Diagonal gap does not leak in 4-connectivity.
    const d = createSprite(3, 3);
    executeCmd(d, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 1, y: 0, index: 1 }, { x: 0, y: 1, index: 1 }] });
    executeCmd(d, { type: 'fill', layerId: L, frame: 0, x: 0, y: 0, index: 2 });
    expect(grid(d)).toEqual(['210', '100', '000']);
  });

  test('undo data holds only changed pixels', () => {
    const s = createSprite(4, 4);
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }] });
    const u = executeCmd(s, { type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 2, h: 1, index: 1, filled: true });
    expect(u).toEqual({ kind: 'pixels', layerId: L, frame: 0, changes: [{ x: 1, y: 0, before: 0, after: 1 }] });
  });

  test('pixelMap rejects chars missing from the legend; bad index throws before drawing', () => {
    const s = createSprite(4, 4);
    expect(() => executeCmd(s, { type: 'pixelMap', layerId: L, frame: 0, x: 0, y: 0, rows: ['aZ'], legend: { a: 1 } })).toThrow(/legend/);
    expect(() => executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }, { x: 1, y: 0, index: 99 }] })).toThrow();
    expect(grid(s)[0]).toBe('0000');
  });

  test('setPaletteColor, setPalette (shrink clears pixels), addLayer, addFrame, setLayerProps undo cleanly', () => {
    const s = createSprite(2, 2);
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 9 }, { x: 1, y: 0, index: 1 }] });
    const cmds: Cmd[] = [
      { type: 'setPaletteColor', index: 3, color: '#ABCDEF' },
      { type: 'setPalette', colors: ['#000000', '#ffffff'] },
      { type: 'addLayer', id: 'L2', name: 'slime' },
      { type: 'addFrame', duration: 50, copy: true },
      { type: 'setLayerProps', layerId: L, name: 'bg', visible: false, locked: true },
    ];
    const before = snapshot(s);
    const undos = cmds.map((c) => executeCmd(s, c));
    expect(s.palette.colors).toEqual(['#000000', '#ffffff']);
    expect(px(s, 0, 0)).toBe(0); // index 9 no longer exists
    expect(s.layers.map((l) => l.id)).toEqual(['L1', 'L2']);
    expect(s.cels).toHaveLength(4);
    expect(px(s, 1, 0, L, 1)).toBe(1); // copied frame
    expect(s.layers[0]).toMatchObject({ name: 'bg', visible: false, locked: true });
    for (let i = undos.length - 1; i >= 0; i--) undoCmd(s, undos[i]);
    expect(snapshot(s)).toBe(before);
  });

  test('setPaletteColor lowercases and validates', () => {
    const s = createSprite(1, 1);
    executeCmd(s, { type: 'setPaletteColor', index: 1, color: '#ABCDEF' });
    expect(s.palette.colors[1]).toBe('#abcdef');
    expect(() => executeCmd(s, { type: 'setPaletteColor', index: 1, color: '#abc' })).toThrow();
    expect(() => executeCmd(s, { type: 'setPaletteColor', index: 16, color: '#000000' })).toThrow();
  });

  test('addFrame copy=false gives empty cels; duplicate layer id is rejected', () => {
    const s = createSprite(1, 1);
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }] });
    executeCmd(s, { type: 'addFrame', duration: 100, copy: false });
    expect(px(s, 0, 0, L, 1)).toBe(0);
    expect(() => executeCmd(s, { type: 'addLayer', id: 'L1', name: 'x' })).toThrow();
  });
});

describe('bounds and locks', () => {
  test('out-of-bounds drawing is clipped, never throws or wraps', () => {
    const s = createSprite(3, 3);
    expect(() => {
      executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: -1, y: 0, index: 1 }, { x: 3, y: 0, index: 1 }] });
      executeCmd(s, { type: 'line', layerId: L, frame: 0, from: { x: -5, y: 1 }, to: { x: 10, y: 1 }, index: 2 });
      executeCmd(s, { type: 'rect', layerId: L, frame: 0, x: 2, y: 2, w: 1e9, h: 1e9, index: 3, filled: true });
      executeCmd(s, { type: 'fill', layerId: L, frame: 0, x: 50, y: 50, index: 4 });
      executeCmd(s, { type: 'pixelMap', layerId: L, frame: 0, x: 2, y: -1, rows: ['aa', 'aa'], legend: { a: 5 } });
    }).not.toThrow();
    expect(grid(s)).toEqual(['005', '222', '003']);
  });

  test('bad index throws even when every pixel is off-canvas', () => {
    const s = createSprite(2, 2);
    expect(() => executeCmd(s, { type: 'line', layerId: L, frame: 0, from: { x: 10, y: 10 }, to: { x: 20, y: 10 }, index: 999 })).toThrow();
    expect(() => executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: -5, y: 0, index: 999 }] })).toThrow();
  });

  test('resolvePixels leaves the sprite unchanged and matches what execute writes', () => {
    const s = createSprite(5, 5);
    executeCmd(s, { type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 5, h: 5, index: 1, filled: false });
    const fill: Cmd = { type: 'fill', layerId: L, frame: 0, x: 2, y: 2, index: 2 };
    const before = snapshot(s);
    const pts = resolvePixels(s, fill);
    expect(snapshot(s)).toBe(before);
    const u = executeCmd(s, fill);
    expect(u.kind === 'pixels' && u.changes.map(({ x, y, after }) => ({ x, y, index: after }))).toEqual(pts);
  });

  test('setLayerProps and addLayer reject wrong types', () => {
    const s = createSprite(1, 1);
    expect(() => executeCmd(s, { type: 'setLayerProps', layerId: L, visible: 'false' as unknown as boolean })).toThrow();
    expect(() => executeCmd(s, { type: 'addLayer', id: 'L2' } as unknown as Cmd)).toThrow();
  });

  test('palette shrink ignores locks; revert on a locked layer fails as a whole', () => {
    const s = createSprite(2, 1);
    const h = new History(s);
    const ai = h.apply(tx([{ type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 5 }] }]));
    h.apply(tx([{ type: 'setLayerProps', layerId: L, locked: true }], 'user'));
    expect(() => h.apply(revertOf(ai, s)!)).toThrow(/locked/);
    expect(px(s, 0, 0)).toBe(5);
    h.apply(tx([{ type: 'setPalette', colors: ['#000000', '#ffffff'] }]));
    expect(px(s, 0, 0)).toBe(0);
    h.undo();
    expect(px(s, 0, 0)).toBe(5);
  });

  test('locked layer rejects drawing but can still be unlocked', () => {
    const s = createSprite(2, 2);
    executeCmd(s, { type: 'setLayerProps', layerId: L, locked: true });
    expect(() => executeCmd(s, { type: 'fill', layerId: L, frame: 0, x: 0, y: 0, index: 1 })).toThrow(/locked/);
    expect(() => executeCmd(s, { type: 'setLayerProps', layerId: L, locked: false })).not.toThrow();
  });
});

describe('History', () => {
  const dot = (x: number, index: number): Cmd => ({ type: 'setPixels', layerId: L, frame: 0, points: [{ x, y: 0, index }] });

  test('undo/redo many in a row; a new transaction clears redo', () => {
    const s = createSprite(4, 1);
    const h = new History(s);
    for (let i = 0; i < 4; i++) h.apply(tx([dot(i, i + 1)]));
    expect(grid(s)).toEqual(['1234']);
    h.undo(); h.undo(); h.undo();
    expect(grid(s)).toEqual(['1000']);
    h.redo(); h.redo();
    expect(grid(s)).toEqual(['1230']);
    expect(h.canRedo()).toBe(true);
    h.apply(tx([dot(3, 9)]));
    expect(h.canRedo()).toBe(false);
    expect(h.redo()).toBeUndefined();
    expect(grid(s)).toEqual(['1239']);
    expect(h.entries()).toHaveLength(4);
  });

  test('AI and user share one stack in strict order', () => {
    const s = createSprite(2, 1);
    const h = new History(s);
    h.apply(tx([dot(0, 1)], 'ai'));
    h.apply(tx([dot(1, 2)], 'user'));
    expect(h.undo()?.tx.author).toBe('user');
    expect(h.undo()?.tx.author).toBe('ai');
    expect(h.undo()).toBeUndefined();
  });

  test('all or nothing: a failing command undoes the ones already run', () => {
    const s = createSprite(2, 1);
    const h = new History(s);
    const before = snapshot(s);
    expect(() => h.apply(tx([dot(0, 1), { type: 'addLayer', id: 'L2', name: 'x' }, dot(1, 99)]))).toThrow();
    expect(snapshot(s)).toBe(before);
    expect(h.entries()).toHaveLength(0);
  });

  test('events fire and can be unsubscribed', () => {
    const h = new History(createSprite(1, 1));
    const seen: string[] = [];
    const off = h.on('applied', (e) => seen.push(`applied ${e.tx.label}`));
    h.on('undone', () => seen.push('undone'));
    h.on('redone', () => seen.push('redone'));
    h.apply(tx([dot(0, 1)]));
    h.undo(); h.redo();
    off();
    h.apply(tx([dot(0, 2)]));
    expect(seen).toEqual(['applied t', 'undone', 'redone']);
  });

  test('a serialised transaction gives the same result', () => {
    const t = tx([
      { type: 'addLayer', id: 'L2', name: 'slime' },
      { type: 'pixelMap', layerId: 'L2', frame: 0, x: 0, y: 0, rows: ['ab', 'ba'], legend: { a: 1, b: 2 } },
      { type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 3, h: 3, index: 4, filled: false },
    ]);
    const a = createSprite(3, 3), b = createSprite(3, 3);
    new History(a).apply(t);
    new History(b).apply(JSON.parse(JSON.stringify(t)));
    expect(snapshot(b)).toBe(snapshot(a));
  });
});

describe('render', () => {
  test('visible layers bottom to top, index 0 transparent, hidden layer left out', () => {
    const s = createSprite(2, 1, ['#000000', '#ff0000', '#00ff00']);
    executeCmd(s, { type: 'addLayer', id: 'L2', name: 'top' });
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }, { x: 1, y: 0, index: 1 }] });
    executeCmd(s, { type: 'setPixels', layerId: 'L2', frame: 0, points: [{ x: 1, y: 0, index: 2 }] });
    expect(Array.from(render(s, 0))).toEqual([255, 0, 0, 255, 0, 255, 0, 255]);
    executeCmd(s, { type: 'setLayerProps', layerId: 'L2', visible: false });
    expect(Array.from(render(s, 0))).toEqual([255, 0, 0, 255, 255, 0, 0, 255]);
    executeCmd(s, { type: 'setLayerProps', layerId: L, visible: false });
    expect(Array.from(render(s, 0))).toEqual([0, 0, 0, 0, 0, 0, 0, 0]);
  });

  test('changing palette slot 3 recolours every slot-3 pixel', () => {
    const s = createSprite(3, 1);
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 3 }, { x: 1, y: 0, index: 1 }, { x: 2, y: 0, index: 3 }] });
    executeCmd(s, { type: 'setPaletteColor', index: 3, color: '#123456' });
    const out = render(s, 0);
    expect(Array.from(out.subarray(0, 4))).toEqual([0x12, 0x34, 0x56, 255]);
    expect(Array.from(out.subarray(8, 12))).toEqual([0x12, 0x34, 0x56, 255]);
    expect(Array.from(out.subarray(4, 8))).not.toEqual([0x12, 0x34, 0x56, 255]);
  });
});

describe('revertOf', () => {
  test('AI rect, user paints over part, revert: AI pixels gone, user pixels kept', () => {
    const s = createSprite(4, 4);
    const h = new History(s);
    const ai = h.apply(tx([{ type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 4, h: 4, index: 3, filled: true }], 'ai'));
    h.apply(tx([{ type: 'setPixels', layerId: L, frame: 0, points: [{ x: 1, y: 1, index: 5 }, { x: 2, y: 2, index: 5 }] }], 'user'));
    const rev = revertOf(ai, s)!;
    expect(rev.author).toBe('user');
    h.apply(rev);
    expect(grid(s)).toEqual(['0000', '0500', '0050', '0000']);
    expect(revertOf(ai, s)).toBeNull(); // nothing left to revert
  });

  test('reverts palette slot only if it still holds the AI colour', () => {
    const s = createSprite(1, 1);
    const h = new History(s);
    const old = s.palette.colors[2];
    const ai = h.apply(tx([{ type: 'setPaletteColor', index: 2, color: '#111111' }, { type: 'addLayer', id: 'L2', name: 'x' }]));
    h.apply(revertOf(ai, s)!);
    expect(s.palette.colors[2]).toBe(old);
    expect(s.layers).toHaveLength(2); // structural change is not reverted

    const ai2 = h.apply(tx([{ type: 'setPaletteColor', index: 2, color: '#222222' }]));
    h.apply(tx([{ type: 'setPaletteColor', index: 2, color: '#333333' }], 'user'));
    expect(revertOf(ai2, s)).toBeNull();
  });
});

describe('clip (the user selection for AI calls)', () => {
  test('drawing skips pixels outside the clip; fill stops at its edge', () => {
    const s = createSprite(4, 3);
    const clip = { x: 1, y: 0, w: 2, h: 2 };
    executeCmd(s, { type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 4, h: 3, index: 1, filled: true, clip });
    expect(grid(s)).toEqual(['0110', '0110', '0000']);
    executeCmd(s, { type: 'fill', layerId: L, frame: 0, x: 0, y: 2, index: 2, clip: { x: 0, y: 1, w: 2, h: 2 } });
    expect(grid(s)).toEqual(['0110', '2110', '2200']); // 0-region continues right and up, but the clip walls it in
    expect(resolvePixels(s, { type: 'fill', layerId: L, frame: 0, x: 3, y: 2, index: 3, clip })).toEqual([]); // start outside
    expect(() => executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [], clip: { x: 0, y: 0, w: 0, h: 1 } })).toThrow(/clip w/);
  });
});

describe('save file', () => {
  const sample = () => {
    const s = createSprite(3, 2, ['#000000', '#ff0000', '#00ff00']);
    for (const c of [
      { type: 'addLayer', id: 'L2', name: 'top' },
      { type: 'addFrame', duration: 250, copy: false },
      { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }] },
      { type: 'setPixels', layerId: 'L2', frame: 1, points: [{ x: 2, y: 1, index: 2 }] },
      { type: 'setLayerProps', layerId: L, visible: false, locked: true },
    ] as Cmd[]) executeCmd(s, c);
    return s;
  };

  test('round trip keeps layers, frames, flags, palette and pixels', () => {
    const s = sample();
    expect(snapshot(deserializeSprite(serializeSprite(s)))).toBe(snapshot(s));
  });

  test('bad files are rejected with a clear error', () => {
    const good = JSON.parse(serializeSprite(sample()));
    const variant = (f: (d: any) => void) => { const d = structuredClone(good); f(d); return JSON.stringify(d); };
    const cases: [string, RegExp][] = [
      [serializeSprite(sample()).slice(0, 40), /invalid JSON/],
      [variant((d) => { d.format = 'other'; }), /format/],
      [variant((d) => { d.version = 2; }), /newer/],
      [variant((d) => { d.sprite.cels[0].pixels = btoa(String.fromCharCode(9, 0, 0, 0, 0, 0)); }), /palette index 9/],
      [variant((d) => { d.sprite.cels[0].pixels = btoa('  '); }), /expected 6 pixels/],
      [variant((d) => { d.sprite.cels.pop(); }), /one cel per layer/],
      [variant((d) => { d.sprite.layers[1].id = 'L1'; }), /unique/],
      [variant((d) => { d.sprite.layers = Array.from({ length: 257 }, (_, i) => ({ id: `x${i}`, name: '', visible: true, locked: false })); }), /1\.\.256 layers/],
      [variant((d) => { d.sprite.frames = Array.from({ length: 1025 }, () => ({ duration: 1 })); }), /1\.\.1024 frames/],
    ];
    for (const [text, err] of cases) expect(() => deserializeSprite(text), String(err)).toThrow(err);
  });
});

describe('animation', () => {
  test('setFrameDuration changes one frame and undoes; bad values are rejected', () => {
    const s = createSprite(2, 2);
    executeCmd(s, { type: 'addFrame', duration: 100, copy: false });
    const u = executeCmd(s, { type: 'setFrameDuration', frame: 1, duration: 250 });
    expect(s.frames).toEqual([{ duration: 100 }, { duration: 250 }]);
    undoCmd(s, u);
    expect(s.frames[1].duration).toBe(100);
    expect(() => executeCmd(s, { type: 'setFrameDuration', frame: 2, duration: 10 })).toThrow(/frame/);
    expect(() => executeCmd(s, { type: 'setFrameDuration', frame: 0, duration: 0 })).toThrow(/duration/);
    expect(() => executeCmd(s, { type: 'setFrameDuration', frame: 0, duration: 65536 })).toThrow(/duration/);
  });

  test('renderSheet puts each frame in its slot, hidden layers left out', () => {
    const s = createSprite(2, 1, ['#000000', '#ff0000', '#00ff00', '#0000ff']);
    for (const c of [
      { type: 'addFrame', duration: 100, copy: false }, { type: 'addFrame', duration: 100, copy: false },
      { type: 'addLayer', id: 'H', name: 'hidden' },
      { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }] },
      { type: 'setPixels', layerId: L, frame: 1, points: [{ x: 1, y: 0, index: 2 }] },
      { type: 'setPixels', layerId: L, frame: 2, points: [{ x: 0, y: 0, index: 3 }] },
      { type: 'setPixels', layerId: 'H', frame: 2, points: [{ x: 1, y: 0, index: 1 }] },
      { type: 'setLayerProps', layerId: 'H', visible: false },
    ] as Cmd[]) executeCmd(s, c);
    const { width, height, data } = renderSheet(s);
    expect([width, height]).toEqual([6, 1]);
    const px = (x: number) => Array.from(data.subarray(x * 4, x * 4 + 4));
    expect([0, 1, 2, 3, 4, 5].map(px)).toEqual([
      [255, 0, 0, 255], [0, 0, 0, 0], [0, 0, 0, 0], [0, 255, 0, 255], [0, 0, 255, 255], [0, 0, 0, 0],
    ]);
  });
});

describe('resizeCanvas', () => {
  const art = () => {
    const s = createSprite(3, 2);
    executeCmd(s, { type: 'addFrame', duration: 100, copy: false });
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }, { x: 2, y: 1, index: 2 }] });
    executeCmd(s, { type: 'setPixels', layerId: L, frame: 1, points: [{ x: 1, y: 0, index: 3 }] });
    return s;
  };
  test('grow at center pads with transparent pixels on every frame; undo restores', () => {
    const s = art(), before = snapshot(s);
    const u = executeCmd(s, resizeCmd(s, 5, 4));
    expect([s.width, s.height]).toEqual([5, 4]);
    expect(grid(s)).toEqual(['00000', '01000', '00020', '00000']);
    expect(grid(s, L, 1)).toEqual(['00000', '00300', '00000', '00000']);
    undoCmd(s, u);
    expect(snapshot(s)).toBe(before);
  });
  test('shrink crops at the anchor; drawing then uses the new size', () => {
    const s = art();
    expect(resizeCmd(s, 2, 1, 'bottom-right')).toEqual({ type: 'resizeCanvas', width: 2, height: 1, x: -1, y: -1 });
    executeCmd(s, resizeCmd(s, 2, 1, 'bottom-right'));
    expect(grid(s)).toEqual(['02']);
    executeCmd(s, { type: 'rect', layerId: L, frame: 0, x: 0, y: 0, w: 9, h: 9, index: 4, filled: true });
    expect(grid(s)).toEqual(['44']);
    expect(() => executeCmd(s, { type: 'resizeCanvas', width: 0, height: 1, x: 0, y: 0 })).toThrow(/width/);
  });
});

describe('removeLayer', () => {
  test('deletes the layer and its cels on every frame; undo puts it back in place', () => {
    const s = createSprite(2, 1);
    for (const c of [
      { type: 'addFrame', duration: 100, copy: false }, { type: 'addLayer', id: 'B', name: 'b' }, { type: 'addLayer', id: 'C', name: 'c' },
      { type: 'setPixels', layerId: 'B', frame: 1, points: [{ x: 1, y: 0, index: 3 }] },
    ] as Cmd[]) executeCmd(s, c);
    const before = snapshot(s);
    const u = executeCmd(s, { type: 'removeLayer', layerId: 'B' });
    expect(s.layers.map((l) => l.id)).toEqual([L, 'C']);
    expect(s.cels.some((c) => c.layerId === 'B')).toBe(false);
    undoCmd(s, u);
    expect(s.layers.map((l) => l.id)).toEqual([L, 'B', 'C']);
    expect(px(s, 1, 0, 'B', 1)).toBe(3);
    expect(s.cels).toHaveLength(6); // 3 layers x 2 frames
    expect(snapshot({ ...s, cels: [] })).toBe(snapshot({ ...(JSON.parse(before) as Sprite), cels: [] }));
  });
  test('refuses the only layer and a locked layer', () => {
    const s = createSprite(2, 2);
    expect(() => executeCmd(s, { type: 'removeLayer', layerId: L })).toThrow(/only layer/);
    executeCmd(s, { type: 'addLayer', id: 'B', name: 'b' });
    executeCmd(s, { type: 'setLayerProps', layerId: 'B', locked: true });
    expect(() => executeCmd(s, { type: 'removeLayer', layerId: 'B' })).toThrow(/locked/);
  });
  test('resize, delete, undo, undo: every layer gets its own image back', () => {
    const s = createSprite(2, 1);
    const h = new History(s);
    h.apply(tx([{ type: 'addLayer', id: 'B', name: 'b' }]));
    h.apply(tx([{ type: 'setPixels', layerId: L, frame: 0, points: [{ x: 0, y: 0, index: 1 }] }, { type: 'setPixels', layerId: 'B', frame: 0, points: [{ x: 1, y: 0, index: 2 }] }]));
    h.apply(tx([{ type: 'resizeCanvas', width: 4, height: 1, x: 0, y: 0 }]));
    h.apply(tx([{ type: 'removeLayer', layerId: L }]));
    h.undo(); // L comes back, its cel now last in the list
    h.undo(); // the resize undo must still match images to their own cels
    expect([px(s, 0, 0, L), px(s, 1, 0, L), px(s, 0, 0, 'B'), px(s, 1, 0, 'B')]).toEqual([1, 0, 0, 2]);
  });
});
