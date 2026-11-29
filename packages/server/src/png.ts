import { render, type Sprite } from '@ah-pixel-editor/core';
import { PNG } from 'pngjs';

/** Largest integer scale (<= wanted) that keeps each side <= 1024 px. */
export function clampScale(sprite: Sprite, wanted: number): number {
  return Math.max(1, Math.min(wanted, Math.floor(1024 / Math.max(sprite.width, sprite.height))));
}

/** PNG of one frame (visible layers), each pixel drawn as a scale x scale block. */
export function encodePng(sprite: Sprite, frame: number, scale: number): Buffer {
  const rgba = render(sprite, frame);
  const w = sprite.width * scale, h = sprite.height * scale;
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const src = (Math.floor(y / scale) * sprite.width + Math.floor(x / scale)) * 4;
      png.data.set(rgba.subarray(src, src + 4), (y * w + x) * 4);
    }
  }
  return PNG.sync.write(png);
}
