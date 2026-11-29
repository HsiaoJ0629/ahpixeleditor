import { createSprite, executeCmd, getCel, type PixelPoint } from '@ahpixeleditor/core';
import { describe, expect, test } from 'vitest';
import { frameAt, importSize, onionFrames, maxZoom, revealUpTo, segment, stepZoom, strokeCmd, toBase64, TX_CAP_MS, zoomFor } from './logic';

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

describe('import helpers', () => {
  test('importSize: current is null, presets are square, custom is checked', () => {
    expect(importSize('current', 5, 5)).toBeNull();
    expect(importSize('32', 5, 5)).toEqual({ width: 32, height: 32 });
    expect(importSize('custom', 20, 10)).toEqual({ width: 20, height: 10 });
    for (const [w, h] of [[0, 4], [4, 257], [1.5, 4], [NaN, 4]]) expect(() => importSize('custom', w, h)).toThrow(/1 to 256/);
  });

  test('toBase64 handles more than one chunk', () => {
    const bytes = Uint8Array.from({ length: 70000 }, (_, i) => i % 251);
    expect(Array.from(Buffer.from(toBase64(bytes), 'base64'))).toEqual(Array.from(bytes));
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
