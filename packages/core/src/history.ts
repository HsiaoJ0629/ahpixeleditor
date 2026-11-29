import { executeCmd, undoCmd, type Cmd, type PixelPoint, type UndoData } from './commands.js';
import type { Sprite } from './model.js';

export type Author = 'ai' | 'user';
export interface Transaction { id: number; label: string; author: Author; cmds: Cmd[] }
export interface Entry { tx: Transaction; undo: UndoData[] }
export type HistoryEvent = 'applied' | 'undone' | 'redone';

/** Runs every command of tx; if one throws, undoes the ones already run and rethrows. */
function run(sprite: Sprite, tx: Transaction): Entry {
  const undo: UndoData[] = [];
  try {
    for (const cmd of tx.cmds) undo.push(executeCmd(sprite, cmd));
  } catch (e) {
    for (let i = undo.length - 1; i >= 0; i--) undoCmd(sprite, undo[i]);
    throw e;
  }
  return { tx, undo };
}

/** One shared linear undo stack for AI and user. */
export class History {
  private done: Entry[] = [];
  private undone: Transaction[] = [];
  private listeners = new Map<HistoryEvent, Set<(e: Entry) => void>>();

  constructor(readonly sprite: Sprite) {}

  apply(tx: Transaction): Entry {
    const entry = run(this.sprite, tx);
    this.done.push(entry);
    this.undone = [];
    this.emit('applied', entry);
    return entry;
  }

  undo(): Entry | undefined {
    const entry = this.done.pop();
    if (!entry) return undefined;
    for (let i = entry.undo.length - 1; i >= 0; i--) undoCmd(this.sprite, entry.undo[i]);
    this.undone.push(entry.tx);
    this.emit('undone', entry);
    return entry;
  }

  redo(): Entry | undefined {
    const tx = this.undone.pop();
    if (!tx) return undefined;
    // Safe to re-execute: redo only runs from the exact state tx first ran on, so run cannot throw here.
    const entry = run(this.sprite, tx);
    this.done.push(entry);
    this.emit('redone', entry);
    return entry;
  }

  entries(): readonly Entry[] { return this.done; }
  canRedo(): boolean { return this.undone.length > 0; }

  on(event: HistoryEvent, fn: (e: Entry) => void): () => void {
    let set = this.listeners.get(event);
    if (!set) this.listeners.set(event, (set = new Set()));
    set.add(fn);
    return () => set.delete(fn);
  }

  private emit(event: HistoryEvent, entry: Entry): void {
    this.listeners.get(event)?.forEach((fn) => fn(entry));
  }
}

/**
 * Inverse of an entry's pixel and palette-slot changes, applied only where the sprite still
 * holds what the entry wrote. Structural changes are not reverted. id/author are set by the caller.
 */
export function revertOf(entry: Entry, sprite: Sprite): Transaction | null {
  const cmds: Cmd[] = [];
  const nColors = sprite.palette.colors.length;
  // Net effect per pixel: first `before`, last `after`.
  const pixels = new Map<string, Map<number, { x: number; y: number; before: number; after: number }>>();
  const slots = new Map<number, { before: string; after: string }>();

  entry.undo.forEach((u, i) => {
    if (u.kind === 'pixels') {
      const key = `${u.layerId}\0${u.frame}`;
      let m = pixels.get(key);
      if (!m) pixels.set(key, (m = new Map()));
      for (const c of u.changes) {
        const i2 = c.y * sprite.width + c.x;
        const prev = m.get(i2);
        m.set(i2, { x: c.x, y: c.y, before: prev ? prev.before : c.before, after: c.after });
      }
    } else if (u.kind === 'paletteColor') {
      const cmd = entry.tx.cmds[i] as Extract<Cmd, { type: 'setPaletteColor' }>;
      const prev = slots.get(u.index);
      slots.set(u.index, { before: prev ? prev.before : u.before, after: cmd.color.toLowerCase() });
    }
  });

  for (const [key, m] of pixels) {
    const [layerId, frameStr] = key.split('\0');
    const frame = Number(frameStr);
    const cel = sprite.cels.find((c) => c.layerId === layerId && c.frame === frame);
    if (!cel) continue;
    const points: PixelPoint[] = [];
    for (const [i, p] of m) {
      if (p.before !== p.after && p.before < nColors && cel.image.pixels[i] === p.after) {
        points.push({ x: p.x, y: p.y, index: p.before });
      }
    }
    if (points.length) cmds.push({ type: 'setPixels', layerId, frame, points });
  }
  for (const [index, s] of slots) {
    if (index < nColors && s.before !== s.after && sprite.palette.colors[index] === s.after) {
      cmds.push({ type: 'setPaletteColor', index, color: s.before });
    }
  }

  return cmds.length ? { id: 0, label: `revert: ${entry.tx.label}`, author: 'user', cmds } : null;
}
