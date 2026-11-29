import { createSprite, executeCmd, getCel, type PixelPoint } from '@ah-pixel-editor/core';
import { describe, expect, test } from 'vitest';
import { revealUpTo, segment, strokeCmd, TX_CAP_MS, zoomFor } from './logic';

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
