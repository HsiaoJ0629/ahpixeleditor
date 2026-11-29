import { render, renderSheet, type Sprite } from '@ahpixeleditor/core';
import { PNG } from 'pngjs';

/** Largest integer scale (<= wanted) that keeps each side <= max px. */
export function clampScale(size: { width: number; height: number }, wanted: number, max = 1024): number {
  return Math.max(1, Math.min(wanted, Math.floor(max / Math.max(size.width, size.height))));
}

/** PNG of one frame (visible layers), each pixel drawn as a scale x scale block. */
export function encodePng(sprite: Sprite, frame: number, scale: number): Buffer {
  return encodeRgba(render(sprite, frame), sprite.width, sprite.height, scale);
}

/** PNG of every frame side by side (renderSheet). */
export function encodeSheetPng(sprite: Sprite, scale: number): Buffer {
  const { data, width, height } = renderSheet(sprite);
  return encodeRgba(data, width, height, scale);
}

function encodeRgba(rgba: Uint8ClampedArray, width: number, height: number, scale: number): Buffer {
  const w = width * scale, h = height * scale;
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const src = (Math.floor(y / scale) * width + Math.floor(x / scale)) * 4;
      png.data.set(rgba.subarray(src, src + 4), (y * w + x) * 4);
    }
  }
  return PNG.sync.write(png);
}
