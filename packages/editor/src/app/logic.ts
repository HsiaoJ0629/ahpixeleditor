// Pure editor logic (no Angular, no DOM), so vitest can test it.
import { getCel, pasteCmds, resolvePixels, type ClientMsg, type Cmd, type PixelPoint, type Point, type Sprite } from '@ahpixeleditor/core';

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
export const BACKLOG_MAX = 8;   // with more transactions than this waiting, draw at once to catch up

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

// ---- drawing tools (0.6.0, design.md decision 29 and section 7 "Tools")

export type Tool = 'pencil' | 'eraser' | 'line' | 'rect' | 'ellipse' | 'fill' | 'picker' | 'select' | 'zoom' | 'pan';
export const BRUSH_MAX = 8;

/** The one key table: the key handler and the shortcut dialog both read it. Tool rows need a single-character key (Pan is the exception: Space is handled by the key handler itself). */
export const SHORTCUTS: { keys: string; action: string; tool?: Tool }[] = [
  { keys: 'B', action: 'Pencil', tool: 'pencil' },
  { keys: 'E', action: 'Eraser', tool: 'eraser' },
  { keys: 'L', action: 'Line (Shift: 0, 45 or 90 degrees)', tool: 'line' },
  { keys: 'R', action: 'Rectangle (Shift: square)', tool: 'rect' },
  { keys: 'O', action: 'Ellipse (Shift: circle)', tool: 'ellipse' },
  { keys: 'G', action: 'Fill', tool: 'fill' },
  { keys: 'I', action: 'Picker', tool: 'picker' },
  { keys: 'M', action: 'Select AI area', tool: 'select' },
  { keys: 'Z', action: 'Zoom (click: in, Alt+click: out)', tool: 'zoom' },
  { keys: 'F', action: 'Rectangle and ellipse: outline or filled' },
  { keys: '[', action: 'Smaller brush' },
  { keys: ']', action: 'Bigger brush' },
  { keys: 'Alt+click', action: 'Pick a colour with any drawing tool' },
  { keys: 'Esc', action: 'Cancel a shape drag, or clear the AI area' },
  { keys: 'Ctrl+Z', action: 'Undo' },
  { keys: 'Ctrl+Y', action: 'Redo (also Ctrl+Shift+Z)' },
  { keys: '+', action: 'Zoom in (also Ctrl++)' },
  { keys: '-', action: 'Zoom out (also Ctrl+-)' },
  { keys: '0', action: 'Fit and centre (also Ctrl+0)' },
  { keys: 'Space', action: 'Pan: hold and drag to move the canvas (or pick the Pan tool)', tool: 'pan' },
  { keys: '?', action: 'This list' },
];

/** The brush: a size x size square around each point (centred for odd sizes, the point is the top-left cell for even
 *  sizes). Each pixel once; not clipped. */
export function stamp(points: Point[], size: number): Point[] {
  const lo = size % 2 ? -(size - 1) / 2 : 0, seen = new Set<string>(), out: Point[] = [];
  for (const p of points) for (let dy = 0; dy < size; dy++) for (let dx = 0; dx < size; dx++) {
    const q = { x: p.x + lo + dx, y: p.y + lo + dy }, k = `${q.x},${q.y}`;
    if (!seen.has(k)) { seen.add(k); out.push(q); }
  }
  return out;
}

/** Cells of a straight line, ends included (Bresenham), not clipped. Snap: the end moves to the nearest of 0, 45 or 90 degrees. */
export function linePoints(a: Point, b: Point, snap = false): Point[] {
  let dx = b.x - a.x, dy = b.y - a.y;
  if (snap) {
    const ax = Math.abs(dx), ay = Math.abs(dy), deg = (Math.atan2(ay, ax) * 180) / Math.PI;
    if (deg < 22.5) dy = 0;
    else if (deg > 67.5) dx = 0;
    else { const m = Math.max(ax, ay); dx = Math.sign(dx) * m; dy = Math.sign(dy) * m; }
  }
  const out: Point[] = [], n = Math.max(Math.abs(dx), Math.abs(dy));
  let x = a.x, y = a.y, err = Math.abs(dx) - Math.abs(dy);
  const sx = Math.sign(dx), sy = Math.sign(dy);
  for (let i = 0; ; i++) {
    out.push({ x, y });
    if (i === n) break;
    const e2 = 2 * err;
    if (e2 > -Math.abs(dy)) { err -= Math.abs(dy); x += sx; }
    if (e2 < Math.abs(dx)) { err += Math.abs(dx); y += sy; }
  }
  return out;
}

