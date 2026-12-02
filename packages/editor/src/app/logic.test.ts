import { createSprite, executeCmd, getCel, type PixelPoint } from '@ahpixeleditor/core';
import { describe, expect, test } from 'vitest';
import { frameAt, libPasteCmds, parseAnchors, onionFrames, maxZoom, revealUpTo, segment, stepZoom, strokeCmd, TX_CAP_MS, zoomFor } from './logic';

describe('libPasteCmds (Library tab paste)', () => {
  /** A 2x2 part: layers named as given, each with one pixel of colour 2 at (0,0) unless empty. */
  const part = (names: string[], empty: string[] = []) => {
    const s = createSprite(2, 2);
    names.forEach((name, i) => {
      if (i === 0) s.layers[0].name = name; else executeCmd(s, { type: 'addLayer', id: `S${i}`, name });
      if (!empty.includes(name)) getCel(s, s.layers[i].id, 0).image.pixels[0] = 2;
    });
    return s;
  };
  const target = () => { const t = createSprite(80, 120); t.layers[0].name = 'body'; executeCmd(t, { type: 'addLayer', id: 'L2', name: 'top' }); return t; };
  const run = (t: ReturnType<typeof target>, cmds: ReturnType<typeof libPasteCmds>['cmds']) => { cmds.forEach((c) => executeCmd(t, c)); return t.layers.map((l) => l.name); };

  test('a pinned part lands on the kit head anchor; no pin is centred', () => {
    expect(libPasteCmds(target(), part(['front']), 'Chibi kit part. Pin: head 30,-14.', 0)).toMatchObject({ x: 9, y: 26 });
    expect(libPasteCmds(target(), part(['front']), 'a slime', 0)).toMatchObject({ x: 39, y: 59 });
  });

  test('other anchors: the opened base\'s, else the kit defaults', () => {
    const anchors = parseAnchors('Bald base. Anchors: head 39,12; hand-l 56,83; hand-r 23,83; back 39,60; tail 39,86.')!;
    expect(anchors['hand-r']).toEqual([23, 83]);
    expect(libPasteCmds(target(), part(['front']), 'Sword. Pin: hand-r 5,33.', 0, anchors)).toMatchObject({ x: 18, y: 50 });
    expect(libPasteCmds(target(), part(['front']), 'Sword. Pin: hand-r 5,33.', 0)).toMatchObject({ x: 17, y: 50 });
    expect(parseAnchors('no anchors here')).toBeNull();
    expect(libPasteCmds(target(), part(['front']), 'Thing. Pin: knee 1,1.', 0)).toMatchObject({ x: 39, y: 59 }); // unknown anchor: centred
    // no base opened: the normal family's 64x128 canvas uses the normal defaults
    const normal = createSprite(64, 128);
    expect(libPasteCmds(normal, part(['front']), 'Elf ears. Pin: head 17,-3.', 0)).toMatchObject({ x: 14, y: 15 });
  });

  test('back goes just under body, the rest on top; a back-only part still goes under; an empty front is skipped', () => {
    let t = target();
    expect(run(t, libPasteCmds(t, part(['back', 'front']), 'Pin: head 0,0.', 0).cmds)).toEqual(['back', 'body', 'top', 'front']);
    t = target();
    expect(run(t, libPasteCmds(t, part(['back']), 'Pin: head 0,0.', 0).cmds)).toEqual(['back', 'body', 'top']);
    t = target();
    expect(run(t, libPasteCmds(t, part(['back', 'front'], ['front']), 'Pin: head 0,0.', 0).cmds)).toEqual(['back', 'body', 'top']);
  });
});

describe('tool -> command mapping', () => {
  test('a pencil stroke gives one setPixels with gap-free, unique points', () => {
    const s = createSprite(8, 8);
    // Fast mouse: samples at (0,0), (4,0), back to (2,0).
    const pts: PixelPoint[] = [
      ...segment(s, 'L1', 0, { x: 0, y: 0 }, { x: 0, y: 0 }, 3),
      ...segment(s, 'L1', 0, { x: 0, y: 0 }, { x: 4, y: 0 }, 3),
      ...segment(s, 'L1', 0, { x: 4, y: 0 }, { x: 2, y: 0 }, 3),
    ];
    const cmd = strokeCmd(pts, 'L1', 0);
    expect(cmd).toEqual({ type: 'setPixels', layerId: 'L1', frame: 0, points: [0, 1, 2, 3, 4].map((x) => ({ x, y: 0, index: 3 })) });
    executeCmd(s, cmd);
    expect(Array.from(getCel(s, 'L1', 0).image.pixels.subarray(0, 8))).toEqual([3, 3, 3, 3, 3, 0, 0, 0]);
  });

  test('eraser stroke writes index 0; strokes off the canvas are clipped', () => {
    const s = createSprite(4, 4);
    const cmd = strokeCmd(segment(s, 'L1', 0, { x: -2, y: 1 }, { x: 5, y: 1 }, 0), 'L1', 0);
    expect(cmd.type === 'setPixels' && cmd.points.map((p) => [p.x, p.index])).toEqual([[0, 0], [1, 0], [2, 0], [3, 0]]);
  });
});

describe('playback timing', () => {
  test('about one pixel per 10 ms, at least one per frame', () => {
    expect(revealUpTo(100, 0, 16, 16)).toBe(1);
    expect(revealUpTo(100, 10, 35, 200)).toBe(13);
    expect(revealUpTo(100, 99, 50, 300)).toBe(100);
  });
  test('everything is shown once the transaction cap is reached', () => {
    expect(revealUpTo(5000, 20, 16, TX_CAP_MS)).toBe(5000);
  });
  test('zoom x16, smaller for big sprites', () => {
    expect(zoomFor({ width: 32, height: 32 })).toBe(16);
    expect(zoomFor({ width: 256, height: 100 })).toBe(4);
  });
});

describe('animation', () => {
  test('frameAt follows durations and wraps around', () => {
    const d = [100, 50, 200];
    expect([0, 99, 100, 149, 150, 349, 350, 450].map((t) => frameAt(d, t))).toEqual([0, 0, 1, 1, 2, 2, 0, 1]);
    expect(frameAt([100], 12345)).toBe(0);
  });
  test('onion skin neighbours', () => {
    expect(onionFrames(4, 0)).toEqual([1]);
    expect(onionFrames(4, 2)).toEqual([1, 3]);
    expect(onionFrames(4, 3)).toEqual([2]);
    expect(onionFrames(1, 0)).toEqual([]);
  });
});

test('stepZoom walks the levels and respects the 4096 px cap', () => {
  const s = { width: 32, height: 32 };
  expect(stepZoom(16, 1, s)).toBe(24);
  expect(stepZoom(16, -1, s)).toBe(12);
  expect(stepZoom(5, 1, s)).toBe(6);   // fit zoom between levels
  expect(stepZoom(1, -1, s)).toBe(1);
  expect(stepZoom(64, 1, { width: 256, height: 256 })).toBe(16); // clamped: 256 x 16 = 4096, never "in" to a smaller zoom
  expect(stepZoom(64, -1, { width: 256, height: 256 })).toBe(12);
  expect(maxZoom({ width: 256, height: 100 })).toBe(16);
});
