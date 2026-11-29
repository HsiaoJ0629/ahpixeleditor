// Pure editor logic (no Angular, no DOM), so vitest can test it.
import { resolvePixels, type Cmd, type PixelPoint, type Point, type Sprite } from '@ah-pixel-editor/core';

export const PIXEL_MS = 10;   // playback speed of AI strokes
export const TX_CAP_MS = 1500; // decision 4: each AI transaction plays at most this long

/** How many of n pixels to show after dtMs more of playback; everything once the cap is hit. */
export function revealUpTo(n: number, shown: number, dtMs: number, txElapsedMs: number): number {
  if (txElapsedMs >= TX_CAP_MS) return n;
  return Math.min(n, shown + Math.max(1, Math.floor(dtMs / PIXEL_MS)));
}

/** Zoom x16, smaller for big sprites so the canvas stays <= 1024 px. */
export function zoomFor(sprite: Pick<Sprite, 'width' | 'height'>): number {
  return Math.max(1, Math.min(16, Math.floor(1024 / Math.max(sprite.width, sprite.height))));
}

/** Pixels a pointer move from `from` to `to` covers (no gaps when the mouse moves fast). */
export function segment(sprite: Sprite, layerId: string, frame: number, from: Point, to: Point, index: number): PixelPoint[] {
  return resolvePixels(sprite, { type: 'line', layerId, frame, from, to, index });
}

/** One stroke = one setPixels command; each pixel once, in first-touched order. */
export function strokeCmd(points: PixelPoint[], layerId: string, frame: number): Cmd {
  const seen = new Set<string>();
  const unique = points.filter((p) => {
    const k = `${p.x},${p.y}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  return { type: 'setPixels', layerId, frame, points: unique };
}
