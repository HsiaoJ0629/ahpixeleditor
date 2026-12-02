import type { Cmd, PixelPoint, Rect } from './commands.js';
import { checkInt, getCel, getLayer, type Sprite } from './model.js';

export interface PasteOptions {
  x: number; y: number;   // where the source's top-left lands (may be negative)
  frame: number;          // target frame; the source's frame 0 is pasted
  layer?: string;         // only the source layer with this name
  below?: string;         // target layer id: the new layers go just under it (default: on top)
  clip?: Rect;            // the AI area: pixels outside it are dropped, so an all-outside paste is "nothing to paste"
  newLayerId: () => string;
}

/** Commands that paste a sprite's layers into new layers of target (design.md §12). Pure; throws, returning
 *  nothing, when a colour index is past the target palette, nothing would land on the canvas, or layer/below is unknown. */
export function pasteCmds(target: Sprite, source: Sprite, opts: PasteOptions): Cmd[] {
  const x = checkInt(opts.x, 'x', -4096, 4096), y = checkInt(opts.y, 'y', -4096, 4096);
  const frame = checkInt(opts.frame, 'frame', 0, target.frames.length - 1);
  const n = target.palette.colors.length;
  let layers = source.layers;
  if (opts.layer !== undefined) {
    layers = layers.filter((l) => l.name === opts.layer);
    if (!layers.length) throw new Error(`the pasted sprite has no layer named ${JSON.stringify(opts.layer)}`);
  }
  const at = opts.below === undefined ? undefined : target.layers.indexOf(getLayer(target, opts.below));

  const cmds: Cmd[] = [];
  let k = 0;
  for (const l of layers) {
    const img = getCel(source, l.id, 0).image;
    const points: PixelPoint[] = [];
    for (let sy = 0; sy < img.height; sy++) {
      for (let sx = 0; sx < img.width; sx++) {
        const index = img.pixels[sy * img.width + sx];
        if (!index) continue;
        if (index >= n) {
          throw new Error(`uses colour ${index} but this sprite has ${n} colours; paste_sprite keeps colour indexes, so both sprites need the same palette`);
        }
        const tx = x + sx, ty = y + sy;
        const c = opts.clip;
        if (tx >= 0 && ty >= 0 && tx < target.width && ty < target.height
          && (!c || (tx >= c.x && ty >= c.y && tx < c.x + c.w && ty < c.y + c.h))) points.push({ x: tx, y: ty, index });
      }
    }
    if (!points.length) continue; // a layer with nothing on the canvas adds no empty layer
    const id = opts.newLayerId();
    cmds.push({ type: 'addLayer', id, name: l.name, ...(at !== undefined && { index: at + k }) });
    cmds.push({ type: 'setPixels', layerId: id, frame, points });
    k++;
  }
  if (!cmds.length) throw new Error(`nothing to paste: every pixel is transparent or off the canvas${opts.clip ? ' or outside the user\'s selection' : ''}`);
  return cmds;
}
