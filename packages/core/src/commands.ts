import {
  checkColors, checkHex, checkIndex, checkInt, createImage, getCel, getLayer, inBounds,
  type Cel, type Hex, type Image, type Layer, type Sprite,
} from './model.js';

export type Point = { x: number; y: number };
export type PixelPoint = Point & { index: number };
export type Rect = { x: number; y: number; w: number; h: number };

export type Cmd =
  | { type: 'setPixels'; layerId: string; frame: number; points: PixelPoint[] }
  | { type: 'pixelMap'; layerId: string; frame: number; x: number; y: number; rows: string[]; legend: Record<string, number> }
  | { type: 'line'; layerId: string; frame: number; from: Point; to: Point; index: number }
  | { type: 'rect'; layerId: string; frame: number; x: number; y: number; w: number; h: number; index: number; filled: boolean }
  | { type: 'fill'; layerId: string; frame: number; x: number; y: number; index: number }
  | { type: 'setPaletteColor'; index: number; color: Hex }
  | { type: 'setPalette'; colors: Hex[] }
  | { type: 'addLayer'; id: string; name: string; index?: number } // index: 0 = bottom; default on top
  | { type: 'removeLayer'; layerId: string }
  | { type: 'moveLayer'; layerId: string; index: number } // new position in the stack, 0 = bottom
  | { type: 'addFrame'; duration: number; copy: boolean }
  | { type: 'setFrameDuration'; frame: number; duration: number }
  /** New canvas size; the old image lands with its top-left at (x, y), so negative x/y crop. */
  | { type: 'resizeCanvas'; width: number; height: number; x: number; y: number }
  | { type: 'setLayerProps'; layerId: string; name?: string; visible?: boolean; locked?: boolean };

export type DrawCmd = Extract<Cmd, { layerId: string; frame: number; type: 'setPixels' | 'pixelMap' | 'line' | 'rect' | 'fill' }>
  & { clip?: Rect }; // optional: pixels outside it are skipped (the user's selection, for AI calls)

export type PixelChange = { x: number; y: number; before: number; after: number };
export type PixelUndo = { layerId: string; frame: number; changes: PixelChange[] };
export type UndoData =
  | ({ kind: 'pixels' } & PixelUndo)
  | { kind: 'paletteColor'; index: number; before: Hex }
  | { kind: 'palette'; before: Hex[]; cleared: PixelUndo[] }
  | { kind: 'addLayer'; id: string }
  | { kind: 'removeLayer'; index: number; layer: Layer; cels: Cel[] } // where it was, and everything it held
  | { kind: 'moveLayer'; layerId: string; from: number }
  | { kind: 'addFrame'; frame: number }
  | { kind: 'frameDuration'; frame: number; before: number }
  | { kind: 'resize'; width: number; height: number; cels: { cel: Cel; image: Image }[] } // old size and each cel's old image (by reference, not position)
  | { kind: 'layerProps'; layerId: string; before: Partial<Layer> };

const DRAW_TYPES = new Set(['setPixels', 'pixelMap', 'line', 'rect', 'fill']);

export function isDrawCmd(cmd: Cmd): cmd is DrawCmd {
  return DRAW_TYPES.has(cmd.type);
}

export type Anchor = 'top-left' | 'top' | 'top-right' | 'left' | 'center' | 'right' | 'bottom-left' | 'bottom' | 'bottom-right';
export const ANCHORS: Anchor[] = ['top-left', 'top', 'top-right', 'left', 'center', 'right', 'bottom-left', 'bottom', 'bottom-right'];

/** resizeCanvas command that keeps the old image at the given anchor (center: extra space split evenly). */
export function resizeCmd(sprite: Pick<Sprite, 'width' | 'height'>, width: number, height: number, anchor: Anchor = 'center'): Cmd {
  const pos = (extra: number, side: 'start' | 'mid' | 'end') => (side === 'start' ? 0 : side === 'end' ? extra : Math.floor(extra / 2));
  const h = anchor.endsWith('left') ? 'start' : anchor.endsWith('right') ? 'end' : 'mid';
  const v = anchor.startsWith('top') ? 'start' : anchor.startsWith('bottom') ? 'end' : 'mid';
  return { type: 'resizeCanvas', width, height, x: pos(width - sprite.width, h), y: pos(height - sprite.height, v) };
}

