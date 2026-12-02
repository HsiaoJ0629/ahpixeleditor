// Pure editor logic (no Angular, no DOM), so vitest can test it.
import { pasteCmds, resolvePixels, type Cmd, type PixelPoint, type Point, type Sprite } from '@ahpixeleditor/core';

export type Anchors = Record<string, [number, number]>;
/** Anchors of chibi girl (base) (design.md §12): head is the same on every kit base; hands within a pixel or two,
 *  back and tail differ more (heavy's tail is 8 px lower), so a base opened from the library uses its own. */
export const KIT_ANCHORS: Anchors = { head: [39, 12], 'hand-r': [22, 83], 'hand-l': [57, 83], back: [39, 60], tail: [39, 84] };
/** Anchors of woman (normal base), the default on the normal family's 64x128 canvas. */
export const NORMAL_ANCHORS: Anchors = { head: [31, 12], 'hand-r': [18, 75], 'hand-l': [45, 75], back: [31, 44], tail: [31, 73] };
// shortcut: the family is guessed from the canvas size, so any 64x128 sprite gets the normal anchors; store the family if a third one shares a size
const defaultAnchors = (t: Pick<Sprite, 'width' | 'height'>): Anchors => (t.width === 64 && t.height === 128 ? NORMAL_ANCHORS : KIT_ANCHORS);

/** "Anchors: head 39,12; hand-l 57,83; ..." of a base's description, or null. */
export function parseAnchors(description: string): Anchors | null {
  const m = /Anchors:([^.]*)\./.exec(description);
  if (!m) return null;
  return Object.fromEntries([...m[1].matchAll(/([\w-]+) (-?\d+),(-?\d+)/g)].map((a) => [a[1], [Number(a[2]), Number(a[3])]]));
}

/** The Library tab's "Paste into sprite": a kit part ("Pin: <anchor> X,Y." in its description) lands on that anchor
 *  (of the base opened from the library, else the family defaults for the canvas size), anything else is centred; a
 *  "back" layer goes just under a layer named "body", the rest on top. Not clipped to the AI area: it is the user's own
 *  action. Temp layer ids; the server picks the real ones. */
export function libPasteCmds(target: Sprite, src: Sprite, description: string, frame: number, anchors: Anchors | null = null): { cmds: Cmd[]; x: number; y: number } {
  const pin = /Pin: ([\w-]+) (-?\d+),(-?\d+)\./.exec(description);
  const a = pin ? (anchors?.[pin[1]] ?? defaultAnchors(target)[pin[1]]) : undefined;
  const x = a ? a[0] - Number(pin![2]) : Math.floor((target.width - src.width) / 2);
  const y = a ? a[1] - Number(pin![3]) : Math.floor((target.height - src.height) / 2);
  let n = 0;
  const at = { x, y, frame, newLayerId: () => `paste${++n}` };
  const body = target.layers.find((l) => l.name === 'body');
  const back = src.layers.filter((l) => l.name === 'back');
  if (!body || !back.length) return { cmds: pasteCmds(target, src, at), x, y };
  // two sprites: the back layers, and everything else; each pasted in one call so empty layers are just skipped
  const split = (keep: (name: string) => boolean): Sprite => {
    const ids = new Set(src.layers.filter((l) => keep(l.name)).map((l) => l.id));
    return { ...src, layers: src.layers.filter((l) => ids.has(l.id)), cels: src.cels.filter((c) => ids.has(c.layerId)) };
  };
  const rest = split((nm) => nm !== 'back');
  const cmds = pasteCmds(target, split((nm) => nm === 'back'), { ...at, below: body.id });
  if (rest.layers.length) {
    try { cmds.push(...pasteCmds(target, rest, at)); } catch (e) { if (!/nothing to paste/.test((e as Error).message)) throw e; }
  }
  return { cmds, x, y };
}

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
