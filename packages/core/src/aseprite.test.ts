import { describe, expect, test } from 'vitest';
import { createSprite, executeCmd, toAseprite, type Cmd, type Sprite } from './index.js';

interface Read {
  size: number; frames: number; w: number; h: number; depth: number; transparent: number; colors: number;
  layers: { name: string; flags: number }[];
  palette: string[];
  durations: number[];
  frameInfo: { size: number; magic: number; n16: number; n32: number; chunks: number; bytes: number }[];
  cels: { layer: number; frame: number; w: number; h: number; pixels: number[] }[];
  magic: number;
}

/** Test-only reader: walks header, frames and chunks, skipping unknown chunk types. */
function read(b: Uint8Array): Read {
  const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const r: Read = {
    size: dv.getUint32(0, true), magic: dv.getUint16(4, true), frames: dv.getUint16(6, true), w: dv.getUint16(8, true),
    h: dv.getUint16(10, true), depth: dv.getUint16(12, true), transparent: dv.getUint8(28), colors: dv.getUint16(32, true),
    layers: [], palette: [], durations: [], frameInfo: [], cels: [],
  };
  let o = 128;
  for (let f = 0; f < r.frames; f++) {
    const size = dv.getUint32(o, true), n16 = dv.getUint16(o + 6, true), n32 = dv.getUint32(o + 12, true);
    r.durations.push(dv.getUint16(o + 8, true));
    let p = o + 16, chunks = 0;
    while (p < o + size) {
      const cs = dv.getUint32(p, true), type = dv.getUint16(p + 4, true), q = p + 6;
      if (type === 0x2004) {
        const len = dv.getUint16(q + 16, true);
        r.layers.push({ name: new TextDecoder().decode(b.subarray(q + 18, q + 18 + len)), flags: dv.getUint16(q, true) });
      } else if (type === 0x2019) {
        const n = dv.getUint32(q, true);
        for (let i = 0; i < n; i++) {
          const c = q + 20 + i * 6 + 2;
          r.palette.push('#' + [0, 1, 2].map((k) => dv.getUint8(c + k).toString(16).padStart(2, '0')).join(''));
        }
      } else if (type === 0x2005) {
        const w = dv.getUint16(q + 16, true), h = dv.getUint16(q + 18, true);
        r.cels.push({ layer: dv.getUint16(q, true), frame: f, w, h, pixels: Array.from(b.subarray(q + 20, q + 20 + w * h)) });
      }
      p += cs;
      chunks++;
    }
    r.frameInfo.push({ size, magic: dv.getUint16(o + 4, true), n16, n32, chunks, bytes: p - o });
    o += size;
  }
  expect(o).toBe(b.length);
  return r;
}

function sample(): Sprite {
  const s = createSprite(3, 2, ['#000000', '#ff0000', '#00ff00', '#0000ff']);
  const cmds: Cmd[] = [
    { type: 'addLayer', id: 'L2', name: 'Ünï' }, { type: 'addLayer', id: 'L3', name: 'top' },
    { type: 'addFrame', duration: 50, copy: false }, { type: 'addFrame', duration: 70, copy: false },
  ];
  for (const c of cmds) executeCmd(s, c);
  const set = (layer: number, frame: number, vals: number[]) =>
    s.cels.find((c) => c.layerId === s.layers[layer].id && c.frame === frame)!.image.pixels.set(vals);
  set(0, 0, [1, 2, 3, 0, 1, 0]);
  set(1, 1, [0, 0, 2, 2, 0, 3]);
  set(2, 2, [3, 3, 3, 3, 3, 3]);
  s.layers[1].visible = false;
  s.layers[2].locked = true;
  return s;
}

describe('toAseprite', () => {
  test('header and frame headers are consistent', () => {
    const s = sample();
    const bytes = toAseprite(s), r = read(bytes);
    expect(r).toMatchObject({ size: bytes.length, magic: 0xa5e0, frames: 3, w: 3, h: 2, depth: 8, transparent: 0 });
    for (const f of r.frameInfo) {
      expect(f.magic).toBe(0xf1fa);
      expect(f.bytes).toBe(f.size);
      expect(f.n16).toBe(f.chunks);
      expect(f.n32).toBe(f.chunks);
    }
  });

  test('round trip: layers, durations, palette, pixels', () => {
    const s = sample();
    const r = read(toAseprite(s));
    expect(r.layers.map((l) => l.name)).toEqual(['Layer 1', 'Ünï', 'top']);
    expect(r.durations).toEqual([100, 50, 70]);
    expect(r.palette).toEqual(s.palette.colors);
    for (let li = 0; li < 3; li++) for (let f = 0; f < 3; f++) {
      const got = r.cels.find((c) => c.layer === li && c.frame === f);
      const want = s.cels.find((c) => c.layerId === s.layers[li].id && c.frame === f)!.image.pixels;
      expect(got ? got.pixels : new Array(6).fill(0)).toEqual(Array.from(want));
    }
  });

  test('visible and editable bits', () => {
    const r = read(toAseprite(sample()));
    expect(r.layers.map((l) => l.flags & 3)).toEqual([3, 2, 1]);
  });

  test('empty cels are not written; 256 colours', () => {
    const s = createSprite(2, 2, Array.from({ length: 256 }, (_, i) => '#' + i.toString(16).padStart(2, '0').repeat(3)));
    const r = read(toAseprite(s));
    expect(r.cels).toHaveLength(0);
    expect(r.colors).toBe(256);
    expect(r.palette).toHaveLength(256);
  });
});