/** Pixels a drawing command writes, in drawing order, clipped to the sprite. Pure. */
export function resolvePixels(sprite: Sprite, cmd: Cmd): PixelPoint[] {
  if (!isDrawCmd(cmd)) return [];
  const img = getCel(sprite, cmd.layerId, cmd.frame).image;
  const out: PixelPoint[] = [];
  const c = cmd.clip;
  if (c) { checkInt(c.x, 'clip x'); checkInt(c.y, 'clip y'); checkInt(c.w, 'clip w', 1); checkInt(c.h, 'clip h', 1); }
  const inside = (x: number, y: number) =>
    inBounds(img, x, y) && (!c || (x >= c.x && y >= c.y && x < c.x + c.w && y < c.y + c.h));
  const put = (x: number, y: number, index: number) => {
    checkInt(x, 'x'); checkInt(y, 'y');
    checkIndex(sprite, index); // even off-canvas: a bad index is an error, not a skip
    if (inside(x, y)) out.push({ x, y, index });
  };

  switch (cmd.type) {
    case 'setPixels':
      for (const p of cmd.points) put(p.x, p.y, p.index);
      break;
    case 'pixelMap': {
      checkInt(cmd.x, 'x'); checkInt(cmd.y, 'y');
      cmd.rows.forEach((row, r) => {
        [...row].forEach((ch, c) => {
          if (ch === '.' || ch === ' ') return;
          if (!(ch in cmd.legend)) throw new Error(`pixelMap char ${JSON.stringify(ch)} is not in the legend`);
          put(cmd.x + c, cmd.y + r, cmd.legend[ch]);
        });
      });
      break;
    }
    case 'line': {
      let { x, y } = cmd.from;
      const { x: x1, y: y1 } = cmd.to;
      // Bounded so a far-off endpoint cannot make the walk run for billions of steps.
      for (const n of [x, y, x1, y1]) checkInt(n, 'line coordinate', -4096, 4096);
      const dx = Math.abs(x1 - x), dy = -Math.abs(y1 - y);
      const sx = x < x1 ? 1 : -1, sy = y < y1 ? 1 : -1;
      let err = dx + dy;
      for (;;) {
        put(x, y, cmd.index);
        if (x === x1 && y === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x += sx; }
        if (e2 <= dx) { err += dx; y += sy; }
      }
      break;
    }
    case 'rect': {
      const { x, y } = cmd;
      const w = checkInt(cmd.w, 'w', 1), h = checkInt(cmd.h, 'h', 1);
      checkIndex(sprite, cmd.index);
      checkInt(x, 'x'); checkInt(y, 'y');
      // Loop only over the part inside the sprite, so a huge w/h stays cheap.
      for (let j = Math.max(0, -y); j < Math.min(h, sprite.height - y); j++) {
        for (let i = Math.max(0, -x); i < Math.min(w, sprite.width - x); i++) {
          if (cmd.filled || i === 0 || j === 0 || i === w - 1 || j === h - 1) put(x + i, y + j, cmd.index);
        }
      }
      break;
    }
    case 'fill': {
      checkIndex(sprite, cmd.index);
      checkInt(cmd.x, 'x'); checkInt(cmd.y, 'y');
      if (!inside(cmd.x, cmd.y)) break;
      const target = img.pixels[cmd.y * img.width + cmd.x];
      if (target === cmd.index) break;
      const seen = new Uint8Array(img.pixels.length);
      const stack: Point[] = [{ x: cmd.x, y: cmd.y }];
      while (stack.length) {
        const p = stack.pop()!;
        if (!inside(p.x, p.y)) continue; // the clip edge stops the fill like a wall
        const i = p.y * img.width + p.x;
        if (seen[i] || img.pixels[i] !== target) continue;
        seen[i] = 1;
        out.push({ x: p.x, y: p.y, index: cmd.index });
        stack.push({ x: p.x + 1, y: p.y }, { x: p.x - 1, y: p.y }, { x: p.x, y: p.y + 1 }, { x: p.x, y: p.y - 1 });
      }
      break;
    }
  }
  return out;
}

