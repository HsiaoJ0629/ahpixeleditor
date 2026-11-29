import { readFile, stat } from 'node:fs/promises';
import type { Rgba } from '@ahpixeleditor/core';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';

const MAX_SIDE = 4096, MAX_FILE = 32 * 1024 * 1024;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

const checkSize = (width: number, height: number) => {
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) throw new Error(`image is ${width}x${height}; each side must be 1..${MAX_SIDE} px`);
};

/**
 * Reads a PNG or JPEG file (by its content, not its name). Size limits are checked before decoding:
 * the file size, the PNG header's dimensions, and jpeg-js's own resolution and memory caps.
 */
export async function readImage(path: string): Promise<Rgba> {
  if ((await stat(path)).size > MAX_FILE) throw new Error(`${path} is larger than ${MAX_FILE / 1024 / 1024} MB`);
  const buf = await readFile(path);
  if (buf.length >= 24 && buf.subarray(0, 8).equals(PNG_SIGNATURE) && buf.toString('latin1', 12, 16) === 'IHDR') {
    checkSize(buf.readUInt32BE(16), buf.readUInt32BE(20));
    let png: PNG;
    try { png = PNG.sync.read(buf); } catch (e) { throw new Error(`corrupt PNG: ${e instanceof Error ? e.message : String(e)}`); }
    return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length) };
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    let img: { width: number; height: number; data: Uint8Array };
    try {
      img = jpeg.decode(buf, { useTArray: true, formatAsRGBA: true, maxResolutionInMP: (MAX_SIDE * MAX_SIDE) / 1e6, maxMemoryUsageInMB: 256 });
    } catch (e) { throw new Error(`cannot read JPEG: ${e instanceof Error ? e.message : String(e)}`); }
    checkSize(img.width, img.height);
    return { width: img.width, height: img.height, data: img.data };
  }
  throw new Error(`${path} is not a PNG or JPEG file`);
}