/** Corners of the box dragged from a to b; `square` makes the sides equal, growing towards b. */
function box(a: Point, b: Point, square: boolean): { x0: number; y0: number; x1: number; y1: number } {
  let { x: bx, y: by } = b;
  if (square) {
    const m = Math.max(Math.abs(bx - a.x), Math.abs(by - a.y));
    bx = a.x + (bx < a.x ? -m : m);
    by = a.y + (by < a.y ? -m : m);
  }
  return { x0: Math.min(a.x, bx), y0: Math.min(a.y, by), x1: Math.max(a.x, bx), y1: Math.max(a.y, by) };
}

/** Cells of a rectangle dragged corner to corner: just the 1 px outline, or every cell. */
export function rectPoints(a: Point, b: Point, filled: boolean, square = false): Point[] {
  const { x0, y0, x1, y1 } = box(a, b, square), out: Point[] = [];
  for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
    if (filled || x === x0 || x === x1 || y === y0 || y === y1) out.push({ x, y });
  }
  return out;
}

/** Cells of the ellipse that fits the box dragged from a to b (`circle`: equal sides). A cell is in when its centre is
 *  inside the ellipse, so the shape is symmetric on both axes; the outline is the in-cells touching an out-cell by an edge. */
export function ellipsePoints(a: Point, b: Point, filled: boolean, circle = false): Point[] {
  const { x0, y0, x1, y1 } = box(a, b, circle), w = x1 - x0 + 1, h = y1 - y0 + 1;
  const inside = (i: number, j: number) => i >= 0 && j >= 0 && i < w && j < h
    && ((i + 0.5 - w / 2) / (w / 2)) ** 2 + ((j + 0.5 - h / 2) / (h / 2)) ** 2 <= 1;
  const out: Point[] = [];
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) {
    if (inside(i, j) && (filled || !inside(i - 1, j) || !inside(i + 1, j) || !inside(i, j - 1) || !inside(i, j + 1))) out.push({ x: x0 + i, y: y0 + j });
  }
  return out;
}

/** The colour you see at (x, y): the topmost visible layer with a non-transparent pixel in `frame`; 0 if none or off the canvas. */
export function pickVisible(sprite: Sprite, frame: number, x: number, y: number): number {
  if (x < 0 || y < 0 || x >= sprite.width || y >= sprite.height) return 0;
  for (let i = sprite.layers.length - 1; i >= 0; i--) {
    const l = sprite.layers[i];
    if (!l.visible) continue;
    const v = getCel(sprite, l.id, frame).image.pixels[y * sprite.width + x];
    if (v) return v;
  }
  return 0;
}

/** Cells to paint, clipped to the canvas, with a colour index. */
export function paintPoints(cells: Point[], index: number, w: number, h: number): PixelPoint[] {
  return cells.filter((p) => p.x >= 0 && p.y >= 0 && p.x < w && p.y < h).map((p) => ({ ...p, index }));
}

export interface DragOpts { tool: 'line' | 'rect' | 'ellipse'; layerId: string; frame: number; index: number; brush: number; filled: boolean; w: number; h: number }

/** A line, rectangle or ellipse drag. It holds the user lock from the start; finish sends one setPixels, then unlocks
 *  (the unlock goes after the submit so a waiting AI call cannot slip in first); cancel only unlocks. */
export class ShapeDrag {
  private last: Point;
  private shift = false;
  constructor(private readonly io: { send(m: ClientMsg): void; submit(label: string, cmds: Cmd[]): void }, private readonly o: DragOpts, private readonly start: Point) {
    this.last = start;
    io.send({ type: 'lock' });
  }
  move(p: Point, shift: boolean): void { this.last = p; this.shift = shift; }
  setShift(shift: boolean): void { this.shift = shift; }
  /** What the drag covers now (the preview, and what finish sends). */
  points(): PixelPoint[] {
    const { tool, filled, brush, index, w, h } = this.o, a = this.start, b = this.last;
    const cells = tool === 'line' ? stamp(linePoints(a, b, this.shift), brush)
      : tool === 'rect' ? (filled ? rectPoints(a, b, true, this.shift) : stamp(rectPoints(a, b, false, this.shift), brush))
        : (filled ? ellipsePoints(a, b, true, this.shift) : stamp(ellipsePoints(a, b, false, this.shift), brush));
    return paintPoints(cells, index, w, h);
  }
  finish(): void {
    const pts = this.points();
    if (pts.length) this.io.submit(`${this.o.tool} x${pts.length} #${this.o.index}`, [strokeCmd(pts, this.o.layerId, this.o.frame)]);
    this.io.send({ type: 'unlock' });
  }
  cancel(): void { this.io.send({ type: 'unlock' }); }
}