/** Runs one command. Validates before changing anything; throws on bad input. */
export function executeCmd(sprite: Sprite, cmd: Cmd): UndoData {
  if (isDrawCmd(cmd)) {
    if (getLayer(sprite, cmd.layerId).locked) throw new Error(`layer ${cmd.layerId} is locked`);
    const points = resolvePixels(sprite, cmd);
    const img = getCel(sprite, cmd.layerId, cmd.frame).image;
    const changes: PixelChange[] = [];
    for (const { x, y, index } of points) {
      const i = y * img.width + x;
      const before = img.pixels[i];
      if (before !== index) {
        img.pixels[i] = index;
        changes.push({ x, y, before, after: index });
      }
    }
    return { kind: 'pixels', layerId: cmd.layerId, frame: cmd.frame, changes };
  }

  switch (cmd.type) {
    case 'setPaletteColor': {
      const index = checkIndex(sprite, cmd.index);
      const color = checkHex(cmd.color);
      const before = sprite.palette.colors[index];
      sprite.palette.colors[index] = color;
      return { kind: 'paletteColor', index, before };
    }
    case 'setPalette': {
      // Lock guards drawing only; the palette is sprite-wide, so shrinking clears locked layers too (design.md §3.2).
      const colors = checkColors(cmd.colors);
      const before = sprite.palette.colors;
      const cleared: PixelUndo[] = [];
      for (const cel of sprite.cels) {
        const changes: PixelChange[] = [];
        const { pixels, width } = cel.image;
        for (let i = 0; i < pixels.length; i++) {
          if (pixels[i] >= colors.length) {
            changes.push({ x: i % width, y: Math.floor(i / width), before: pixels[i], after: 0 });
            pixels[i] = 0;
          }
        }
        if (changes.length) cleared.push({ layerId: cel.layerId, frame: cel.frame, changes });
      }
      sprite.palette.colors = colors;
      return { kind: 'palette', before, cleared };
    }
    case 'addLayer': {
      if (typeof cmd.id !== 'string' || !cmd.id) throw new Error('addLayer needs an id');
      if (sprite.layers.some((l) => l.id === cmd.id)) throw new Error(`layer id ${cmd.id} already exists`);
      if (typeof cmd.name !== 'string') throw new Error('addLayer needs a name');
      const at = cmd.index === undefined ? sprite.layers.length : checkInt(cmd.index, 'layer index', 0, sprite.layers.length);
      sprite.layers.splice(at, 0, { id: cmd.id, name: cmd.name, visible: true, locked: false });
      sprite.frames.forEach((_, frame) => {
        sprite.cels.push({ layerId: cmd.id, frame, image: createImage(sprite.width, sprite.height) });
      });
      return { kind: 'addLayer', id: cmd.id };
    }
    case 'removeLayer': {
      const layer = getLayer(sprite, cmd.layerId);
      if (sprite.layers.length === 1) throw new Error('cannot delete the only layer');
      if (layer.locked) throw new Error(`layer ${cmd.layerId} is locked`);
      const index = sprite.layers.indexOf(layer);
      const cels = sprite.cels.filter((c) => c.layerId === cmd.layerId);
      sprite.layers.splice(index, 1);
      sprite.cels = sprite.cels.filter((c) => c.layerId !== cmd.layerId);
      return { kind: 'removeLayer', index, layer, cels };
    }
    case 'moveLayer': {
      const layer = getLayer(sprite, cmd.layerId);
      const to = checkInt(cmd.index, 'layer index', 0, sprite.layers.length - 1);
      const from = sprite.layers.indexOf(layer);
      sprite.layers.splice(from, 1);
      sprite.layers.splice(to, 0, layer);
      return { kind: 'moveLayer', layerId: layer.id, from };
    }
    case 'addFrame': {
      const duration = checkInt(cmd.duration, 'duration', 1, 65535);
      const frame = sprite.frames.length;
      for (const layer of sprite.layers) {
        const image = createImage(sprite.width, sprite.height);
        if (cmd.copy && frame > 0) image.pixels.set(getCel(sprite, layer.id, frame - 1).image.pixels);
        sprite.cels.push({ layerId: layer.id, frame, image });
      }
      sprite.frames.push({ duration });
      return { kind: 'addFrame', frame };
    }
    case 'setFrameDuration': {
      const frame = checkInt(cmd.frame, 'frame', 0, sprite.frames.length - 1);
      const duration = checkInt(cmd.duration, 'duration', 1, 65535); // 65535: the .aseprite field size
      const before = sprite.frames[frame].duration;
      sprite.frames[frame].duration = duration;
      return { kind: 'frameDuration', frame, before };
    }
    case 'resizeCanvas': {
      const width = checkInt(cmd.width, 'width', 1, 256), height = checkInt(cmd.height, 'height', 1, 256);
      const dx = checkInt(cmd.x, 'x', -256, 256), dy = checkInt(cmd.y, 'y', -256, 256);
      const before = { width: sprite.width, height: sprite.height, cels: sprite.cels.map((cel) => ({ cel, image: cel.image })) };
      for (const cel of sprite.cels) {
        const old = cel.image, img = createImage(width, height);
        for (let y = Math.max(0, dy); y < Math.min(height, dy + old.height); y++) {
          for (let x = Math.max(0, dx); x < Math.min(width, dx + old.width); x++) {
            img.pixels[y * width + x] = old.pixels[(y - dy) * old.width + (x - dx)];
          }
        }
        cel.image = img;
      }
      sprite.width = width;
      sprite.height = height;
      return { kind: 'resize', ...before };
    }
    case 'setLayerProps': {
      const layer = getLayer(sprite, cmd.layerId);
      if (cmd.name !== undefined && typeof cmd.name !== 'string') throw new Error('name must be a string');
      for (const k of ['visible', 'locked'] as const) {
        if (cmd[k] !== undefined && typeof cmd[k] !== 'boolean') throw new Error(`${k} must be true or false`);
      }
      const before: Partial<Layer> = {};
      if (cmd.name !== undefined) { before.name = layer.name; }
      if (cmd.visible !== undefined) { before.visible = layer.visible; }
      if (cmd.locked !== undefined) { before.locked = layer.locked; }
      if (cmd.name !== undefined) layer.name = cmd.name;
      if (cmd.visible !== undefined) layer.visible = cmd.visible;
      if (cmd.locked !== undefined) layer.locked = cmd.locked;
      return { kind: 'layerProps', layerId: cmd.layerId, before };
    }
    default:
      throw new Error(`unknown command type ${JSON.stringify((cmd as { type: unknown }).type)}`);
  }
}

