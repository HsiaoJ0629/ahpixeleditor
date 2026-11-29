// Pure editor logic (no Angular, no DOM), so vitest can test it.
import { resolvePixels, type Cmd, type PixelPoint, type Point, type Sprite } from '@ahpixeleditor/core';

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

/** Frame shown after elapsedMs of looping playback, each frame held for its duration. */
export function frameAt(durations: number[], elapsedMs: number): number {
  const total = durations.reduce((a, b) => a + b, 0);
  let t = total > 0 ? elapsedMs % total : 0;
  for (let i = 0; i < durations.length; i++) {
    if (t < durations[i]) return i;
    t -= durations[i];
  }
  return 0;
}

/** Onion skin: the previous and next frame that exist (no wrap-around). */
export function onionFrames(count: number, current: number): number[] {
  return [current - 1, current + 1].filter((f) => f >= 0 && f < count);
}

/** Size chosen for an import: null = "current" (a new layer on this sprite), else a new sprite of that size. */
export function importSize(choice: string, w: number, h: number): { width: number; height: number } | null {
  if (choice === 'current') return null;
  const [width, height] = choice === 'custom' ? [w, h] : [Number(choice), Number(choice)];
  if (![width, height].every((n) => Number.isInteger(n) && n >= 1 && n <= 256)) throw new Error('size must be whole numbers from 1 to 256');
  return { width, height };
}

export function toBase64(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

export const ZOOM_LEVELS = [1, 2, 3, 4, 6, 8, 12, 16, 24, 32, 48, 64];

/** Largest zoom that keeps the canvas <= 4096 px per side (Safari/iOS canvas area limit is about 4096²). */
export function maxZoom(sprite: Pick<Sprite, 'width' | 'height'>): number {
  return Math.max(1, Math.floor(4096 / Math.max(sprite.width, sprite.height)));
}

/** Next zoom level in or out from z (clamped to maxZoom first); at either end it stays put. */
export function stepZoom(z: number, dir: 1 | -1, sprite: Pick<Sprite, 'width' | 'height'>): number {
  const max = maxZoom(sprite);
  z = Math.min(z, max);
  const levels = ZOOM_LEVELS.filter((l) => l <= max);
  return (dir > 0 ? levels.find((l) => l > z) : [...levels].reverse().find((l) => l < z)) ?? z;
}
