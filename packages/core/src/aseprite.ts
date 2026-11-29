import type { Sprite } from './model.js';

// Present in Node >= 11 and every browser; core's lib has no DOM types.
declare const TextEncoder: { new (): { encode(s: string): Uint8Array } };
const enc = new TextEncoder();

/** One chunk: u32 total size, u16 type, then the body written by `fill` (offsets are body-relative). */
function chunk(type: number, bodyLen: number, fill: (dv: DataView, b: Uint8Array) => void): Uint8Array {
  const out = new Uint8Array(6 + bodyLen);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, true);
  dv.setUint16(4, type, true);
  fill(new DataView(out.buffer, 6), out.subarray(6));
  return out;
}

function layerChunk(name: string, visible: boolean, locked: boolean): Uint8Array {
  let n = enc.encode(name);
  // The name length is a u16. 21845 UTF-16 units encode to at most 65535 bytes.
  if (n.length > 65535) n = enc.encode(name.slice(0, 21845));
  return chunk(0x2004, 18 + n.length, (dv, b) => {
    dv.setUint16(0, (visible ? 1 : 0) | (locked ? 0 : 2), true); // bit 1 visible, bit 2 editable
    dv.setUint8(12, 255); // opacity; type, level, size, blend stay 0
    dv.setUint16(16, n.length, true);
    b.set(n, 18);
  });
}

function paletteChunk(colors: string[]): Uint8Array {
  return chunk(0x2019, 20 + colors.length * 6, (dv) => {
    dv.setUint32(0, colors.length, true);
    dv.setUint32(8, colors.length - 1, true);
    colors.forEach((c, i) => {
      const o = 20 + i * 6;
      for (let k = 0; k < 3; k++) dv.setUint8(o + 2 + k, parseInt(c.slice(1 + k * 2, 3 + k * 2), 16));
      dv.setUint8(o + 5, 255);
    });
  });
}

function celChunk(layerIndex: number, w: number, h: number, pixels: Uint8Array): Uint8Array {
  return chunk(0x2005, 20 + pixels.length, (dv, b) => {
    dv.setUint16(0, layerIndex, true);
    dv.setUint8(6, 255); // opacity; position, type (raw) and z stay 0
    dv.setUint16(16, w, true);
    dv.setUint16(18, h, true);
    b.set(pixels, 20);
  });
}

/** Writes the sprite as an indexed-colour .aseprite file (raw cels). Layout: docs/design.md section 8. */
export function toAseprite(sprite: Sprite): Uint8Array {
  const { width, height, palette, layers, frames } = sprite;
  const frameBytes = frames.map((f, fi) => {
    const chunks: Uint8Array[] = [];
    if (fi === 0) {
      layers.forEach((l) => chunks.push(layerChunk(l.name, l.visible, l.locked)));
      chunks.push(paletteChunk(palette.colors));
    }
    layers.forEach((l, li) => {
      const cel = sprite.cels.find((c) => c.layerId === l.id && c.frame === fi);
      if (cel && cel.image.pixels.some((p) => p !== 0)) chunks.push(celChunk(li, cel.image.width, cel.image.height, cel.image.pixels));
    });
    const out = new Uint8Array(16 + chunks.reduce((n, c) => n + c.length, 0));
    const dv = new DataView(out.buffer);
    dv.setUint32(0, out.length, true);
    dv.setUint16(4, 0xf1fa, true);
    dv.setUint16(6, chunks.length < 0xffff ? chunks.length : 0xffff, true);
    dv.setUint16(8, f.duration, true);
    dv.setUint32(12, chunks.length, true);
    let o = 16;
    for (const c of chunks) { out.set(c, o); o += c.length; }
    return out;
  });
  const out = new Uint8Array(128 + frameBytes.reduce((n, f) => n + f.length, 0));
  const dv = new DataView(out.buffer);
  dv.setUint32(0, out.length, true);
  dv.setUint16(4, 0xa5e0, true);
  dv.setUint16(6, frames.length, true);
  dv.setUint16(8, width, true);
  dv.setUint16(10, height, true);
  dv.setUint16(12, 8, true);
  dv.setUint32(14, 1, true);
  dv.setUint16(18, frames[0].duration, true);
  dv.setUint16(32, palette.colors.length, true);
  dv.setUint8(34, 1);
  dv.setUint8(35, 1);
  dv.setUint16(40, 16, true);
  dv.setUint16(42, 16, true);
  let o = 128;
  for (const f of frameBytes) { out.set(f, o); o += f.length; }
  return out;
}