/** "#rrggbb" or "rrggbb" typed by the user as "#rrggbb" (lower case), or null. */
export function parseHex(v: string): string | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(v.trim());
  return m ? `#${m[1].toLowerCase()}` : null;
}

/** A brush size typed by the user, rounded, or null when outside 1..BRUSH_MAX. */
export function clampBrush(v: string): number | null {
  const n = Math.round(Number(v));
  return v.trim() !== '' && n >= 1 && n <= BRUSH_MAX ? n : null;
}

/** "+": the palette with the current colour appended as a new slot (a transparent current colour is not copied), or null when full. */
export function addColorCmd(colors: string[], index: number): Cmd | null {
  if (index < 1 || index >= colors.length || colors.length >= 256) return null;
  return { type: 'setPalette', colors: [...colors, colors[index]] };
}

// ---- theme (0.6.0, design.md section 7 "Layout and look")

export type Theme = 'light' | 'dark';
export const THEME_KEY = 'ahpixeleditor.theme';

/** The saved theme if there is a valid one, else the system setting. Storage may be missing or throw (a sandboxed frame). */
export function readTheme(storage: Pick<Storage, 'getItem'> | undefined, systemLight: boolean): Theme {
  try {
    const v = storage?.getItem(THEME_KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch { /* blocked storage: fall through to the system setting */ }
  return systemLight ? 'light' : 'dark';
}

/** Remembers the user's choice; a blocked storage just means it is not remembered. */
export function storeTheme(storage: Pick<Storage, 'setItem'> | undefined, theme: Theme): void {
  try { storage?.setItem(THEME_KEY, theme); } catch { /* not remembered */ }
}

export type ThemeChoice = Theme | 'system';

/** What the user chose: a saved theme, or 'system' when nothing valid is saved. */
export function readChoice(storage: Pick<Storage, 'getItem'> | undefined): ThemeChoice {
  try {
    const v = storage?.getItem(THEME_KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch { /* blocked storage: no choice */ }
  return 'system';
}

export const resolveTheme = (choice: ThemeChoice, systemLight: boolean): Theme => (choice === 'system' ? (systemLight ? 'light' : 'dark') : choice);

/** The toggle cycles: the opposite of the system theme, then the system's own theme, then back to following the system. */
export function nextChoice(choice: ThemeChoice, systemLight: boolean): ThemeChoice {
  const sys = resolveTheme('system', systemLight), other: Theme = sys === 'light' ? 'dark' : 'light';
  return choice === 'system' ? other : choice === other ? sys : 'system';
}

/** 'system' forgets the saved theme; a blocked storage just means it is not remembered. */
export function storeChoice(storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined, choice: ThemeChoice): void {
  try { if (choice === 'system') storage?.removeItem(THEME_KEY); else storeTheme(storage, choice); } catch { /* not remembered */ }
}

// ---- thumbnails and touch

export const THUMB_GAP_MS = 250; // at most 4 redraws a second
export const THUMB_MAX = 32;     // px per side

/** Milliseconds to wait before the thumbnails may be redrawn: 0 when the last redraw was at least `gap` ago. */
export function redrawDelay(lastMs: number, nowMs: number, gap = THUMB_GAP_MS): number {
  return Math.max(0, lastMs + gap - nowMs);
}

/** Size to draw a thumbnail at: 1:1 for small sprites (CSS scales it up), reduced so the long side is THUMB_MAX. */
export function thumbSize(w: number, h: number): { w: number; h: number } {
  const k = Math.min(1, THUMB_MAX / Math.max(w, h));
  return { w: Math.max(1, Math.round(w * k)), h: Math.max(1, Math.round(h * k)) };
}

/** Pinch: +1 / -1 once the finger distance has grown or shrunk by a quarter since `startDist`, else 0. */
export function pinchStep(startDist: number, dist: number): 1 | -1 | 0 {
  if (startDist <= 0) return 0;
  return dist / startDist >= 1.25 ? 1 : dist / startDist <= 0.8 ? -1 : 0;
}

/** The thumbnail scheduler's one decision: null = a redraw is already waiting (it reads the latest document, do nothing),
 *  0 = redraw now, else schedule one after that many ms. Using it for every change gives at most 4 redraws a second
 *  and always a last one after the final change (the end of AI playback). */
export function thumbDelay(lastMs: number, nowMs: number, waiting: boolean): number | null {
  return waiting ? null : redrawDelay(lastMs, nowMs);
}
