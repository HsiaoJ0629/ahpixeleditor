// WebSocket protocol shared by server and editor (design.md §5).
import type { Cmd, Rect } from './commands.js';
import type { Author, History, Transaction } from './history.js';
import type { PaletteStyle } from './import.js';
import type { Sprite } from './model.js';

// Present in Node >= 16 and every browser; core's lib has no DOM types.
declare function btoa(s: string): string;
declare function atob(s: string): string;

export interface SpriteJson extends Omit<Sprite, 'cels'> {
  cels: { layerId: string; frame: number; pixels: string }[]; // base64 of the Uint8Array
}
export interface TxSummary { id: number; label: string; author: Author }
/** selection: the user's rectangle; AI drawing is clipped to it. Session state, not an undo step. */
export interface State { version: number; sprite: SpriteJson; history: TxSummary[]; canRedo: boolean; selection: Rect | null }

export type ServerMsg =
  | { type: 'snapshot'; state: State }
  | { type: 'tx.applied'; version: number; tx: Transaction }
  | { type: 'tx.undone'; txId: number; state: State }
  | { type: 'tx.redone'; txId: number; state: State }
  | { type: 'lock.denied' }
  | { type: 'selection'; rect: Rect | null }
  | { type: 'error'; message: string };

export type ClientMsg =
  | { type: 'tx.submit'; label: string; cmds: Cmd[] }
  | { type: 'undo' } | { type: 'redo' }
  | { type: 'revert.lastAi' }
  | { type: 'lock' } | { type: 'unlock' }
  | { type: 'select'; rect: Rect | null }
  | { type: 'load'; text: string } // a save file's text; replaces the document like create_sprite
  | { type: 'import'; name: string; frame: number; rgba: string; // rgba = base64, already fitted to the sprite (or to `size`)
      style: PaletteStyle; colors?: number; dither: boolean; whiteToTransparent: boolean;
      size?: { width: number; height: number } }; // given = new sprite of that size (reset); omitted = new layer

export function spriteToJson(s: Sprite): SpriteJson {
  return {
    ...s,
    palette: { colors: [...s.palette.colors] },
    layers: s.layers.map((l) => ({ ...l })),
    frames: s.frames.map((f) => ({ ...f })),
    cels: s.cels.map((c) => {
      let bin = '';
      for (const b of c.image.pixels) bin += String.fromCharCode(b);
      return { layerId: c.layerId, frame: c.frame, pixels: btoa(bin) };
    }),
  };
}

export function spriteFromJson(j: SpriteJson): Sprite {
  return {
    ...j,
    cels: j.cels.map((c) => {
      const bin = atob(c.pixels);
      const pixels = Uint8Array.from(bin, (ch) => ch.charCodeAt(0));
      return { layerId: c.layerId, frame: c.frame, image: { width: j.width, height: j.height, pixels } };
    }),
  };
}

export function stateOf(version: number, history: History, selection: Rect | null = null): State {
  return {
    version,
    sprite: spriteToJson(history.sprite),
    history: history.entries().map(({ tx }) => ({ id: tx.id, label: tx.label, author: tx.author })),
    canRedo: history.canRedo(),
    selection,
  };
}