function restorePixels(sprite: Sprite, u: PixelUndo): void {
  const img = getCel(sprite, u.layerId, u.frame).image;
  for (let k = u.changes.length - 1; k >= 0; k--) {
    const c = u.changes[k];
    img.pixels[c.y * img.width + c.x] = c.before;
  }
}

export function undoCmd(sprite: Sprite, undo: UndoData): void {
  switch (undo.kind) {
    case 'pixels':
      restorePixels(sprite, undo);
      break;
    case 'paletteColor':
      sprite.palette.colors[undo.index] = undo.before;
      break;
    case 'palette':
      sprite.palette.colors = undo.before;
      for (const u of undo.cleared) restorePixels(sprite, u);
      break;
    case 'addLayer':
      sprite.layers = sprite.layers.filter((l) => l.id !== undo.id);
      sprite.cels = sprite.cels.filter((c) => c.layerId !== undo.id);
      break;
    case 'removeLayer':
      sprite.layers.splice(undo.index, 0, undo.layer);
      sprite.cels.push(...undo.cels);
      break;
    case 'moveLayer': {
      const layer = getLayer(sprite, undo.layerId);
      sprite.layers.splice(sprite.layers.indexOf(layer), 1);
      sprite.layers.splice(undo.from, 0, layer);
      break;
    }
    case 'addFrame':
      sprite.frames.splice(undo.frame, 1);
      sprite.cels = sprite.cels.filter((c) => c.frame !== undo.frame);
      break;
    case 'frameDuration':
      sprite.frames[undo.frame].duration = undo.before;
      break;
    case 'resize':
      sprite.width = undo.width;
      sprite.height = undo.height;
      for (const { cel, image } of undo.cels) cel.image = image;
      break;
    case 'layerProps':
      Object.assign(getLayer(sprite, undo.layerId), undo.before);
      break;
  }
}
