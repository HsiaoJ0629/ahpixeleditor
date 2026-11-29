import { readFile, stat } from 'node:fs/promises';
import { checkInt, importCmds, PALETTE_STYLES, spriteFromImage, type ClientMsg, type QuantizeOptions, type Rgba } from '@ahpixeleditor/core';
import { PNG } from 'pngjs';
import type { Session } from './session.js';

const MAX_SIDE = 4096, MAX_FILE = 32 * 1024 * 1024;
const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Reads a PNG file after checking its size, signature and header dimensions, before pngjs allocates anything. */
export async function readPng(path: string): Promise<Rgba> {
  if (!/\.png$/i.test(path)) throw new Error('only PNG files can be imported by path; convert it, or use Import image in the editor');
  if ((await stat(path)).size > MAX_FILE) throw new Error(`${path} is larger than ${MAX_FILE / 1024 / 1024} MB`);
  const buf = await readFile(path);
  if (buf.length < 24 || !buf.subarray(0, 8).equals(SIGNATURE) || buf.toString('latin1', 12, 16) !== 'IHDR') {
    throw new Error(`${path} is not a PNG file (only PNG can be imported by path; use Import image in the editor for other formats)`);
  }
  const width = buf.readUInt32BE(16), height = buf.readUInt32BE(20);
  if (!width || !height || width > MAX_SIDE || height > MAX_SIDE) throw new Error(`image is ${width}x${height}; each side must be 1..${MAX_SIDE} px`);
  let png: PNG;
  try { png = PNG.sync.read(buf); } catch (e) { throw new Error(`corrupt PNG: ${e instanceof Error ? e.message : String(e)}`); }
  return { width: png.width, height: png.height, data: new Uint8Array(png.data.buffer, png.data.byteOffset, png.data.length) };
}

/** The user's `import` message: checks every field, then adds a layer (one user transaction) or replaces the sprite. */
export function handleImport(session: Session, msg: Extract<ClientMsg, { type: 'import' }>): void {
  if (typeof msg.name !== 'string' || msg.name.length > 200) throw new Error('import name must be a string of at most 200 characters');
  if (!PALETTE_STYLES.includes(msg.style)) throw new Error(`unknown palette style ${JSON.stringify(msg.style)}`);
  if (typeof msg.dither !== 'boolean' || typeof msg.whiteToTransparent !== 'boolean') throw new Error('dither and whiteToTransparent must be true or false');
  const opts: QuantizeOptions = { style: msg.style, dither: msg.dither, whiteToTransparent: msg.whiteToTransparent };
  if (msg.colors !== undefined) opts.colors = checkInt(msg.colors, 'colors', 2, 255);
  const s = session.sprite;
  let width = s.width, height = s.height;
  if (msg.size !== undefined) {
    if (msg.size === null || typeof msg.size !== 'object') throw new Error('size must be { width, height }');
    width = checkInt(msg.size.width, 'width', 1, 256); height = checkInt(msg.size.height, 'height', 1, 256);
  } else checkInt(msg.frame, 'frame', 0, s.frames.length - 1);
  // Base64 length is checked before decoding so a huge string is never turned into a buffer.
  if (typeof msg.rgba !== 'string' || msg.rgba.length !== Math.ceil((width * height * 4) / 3) * 4 || !/^[A-Za-z0-9+/]*={0,2}$/.test(msg.rgba)) {
    throw new Error(`rgba must be base64 of ${width}x${height}x4 bytes (the sprite may have changed size)`);
  }
  const data = new Uint8Array(Buffer.from(msg.rgba, 'base64'));
  if (data.length !== width * height * 4) throw new Error(`rgba must be ${width}x${height}x4 bytes`);
  const img = { width, height, data };
  const name = msg.name || 'image';
  if (msg.size !== undefined) session.replace(spriteFromImage(img, opts, name));
  else session.apply(`import ${name}`, 'user', importCmds(s, img, opts, session.newLayerId(), name, msg.frame));
}
