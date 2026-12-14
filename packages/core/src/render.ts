import { createImage, getCel, type Image, type Sprite } from './model.js';

/** RGBA pixels of one frame: visible layers bottom to top, index 0 transparent. */
export function render(sprite: Sprite, frame: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(sprite.width * sprite.height * 4);
  const rgb = sprite.palette.colors.map((c) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16)));
  for (const layer of sprite.layers) {
    if (!layer.visible) continue;
    const { pixels } = getCel(sprite, layer.id, frame).image;
    for (let i = 0; i < pixels.length; i++) {
      const idx = pixels[i];
      if (idx === 0) continue;
      const [r, g, b] = rgb[idx];
      out.set([r, g, b, 255], i * 4);
    }
  }
  return out;
}

/** One frame as palette indexes: the topmost visible non-zero index per pixel (what `render` shows). */
export function flattenFrame(sprite: Sprite, frame: number): Image {
  const out = createImage(sprite.width, sprite.height);
  for (const layer of sprite.layers) {
    if (!layer.visible) continue;
    const { pixels } = getCel(sprite, layer.id, frame).image;
    for (let i = 0; i < pixels.length; i++) if (pixels[i] !== 0) out.pixels[i] = pixels[i];
  }
  return out;
}

/** All frames side by side, left to right, in one RGBA image. */
export function renderSheet(sprite: Sprite): { width: number; height: number; data: Uint8ClampedArray } {
  const { width: w, height: h } = sprite, n = sprite.frames.length;
  const data = new Uint8ClampedArray(w * n * h * 4);
  for (let f = 0; f < n; f++) {
    const img = render(sprite, f);
    for (let y = 0; y < h; y++) data.set(img.subarray(y * w * 4, (y + 1) * w * 4), (y * w * n + f * w) * 4);
  }
  return { width: w * n, height: h, data };
}
