import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCel, serializeSprite, type ServerMsg } from '@ahpixeleditor/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import jpeg from 'jpeg-js';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { KeywordLibrary } from './keywords.js';
import { Session } from './session.js';
import { createMcpServer } from './tools.js';
import { startWeb } from './web.js';

async function connect(session = new Session(), keywords?: KeywordLibrary) {
  // never the user's real ~/.ahpixeleditor library, even for tests that do not use keyword tools
  keywords ??= new KeywordLibrary(await mkdtemp(join(tmpdir(), 'ahpe-kw-')));
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(session, undefined, keywords).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
    return { isError: !!r.isError, text: r.content[0]?.text ?? '', content: r.content };
  };
  return { session, call, client };
}
const row = (s: Session, y: number, layer = s.currentLayer().id, frame = 0) => {
  const img = getCel(s.sprite, layer, frame).image;
  return Array.from(img.pixels.subarray(y * img.width, (y + 1) * img.width)).join('');
};

describe('MCP tools', () => {
  test('create_sprite and get_sprite_info', async () => {
    const { call } = await connect();
    expect((await call('create_sprite', { width: 8, height: 4, palette: ['#000000', '#FF0000', '#00ff00'] })).isError).toBe(false);
    const info = JSON.parse((await call('get_sprite_info')).text);
    expect(info).toMatchObject({ width: 8, height: 4, palette: ['#000000', '#ff0000', '#00ff00'], currentLayer: 'L1', currentFrame: 0, historyLength: 0 });
  });

  test('drawing tools change the sprite; each call adds exactly one history entry', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 6, height: 3 });
    const steps: [string, Record<string, unknown>][] = [
      ['rect', { x: 0, y: 0, w: 6, h: 3, index: 1 }],
      ['line', { x1: 1, y1: 1, x2: 4, y2: 1, index: 2 }],
      ['draw_pixels', { points: [{ x: 5, y: 1, index: 3 }] }],
      ['draw_pixel_map', { x: 0, y: 2, rows: ['ab'], legend: { a: 4, b: 5 } }],
      ['fill', { x: 0, y: 0, index: 6 }],
      ['set_palette_color', { index: 6, color: '#123456' }],
      ['set_palette', { colors: ['#000000', '#111111', '#222222', '#333333', '#444444', '#555555', '#666666'] }],
    ];
    for (const [i, [name, args]] of steps.entries()) {
      const r = await call(name, args);
      expect(r.isError, `${name}: ${r.text}`).toBe(false);
      expect(session.history.entries()).toHaveLength(i + 1);
      expect(session.history.entries()[i].tx.author).toBe('ai');
    }
    expect([row(session, 0), row(session, 1), row(session, 2)]).toEqual(['666666', '622223', '451111']);
    expect(session.history.entries().map((e) => e.tx.label)[0]).toBe('rect 0,0 6x3 #1');
  });

  test('layers and frames: add makes current, select by name, drawing targets it', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 2, height: 1 });
    await call('add_layer', { name: 'slime' });
    expect(session.currentLayer()).toMatchObject({ id: 'L2', name: 'slime' });
    await call('draw_pixels', { points: [{ x: 0, y: 0, index: 1 }] });
    expect(row(session, 0, 'L2')).toBe('10');
    expect(row(session, 0, 'L1')).toBe('00');
    await call('select_layer', { layer: 'Layer 1' });
    expect(session.currentLayer().id).toBe('L1');
    await call('add_frame', { copy: true });
    expect(session.currentFrame()).toBe(1);
    await call('draw_pixels', { points: [{ x: 1, y: 0, index: 2 }], layer: 'slime', frame: 0 });
    expect(row(session, 0, 'L2', 0)).toBe('12');
    expect(row(session, 0, 'L2', 1)).toBe('10');
    expect((await call('select_frame', { index: 5 })).isError).toBe(true);
  });

  test('get_pixels returns a char grid and legend', async () => {
    const { call } = await connect();
    await call('create_sprite', { width: 3, height: 2 });
    await call('draw_pixel_map', { x: 0, y: 0, rows: ['a.b', '.a.'], legend: { a: 1, b: 11 } });
    expect(JSON.parse((await call('get_pixels')).text)).toEqual({ layer: 'L1', frame: 0, rows: ['1.b', '.1.'], legend: { 1: 1, b: 11 } });
  });

  test('render_preview returns a valid PNG of the expected size; export_png writes one', async () => {
    const { call } = await connect();
    await call('create_sprite', { width: 4, height: 2 });
    await call('draw_pixels', { points: [{ x: 0, y: 0, index: 1 }] });
    const r = await call('render_preview', { scale: 3 });
    expect(r.content[0]).toMatchObject({ type: 'image', mimeType: 'image/png' });
    const png = PNG.sync.read(Buffer.from(r.content[0].data!, 'base64'));
    expect([png.width, png.height]).toEqual([12, 6]);
    expect(png.data[3]).toBe(255); // drawn pixel opaque
    expect(png.data[(5 * 12 + 11) * 4 + 3]).toBe(0); // transparent corner

    const big = await call('render_preview', { scale: 1000 });
    expect(PNG.sync.read(Buffer.from(big.content[0].data!, 'base64')).width).toBe(1024);

    const path = join(await mkdtemp(join(tmpdir(), 'ahpe-')), 'out.png');
    expect((await call('export_png', { path, scale: 2 })).isError).toBe(false);
    expect(PNG.sync.read(await readFile(path)).width).toBe(8);
  });

  test('undo removes the newest step', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 2, height: 1 });
    await call('draw_pixels', { points: [{ x: 0, y: 0, index: 1 }] });
    expect((await call('undo')).text).toMatch(/undid/);
    expect(row(session, 0)).toBe('00');
    expect(session.history.entries()).toHaveLength(0);
    expect((await call('undo')).text).toBe('nothing to undo');
  });

  test('bad input returns a clear error and changes nothing', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 4, height: 4 });
    const bad: [string, Record<string, unknown>][] = [
      ['draw_pixels', { points: [{ x: 0, y: 0, index: 99 }] }], // index outside 16-colour palette
      ['draw_pixels', { points: [{ x: 0.5, y: 0, index: 1 }] }],
      ['set_palette_color', { index: 1, color: 'red' }],
      ['draw_pixel_map', { x: 0, y: 0, rows: ['ab', 'a'], legend: { a: 1, b: 1 } }],
      ['draw_pixel_map', { x: 0, y: 0, rows: ['a'], legend: { '.': 1 } }],
      ['draw_pixel_map', { x: 0, y: 0, rows: ['z'], legend: { a: 1 } }],
      ['rect', { x: 0, y: 0, w: 0, h: 1, index: 1 }],
      ['fill', { x: 0, y: 0, index: 1, layer: 'nope' }],
      ['export_png', { path: 'out.txt' }],
      ['select_layer', { layer: 'nope' }],
    ];
    for (const [name, args] of bad) {
      const r = await call(name, args);
      expect(r.isError, `${name} ${JSON.stringify(args)}`).toBe(true);
      expect(r.text.length).toBeGreaterThan(0);
    }
    expect(session.history.entries()).toHaveLength(0);
  });

  test('the user selection clips AI drawing and blocks palette changes', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 4, height: 2 });
    const msgs: ServerMsg[] = [];
    session.onMessage((m) => msgs.push(m));
    session.setSelection({ x: -3, y: 1, w: 5, h: 9 }); // clamped to the sprite
    expect(session.selection).toEqual({ x: 0, y: 1, w: 2, h: 1 });
    expect(msgs).toEqual([{ type: 'selection', rect: { x: 0, y: 1, w: 2, h: 1 } }]);
    expect(JSON.parse((await call('get_sprite_info')).text).selection).toEqual({ x: 0, y: 1, w: 2, h: 1 });
    expect((await call('rect', { x: 0, y: 0, w: 4, h: 2, index: 1, filled: true })).text).toMatch(/2 pixels changed, limited to the user's selection/);
    expect([row(session, 0), row(session, 1)]).toEqual(['0000', '1100']);
    expect((await call('set_palette_color', { index: 1, color: '#123456' })).isError).toBe(true);
    expect(session.history.entries()).toHaveLength(1);
    session.setSelection(null);
    await call('rect', { x: 0, y: 0, w: 4, h: 2, index: 2, filled: true });
    expect([row(session, 0), row(session, 1)]).toEqual(['2222', '2222']);
    session.setSelection({ x: 1, y: 1, w: 1, h: 1 });
    await call('create_sprite', { width: 8, height: 8 });
    expect(session.state().selection).toBeNull(); // a new sprite clears it
  });

  test('save and load round-trip the document; bad loads change nothing', async () => {
    const { session, call } = await connect();
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-save-'));
    const path = join(dir, 'a.json');
    await call('create_sprite', { width: 4, height: 2 });
    await call('add_layer', { name: 'top' });
    await call('rect', { x: 0, y: 0, w: 2, h: 2, index: 3, filled: true });
    expect((await call('save', { path })).isError).toBe(false);
    const saved = JSON.stringify(session.state().sprite);

    await call('create_sprite', { width: 8, height: 8 });
    session.setSelection({ x: 0, y: 0, w: 1, h: 1 });
    const msgs: ServerMsg[] = [];
    session.onMessage((m) => msgs.push(m));
    expect((await call('load', { path })).text).toMatch(/loaded .*\(4x2, 2 layers/);
    expect(JSON.stringify(session.state().sprite)).toBe(saved);
    expect(session.history.entries()).toHaveLength(0);
    expect(session.selection).toBeNull();
    expect(msgs.map((m) => m.type)).toEqual(['snapshot']);
    await call('add_layer', { name: 'new' }); // must not reuse the loaded L2
    expect(session.sprite.layers.map((l) => l.id)).toEqual(['L1', 'L2', 'L3']);

    await writeFile(join(dir, 'bad.json'), '{"format":"nope"}');
    expect(await call('load', { path: join(dir, 'bad.json') })).toMatchObject({ isError: true });
    expect(session.sprite.layers).toHaveLength(3);
    expect((await call('save', { path: join(dir, 'missing-dir', 'x.json') })).isError).toBe(true);
    expect((await call('get_sprite_info')).isError).toBe(false); // still running

    await writeFile(join(dir, 'package.json'), '{"name":"x"}');
    expect((await call('save', { path: join(dir, 'package.json') })).text).toMatch(/not an ahpixeleditor save file/);
    expect(await readFile(join(dir, 'package.json'), 'utf8')).toBe('{"name":"x"}');
    expect((await call('save', { path })).isError).toBe(false); // overwriting our own file is fine

    const huge = JSON.parse(await readFile(path, 'utf8'));
    huge.sprite.layers[1].id = huge.sprite.cels.find((c: { layerId: string }) => c.layerId === 'L2').layerId = 'L9007199254740992';
    await writeFile(path, JSON.stringify(huge));
    await call('load', { path });
    expect((await call('add_layer', { name: 'after huge id' })).isError).toBe(false);
  });

  test('paste_sprite: one undo step, AI-area clip, errors change nothing, topmost new layer current', async () => {
    const { session, call } = await connect();
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-paste-'));
    const part = join(dir, 'glasses.json');
    await call('create_sprite', { width: 3, height: 1 });
    await call('rect', { x: 0, y: 0, w: 3, h: 1, index: 2, filled: true });
    await call('rename_layer', { layer: 'L1', name: 'front' });
    await call('save', { path: part });

    await call('create_sprite', { width: 4, height: 4 });
    expect((await call('paste_sprite', { path: part, x: 1, y: 1 })).text).toMatch(/pasted 1 layer\(s\) "front" at 1,1 \(3 pixels changed/);
    expect(session.history.entries()).toHaveLength(1);
    expect(session.currentLayer().name).toBe('front');
    expect(row(session, 1)).toBe('0222');
    await call('undo');
    expect(session.sprite.layers).toHaveLength(1);

    session.setSelection({ x: 0, y: 0, w: 2, h: 4 });
    const palette = [...session.sprite.palette.colors];
    expect((await call('paste_sprite', { path: part, x: 0, y: 2 })).text).toMatch(/2 pixels changed, limited/);
    expect(session.sprite.palette.colors).toEqual(palette);
    const n = session.history.entries().length;
    session.setSelection({ x: 3, y: 0, w: 1, h: 1 }); // the paste lands nowhere inside it
    expect((await call('paste_sprite', { path: part, x: 0, y: 3 })).text).toMatch(/nothing to paste.*selection/);
    expect(session.history.entries()).toHaveLength(n);
    session.setSelection(null);

    // layer, below (by name) and frame through the tool
    await call('add_layer', { name: 'hat' });
    await call('add_frame', {});
    expect((await call('paste_sprite', { path: part, layer: 'front', below: 'hat', frame: 1 })).isError).toBe(false);
    const names = session.sprite.layers.map((l) => l.name);
    expect(names.slice(-2)).toEqual(['front', 'hat']);
    expect(row(session, 0, session.currentLayer().id, 1)).toBe('2220');
    expect((await call('paste_sprite', { path: part, below: 'nope' })).text).toMatch(/^no layer with id or name "nope"/);
    // move_layer: one undo step
    expect((await call('move_layer', { layer: 'hat', index: 0 })).isError).toBe(false);
    expect(session.sprite.layers[0].name).toBe('hat');
    await call('undo');
    expect(session.sprite.layers.at(-1)!.name).toBe('hat');

    await writeFile(join(dir, 'bad.json'), '{"format":"nope"}');
    await call('create_sprite', { width: 2, height: 2, palette: ['#000000', '#ffffff'] });
    const small = JSON.stringify(session.state().sprite);
    for (const path of ['glasses.json', join(dir, 'missing.json'), join(dir, 'bad.json'), part]) {
      expect((await call('paste_sprite', { path })).isError, path).toBe(true); // relative, missing, not a sprite, palette mismatch
    }
    expect((await call('paste_sprite', { path: part })).text).toMatch(/uses colour 2 but this sprite has 2 colours/);
    expect(JSON.stringify(session.state().sprite)).toBe(small);
    expect(session.history.entries()).toHaveLength(0);
  });

  test('set_frame_duration and export_sprite_sheet', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 4, height: 3 });
    await call('add_frame', {});
    await call('add_frame', { duration: 50 });
    expect((await call('set_frame_duration', { index: 0, duration: 300 })).isError).toBe(false);
    expect(session.sprite.frames.map((f) => f.duration)).toEqual([300, 100, 50]);
    expect((await call('set_frame_duration', { index: 3, duration: 10 })).isError).toBe(true);
    const path = join(await mkdtemp(join(tmpdir(), 'ahpe-sheet-')), 's.png');
    expect((await call('export_sprite_sheet', { path, scale: 2 })).text).toMatch(/3 frames .* scale 2/);
    const png = PNG.sync.read(await readFile(path));
    expect([png.width, png.height]).toEqual([24, 6]);
  });

  test('export_aseprite writes a valid file and refuses other extensions', async () => {
    const { call } = await connect();
    await call('create_sprite', { width: 4, height: 3 });
    await call('add_frame', {});
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-ase-'));
    const path = join(dir, 's.aseprite');
    expect((await call('export_aseprite', { path })).isError).toBe(false);
    const b = await readFile(path);
    expect(b.readUInt32LE(0)).toBe(b.length);
    expect(b.readUInt16LE(4)).toBe(0xa5e0);
    expect(b.readUInt16LE(6)).toBe(2);
    expect((await call('export_aseprite', { path: join(dir, 's.json') })).isError).toBe(true);
    expect((await call('export_aseprite', { path: join(dir, 'missing', 's.ase') })).isError).toBe(true);
  });

  test('resize_canvas: undoable, refused while an AI area is set, and a resize clears the area', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 4, height: 4 });
    expect((await call('resize_canvas', { width: 8, height: 2, anchor: 'top-left' })).isError).toBe(false);
    expect([session.sprite.width, session.sprite.height]).toEqual([8, 2]);
    await call('undo');
    expect([session.sprite.width, session.sprite.height]).toEqual([4, 4]);
    session.setSelection({ x: 0, y: 0, w: 2, h: 2 });
    expect((await call('resize_canvas', { width: 6, height: 6 })).isError).toBe(true);
    expect(session.sprite.width).toBe(4);
    const msgs: ServerMsg[] = [];
    session.onMessage((m) => msgs.push(m));
    session.apply('resize', 'user', [{ type: 'resizeCanvas', width: 6, height: 6, x: 1, y: 1 }]);
    expect(session.selection).toBeNull();
    expect(msgs.map((m) => m.type)).toEqual(['tx.applied', 'selection']);
    session.setSelection({ x: 0, y: 0, w: 1, h: 1 });
    session.undo();
    expect(session.state().selection).toBeNull();
  });

  test('revert last AI step is refused after a resize', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 4, height: 4 });
    await call('draw_pixels', { points: [{ x: 1, y: 1, index: 2 }] });
    session.apply('grow', 'user', [{ type: 'resizeCanvas', width: 8, height: 8, x: 2, y: 2 }]);
    expect(() => session.revertLastAi()).toThrow(/resized/);
    expect(row(session, 3)[3]).toBe('2');
  });

  test('sync log keeps at most one full state: undo restarts it', () => {
    const session = new Session();
    const px = (x: number) => [{ type: 'setPixels' as const, layerId: 'L1', frame: 0, points: [{ x, y: 0, index: 1 }] }];
    for (const x of [0, 1, 2]) session.apply('p', 'user', px(x));
    const v = session.version;
    expect(session.messagesSince(v - 2)!.map((m) => m.type)).toEqual(['tx.applied', 'tx.applied']);
    session.undo();
    expect(session.messagesSince(v)!.map((m) => m.type)).toEqual(['tx.undone']);
    expect(session.messagesSince(v - 1)).toBeNull(); // behind the full state: the client gets a snapshot
    session.apply('p', 'user', px(3));
    expect(session.messagesSince(v)!.map((m) => m.type)).toEqual(['tx.undone', 'tx.applied']);
  });

  test('delete_layer: undoable, refused for the only layer and while an AI area is set', async () => {
    const { session, call } = await connect();
    expect((await call('delete_layer', { layer: 'Layer 1' })).isError).toBe(true); // the only layer
    await call('add_layer', { name: 'top' });
    session.setSelection({ x: 0, y: 0, w: 1, h: 1 });
    expect((await call('delete_layer', { layer: 'top' })).isError).toBe(true);
    session.setSelection(null);
    expect((await call('delete_layer', { layer: 'top' })).text).toMatch(/delete layer top/);
    expect(session.sprite.layers.map((l) => l.name)).toEqual(['Layer 1']);
    expect(session.currentLayer().id).toBe('L1'); // the AI's current layer falls back
    await call('undo');
    expect(session.sprite.layers.map((l) => l.name)).toEqual(['Layer 1', 'top']);
  });

  test('rename_layer renames by id or name, undoably', async () => {
    const { session, call } = await connect();
    expect((await call('rename_layer', { layer: 'Layer 1', name: 'body' })).isError).toBe(false);
    expect(session.sprite.layers[0].name).toBe('body');
    await call('undo');
    expect(session.sprite.layers[0].name).toBe('Layer 1');
    expect((await call('rename_layer', { layer: 'nope', name: 'x' })).isError).toBe(true);
  });

  test('import_pixel_art recreates an upscaled sprite as a new sprite; other images are refused', async () => {
    const { session, call } = await connect();
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-pix-'));
    // 10x6 art (red block in a black outline) at 4 image pixels per art pixel, on white
    const art = (x: number, y: number) => (x < 1 || y < 1 || x > 8 || y > 4 ? null : x === 1 || y === 1 || x === 8 || y === 4 ? [0, 0, 0] : [220, 30, 40]);
    const png = new PNG({ width: 40, height: 24 });
    for (let y = 0; y < 24; y++) for (let x = 0; x < 40; x++) png.data.set([...(art(x >> 2, y >> 2) ?? [255, 255, 255]), 255], (y * 40 + x) * 4);
    await writeFile(join(dir, 'hero.png'), PNG.sync.write(png));
    session.apply('x', 'user', [{ type: 'setPixels', layerId: 'L1', frame: 0, points: [{ x: 0, y: 0, index: 1 }] }]);
    const r = await call('import_pixel_art', { path: join(dir, 'hero.png') });
    expect(r.text).toMatch(/grid 4 px .* 8x4 sprite with 2 colours/);
    expect([session.sprite.width, session.sprite.height, session.sprite.layers[0].name]).toEqual([8, 4, 'hero']);
    expect(session.history.entries()).toHaveLength(0);
    expect(row(session, 0)).toBe('11111111'); // the outline (20 pixels) is the most used colour, so index 1
    const noise = new PNG({ width: 64, height: 64 });
    for (let i = 0; i < 64 * 64; i++) noise.data.set([(i * 37) % 256, (i * 91) % 256, (i * 13) % 256, 255], i * 4);
    await writeFile(join(dir, 'noise.png'), PNG.sync.write(noise));
    expect((await call('import_pixel_art', { path: join(dir, 'noise.png') })).text).toMatch(/no pixel grid found.*approximate/);
    await call('import_pixel_art', { path: join(dir, 'hero.png') });
    await writeFile(join(dir, 'fake.jpg'), 'not an image');
    expect((await call('import_pixel_art', { path: join(dir, 'fake.jpg') })).text).toMatch(/not a PNG or JPEG/);
    const jpg = jpeg.encode({ width: 40, height: 24, data: png.data }, 95);
    await writeFile(join(dir, 'hero.jpg'), jpg.data);
    expect((await call('import_pixel_art', { path: join(dir, 'hero.jpg') })).text).toMatch(/8x4 sprite/);
    expect(session.sprite.width).toBe(8); // failed imports changed nothing
  });

  test('import_pixel_art reports an uneven grid', async () => {
    const { call } = await connect();
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-pix-'));
    const w = [6, 9, 7, 8, 9, 6, 6, 9, 8, 7, 9, 9, 6, 7, 8, 6];
    const edges = w.reduce<number[]>((a, v) => [...a, a[a.length - 1] + v], [0]);
    const cell = (p: number) => edges.findIndex((e, i) => p < edges[i + 1] && p >= e);
    const size = edges[16];
    const png = new PNG({ width: size, height: size });
    for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) png.data.set((cell(x) + cell(y)) % 2 ? [20, 40, 220, 255] : [220, 30, 40, 255], (y * size + x) * 4);
    await writeFile(join(dir, 'uneven.png'), PNG.sync.write(png));
    expect((await call('import_pixel_art', { path: join(dir, 'uneven.png') })).text).toMatch(/uneven grid.*16x16 sprite with 2 colours/);
  });

  test('import_pixel_art with cleanup clears a grey halo and reports the counts', async () => {
    const { session, call } = await connect();
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-pix-'));
    // the same outlined red block on a transparent background, plus one light grey halo pixel right of the outline
    const art = (x: number, y: number) => (x === 9 && y === 2 ? [190, 190, 194]
      : x < 1 || y < 1 || x > 8 || y > 4 ? null : x === 1 || y === 1 || x === 8 || y === 4 ? [0, 0, 0] : [220, 30, 40]);
    const png = new PNG({ width: 44, height: 24 });
    for (let y = 0; y < 24; y++) for (let x = 0; x < 44; x++) {
      const c = art(x >> 2, y >> 2);
      png.data.set(c ? [...c, 255] : [0, 0, 0, 0], (y * 44 + x) * 4);
    }
    await writeFile(join(dir, 'halo.png'), PNG.sync.write(png));
    expect((await call('import_pixel_art', { path: join(dir, 'halo.png') })).text).toMatch(/9x4 sprite/);
    const r = await call('import_pixel_art', { path: join(dir, 'halo.png'), cleanup: true });
    expect(r.text).toMatch(/8x4 sprite.*cleanup: 1 halo and 0 lone pixels cleared, 0 odd pixels recoloured/);
    expect(session.sprite.width).toBe(8);
  });

  test('the pixel_art_from_image prompt is listed and fills in the image and style; import errors point to it', async () => {
    const { call, client } = await connect();
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toContain('pixel_art_from_image');
    const p = await client.getPrompt({ name: 'pixel_art_from_image', arguments: { image: 'C:/art/hero.png', style: '8-bit, 16x16, 4 colours' } });
    const t = (p.messages[0].content as { text: string }).text;
    expect(t).toContain('C:/art/hero.png');
    expect(t).toContain('8-bit, 16x16, 4 colours');
    expect(t).toMatch(/import_pixel_art/);
    const r = await call('import_pixel_art', { path: 'C:/no/such/file.png' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/import failed: .*pixel_art_from_image/);
  });

  test('the pixel_art_from_idea prompt fills in the idea and optional wishes', async () => {
    const { client } = await connect();
    expect((await client.listPrompts()).prompts.map((p) => p.name)).toContain('pixel_art_from_idea');
    const text = async (args: Record<string, string>) =>
      ((await client.getPrompt({ name: 'pixel_art_from_idea', arguments: args })).messages[0].content as { text: string }).text;
    const t = await text({ idea: 'farm with tiny house', style: 'night, 64x64' });
    expect(t).toContain('farm with tiny house');
    expect(t).toContain('night, 64x64');
    expect(t).toMatch(/create_sprite/);
    expect(await text({ idea: 'castle' })).toMatch(/No other wishes/);
    expect(await text({ idea: 'castle' })).not.toMatch(/Reference image/);
    expect(await text({ idea: 'castle' })).toMatch(/Prompts for an image model/);
    expect(t).toMatch(/Stable Diffusion and SDXL.*first 75/s);
    expect(t).toMatch(/import_pixel_art\s+\(cleanup true\)/);
    expect(await text({ idea: 'girl in a bali outfit' })).toMatch(/link each keyword/);
    expect(await text({ idea: 'knight', reference: 'C:/ref/chibi.png' })).toMatch(/Reference image: C:\/ref\/chibi\.png/);
  });

  test('drawing on a locked layer is an MCP error', async () => {
    const { session, call } = await connect();
    session.apply('lock', 'user', [{ type: 'setLayerProps', layerId: 'L1', locked: true }]);
    const r = await call('fill', { x: 0, y: 0, index: 1 });
    expect(r).toMatchObject({ isError: true });
    expect(r.text).toMatch(/locked/);
  });
});

// ---- WebSocket / HTTP

const servers: Server[] = [];
const sockets: WebSocket[] = [];
afterEach(async () => {
  sockets.splice(0).forEach((s) => s.terminate());
  await Promise.all(servers.splice(0).map((s) => new Promise((r) => { s.closeAllConnections(); s.close(r); })));
});
let nextPort = 17800 + Math.floor(Math.random() * 1000);

async function web(session = new Session(), keywords?: KeywordLibrary) {
  const editorDir = await mkdtemp(join(tmpdir(), 'ahpe-editor-'));
  await writeFile(join(editorDir, 'index.html'), '<h1>editor</h1>');
  const port = nextPort++;
  servers.push(await startWeb(session, { port, editorDir, keywords }));
  return { session, port };
}

/** Opens a socket and collects every message; next() waits for the next unread one. */
function client(port: number, origin: string | null = `http://localhost:${port}`) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}`, origin ? { origin } : {});
  sockets.push(ws);
  const msgs: ServerMsg[] = [];
  let read = 0;
  let wake: (() => void) | null = null;
  ws.on('message', (d) => { msgs.push(JSON.parse(String(d))); wake?.(); });
  const next = async (): Promise<ServerMsg> => {
    while (read >= msgs.length) await new Promise<void>((r) => (wake = r));
    return msgs[read++];
  };
  const open = new Promise<void>((resolve, reject) => { ws.on('open', () => resolve()); ws.on('error', reject); ws.on('unexpected-response', (_, res) => reject(new Error(`HTTP ${res.statusCode}`))); });
  const send = (m: unknown) => ws.send(JSON.stringify(m));
  return { ws, next, open, send };
}

describe('WebSocket and HTTP', () => {
  test('client gets a snapshot, then each change with increasing versions', async () => {
    const session = new Session();
    const { port } = await web(session);
    const { call } = await connect(session);
    const c = client(port);
    await c.open;
    const snap = await c.next();
    expect(snap.type).toBe('snapshot');
    const v0 = snap.type === 'snapshot' ? snap.state.version : -1;

    await call('rect', { x: 0, y: 0, w: 4, h: 4, index: 3, filled: true });
    const applied = await c.next();
    expect(applied).toMatchObject({ type: 'tx.applied', version: v0 + 1, tx: { author: 'ai', label: 'rect 0,0 4x4 #3 filled' } });

    c.send({ type: 'tx.submit', label: 'stroke', author: 'ai', cmds: [{ type: 'setPixels', layerId: 'L1', frame: 0, points: [{ x: 1, y: 1, index: 5 }] }] });
    expect(await c.next()).toMatchObject({ type: 'tx.applied', version: v0 + 2, tx: { author: 'user', label: 'stroke' } });

    c.send({ type: 'revert.lastAi' });
    expect(await c.next()).toMatchObject({ type: 'tx.applied', version: v0 + 3, tx: { author: 'user' } });
    expect(row(session, 1)).toBe('0500' + '000000000000');

    c.send({ type: 'undo' });
    const undone = await c.next();
    expect(undone).toMatchObject({ type: 'tx.undone', state: { version: v0 + 4, canRedo: true } });
    c.send({ type: 'redo' });
    expect(await c.next()).toMatchObject({ type: 'tx.redone', state: { version: v0 + 5 } });

    await call('create_sprite', { width: 2, height: 2 });
    expect(await c.next()).toMatchObject({ type: 'snapshot', state: { version: v0 + 6, history: [] } });
  });

  test('select: valid rects reach every editor, bad ones are errors and change nothing', async () => {
    const { session, port } = await web();
    const a = client(port), b = client(port);
    await Promise.all([a.open, b.open]);
    await a.next(); await b.next(); // snapshots
    a.send({ type: 'select', rect: { x: 1, y: 2, w: 3, h: 4 } });
    for (const c of [a, b]) expect(await c.next()).toEqual({ type: 'selection', rect: { x: 1, y: 2, w: 3, h: 4 } });
    for (const rect of [{ x: 0.5, y: 0, w: 1, h: 1 }, 'x']) {
      a.send({ type: 'select', rect });
      expect((await a.next()).type).toBe('error');
    }
    expect(session.selection).toEqual({ x: 1, y: 2, w: 3, h: 4 });
  });

  test('load over WebSocket replaces the sprite and sends a snapshot; bad text is an error', async () => {
    const { session, port } = await web();
    const c = client(port);
    await c.open;
    await c.next();
    const other = new Session();
    other.createSprite(5, 3);
    c.send({ type: 'load', text: serializeSprite(other.sprite) });
    expect(await c.next()).toMatchObject({ type: 'snapshot', state: { sprite: { width: 5, height: 3 }, history: [] } });
    c.send({ type: 'load', text: 'garbage' });
    expect(await c.next()).toMatchObject({ type: 'error' });
    expect(session.sprite.width).toBe(5);
  });

  test('bad submits return error; addLayer ids are overwritten by the server', async () => {
    const session = new Session();
    const { port } = await web(session);
    const c = client(port);
    await c.open;
    await c.next();
    c.send({ type: 'tx.submit', label: 'x', cmds: [{ type: 'setPixels', layerId: 'L1', frame: 0, points: [{ x: 0, y: 0, index: 999 }] }] });
    expect((await c.next()).type).toBe('error');
    c.ws.send('not json');
    expect((await c.next()).type).toBe('error');
    c.send({ type: 'tx.submit', label: 'layer', cmds: [{ type: 'addLayer', id: 'L1', name: 'mine' }] });
    expect(await c.next()).toMatchObject({ type: 'tx.applied', tx: { cmds: [{ type: 'addLayer', id: 'L2' }] } });
    expect(session.sprite.layers.map((l) => l.id)).toEqual(['L1', 'L2']);
  });

  test('lock: AI call waits for unlock, returns "busy" on timeout, released on disconnect', async () => {
    const session = new Session(200);
    const { port } = await web(session);
    const { call } = await connect(session);
    const c = client(port);
    await c.open;
    await c.next();

    c.send({ type: 'lock' });
    await new Promise((r) => setTimeout(r, 20));
    const t0 = Date.now();
    const busy = await call('fill', { x: 0, y: 0, index: 1 });
    expect(busy).toMatchObject({ isError: true, text: 'busy' });
    expect(Date.now() - t0).toBeGreaterThanOrEqual(180);
    expect(session.history.entries()).toHaveLength(0);
    expect((await call('get_sprite_info')).isError).toBe(false); // reads never wait

    const pending = call('fill', { x: 0, y: 0, index: 1 });
    setTimeout(() => c.send({ type: 'unlock' }), 50);
    expect((await pending).isError).toBe(false);

    const other = client(port);
    await other.open;
    await other.next();
    c.send({ type: 'lock' });
    await new Promise((r) => setTimeout(r, 20));
    other.send({ type: 'lock' });
    expect((await other.next()).type).toBe('lock.denied');

    expect((await call('create_sprite', { width: 2, height: 2 })).text).toBe('busy');
    expect((await call('undo')).text).toBe('busy');

    c.ws.close();
    await new Promise((r) => setTimeout(r, 50));
    expect((await call('fill', { x: 0, y: 0, index: 2 })).isError).toBe(false);
  });

  test('default lock timeout is 5 s', () => {
    expect(new Session().lockTimeoutMs).toBe(5000);
  });

  test('a second server on a taken port fails with a clear message', async () => {
    const { port } = await web();
    await expect(startWeb(new Session(), { port, editorDir: tmpdir() })).rejects.toThrow(/another session is already running/);
  });

  test('GET / serves index.html; path traversal is refused', async () => {
    const { port } = await web();
    const r = await fetch(`http://127.0.0.1:${port}/`);
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/text\/html/);
    expect(await r.text()).toBe('<h1>editor</h1>');
    expect((await fetch(`http://127.0.0.1:${port}/..%2f..%2fpackage.json`)).status).toBe(403);
    // Backslash is a separator only on Windows; elsewhere it is part of a (missing) file name.
    expect((await fetch(`http://127.0.0.1:${port}/..%5c..%5cpackage.json`)).status).toBe(process.platform === 'win32' ? 403 : 404);
  });

  test('malformed URL and malformed WS frame do not crash the server', async () => {
    const { port } = await web();
    expect((await fetch(`http://127.0.0.1:${port}/%E0%A4%A`)).status).toBe(400);
    const c = client(port);
    await c.open;
    await c.next();
    const closed = new Promise((r) => c.ws.on('close', r));
    // Masked frame with reserved opcode 3: a protocol violation.
    (c.ws as unknown as { _socket: { write(b: Buffer): void } })._socket.write(Buffer.from([0x83, 0x80, 0, 0, 0, 0]));
    await closed;
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);
  });

  test('later commands in a submit follow the server-assigned addLayer id', async () => {
    const session = new Session();
    const { port } = await web(session);
    const c = client(port);
    await c.open;
    await c.next();
    c.send({ type: 'tx.submit', label: 'new layer + dot', cmds: [
      { type: 'addLayer', id: 'L1', name: 'mine' },
      { type: 'setPixels', layerId: 'L1', frame: 0, points: [{ x: 0, y: 0, index: 1 }] },
    ] });
    expect((await c.next()).type).toBe('tx.applied');
    expect(row(session, 0, 'L2')[0]).toBe('1');
    expect(row(session, 0, 'L1')[0]).toBe('0');
  });

  test('WS upgrade with a foreign or missing Origin is rejected; localhost:7777-style origin accepted', async () => {
    const { port } = await web();
    await expect(client(port, 'http://evil.example').open).rejects.toThrow();
    await expect(client(port, null).open).rejects.toThrow();
    await expect(client(port, `http://127.0.0.1:${port}`).open).resolves.toBeUndefined();
    await expect(client(port, `http://localhost:${port}`).open).resolves.toBeUndefined();
  });
});

// Needs the built server (npm run build; CI builds before testing).
const built = new URL('../dist/index.js', import.meta.url);
test.skipIf(!existsSync(built))('the process exits when the MCP client closes stdin', async () => {
  const child = spawn(process.execPath, [fileURLToPath(built)], {
    env: { ...process.env, AHPIXELEDITOR_PORT: String(nextPort++) },
    stdio: ['pipe', 'ignore', 'pipe'],
  });
  try {
    let log = '';
    // Wait until it is up (or fails to start), then hang up the way an MCP client does.
    await new Promise<void>((resolve, reject) => {
      child.stderr!.on('data', (d) => { log += d; if (log.includes('MCP on stdio')) resolve(); });
      child.on('exit', () => reject(new Error(`server exited during startup: ${log}`)));
    });
    child.stdin!.end();
    const code = await new Promise<number | null>((resolve) => {
      const timer = setTimeout(() => resolve(-1), 5000);
      child.on('exit', (c) => { clearTimeout(timer); resolve(c); });
    });
    expect(code).toBe(0);
  } finally {
    if (child.exitCode === null) child.kill();
  }
}, 15_000);

describe('MCP App', () => {
  async function appClient(ui: boolean) {
    const dir = await mkdtemp(join(tmpdir(), 'ahp-editor-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="a.css" media="print"><noscript><link rel="stylesheet" href="a.css"></noscript></head><body><script src="m.js" type="module"></script></body></html>');
    await writeFile(join(dir, 'a.css'), 'body{color:red}');
    await writeFile(join(dir, 'm.js'), 'const s = "</script>$&";');
    const session = new Session();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer(session, dir, new KeywordLibrary(await mkdtemp(join(tmpdir(), 'ahpe-kw-')))).connect(a);
    const client = new Client({ name: 'test', version: '0' }, { capabilities: ui ? { extensions: { 'io.modelcontextprotocol/ui': { mimeTypes: ['text/html;profile=mcp-app'] } } } as never : {} });
    await client.connect(b);
    await new Promise((r) => setTimeout(r, 20)); // the server handles `initialized` after connect resolves
    const sync = async (since: number, msgs: unknown[] = []) => {
      const r = await client.callTool({ name: 'editor_sync', arguments: { since, msgs } }) as { structuredContent: { msgs: ServerMsg[] } };
      return r.structuredContent.msgs;
    };
    return { session, client, sync };
  }

  test('without the UI capability nothing is listed or callable', async () => {
    const { client } = await appClient(false);
    const names = (await client.listTools()).tools.map((t) => t.name);
    expect(names).not.toContain('open_editor');
    expect(names).not.toContain('editor_sync');
    expect((await client.listResources()).resources).toHaveLength(0);
    expect(await client.callTool({ name: 'editor_sync', arguments: { since: 0, msgs: [] } }).then((r) => r.isError, () => true)).toBe(true);
    await expect(client.readResource({ uri: 'ui://ahpixeleditor/editor' })).rejects.toThrow();
  });

  test('with it the tools and a self-contained resource are available', async () => {
    const { client } = await appClient(true);
    const tools = (await client.listTools()).tools;
    expect(tools.find((t) => t.name === 'open_editor')?._meta).toMatchObject({ ui: { resourceUri: 'ui://ahpixeleditor/editor' } });
    expect(tools.find((t) => t.name === 'editor_sync')?._meta).toMatchObject({ ui: { visibility: ['app'] } });
    expect((await client.listResources()).resources.map((r) => r.uri)).toEqual(['ui://ahpixeleditor/editor']);
    const c = (await client.readResource({ uri: 'ui://ahpixeleditor/editor' })).contents[0] as { mimeType: string; text: string };
    expect(c.mimeType).toBe('text/html;profile=mcp-app');
    expect(c.text).toMatch(/^<!doctype html><html><head><script>window.ahpixeleditorApp = true<\/script>/);
    expect(c.text).toContain('<style>body{color:red}</style>');
    expect(c.text).toContain('const s = "<\\/script>$&";'); // inlined verbatim, script end escaped
    expect(c.text).not.toMatch(/\b(src|href)=/);
  });

  test('editor_sync: snapshot when since is unknown, only newer messages otherwise', async () => {
    const { session, sync } = await appClient(true);
    // A fresh server (version 0, never reset): the editor's first poll (since -1) still gets the sprite.
    expect(await sync(-1)).toMatchObject([{ type: 'snapshot', state: { version: 0, sprite: { width: 16 } } }, { type: 'selection' }]);
    const rect = { type: 'rect', layerId: 'L1', frame: 0, x: 0, y: 0, w: 2, h: 2, index: 1, filled: true };
    session.apply('a', 'ai', [rect]);
    session.apply('b', 'ai', [{ ...rect, index: 2 }]);
    expect((await sync(-1)).map((m) => m.type)).toEqual(['snapshot', 'selection']);
    expect((await sync(99)).map((m) => m.type)).toEqual(['snapshot', 'selection']);
    const m = await sync(1);
    expect(m.map((x) => x.type)).toEqual(['tx.applied', 'selection']);
    expect((m[0] as { tx: { label: string } }).tx.label).toBe('b');
    expect((await sync(2)).map((x) => x.type)).toEqual(['selection']);
    for (let i = 0; i < 205; i++) session.apply('c', 'ai', [rect]);
    expect((await sync(1))[0].type).toBe('snapshot'); // older than the 200-entry log
    expect((await sync(session.version - 3)).filter((x) => x.type === 'tx.applied')).toHaveLength(3);
  });

  test('editor_sync runs messages like the WebSocket: one user step, bad input is an error msg', async () => {
    const { session, sync } = await appClient(true);
    const cmd = { type: 'rect', layerId: 'L1', frame: 0, x: 0, y: 0, w: 2, h: 2, index: 1, filled: true };
    const r = await sync(0, [{ type: 'tx.submit', label: 'stroke', cmds: [cmd] }]);
    expect(session.history.entries().map((e) => e.tx.author)).toEqual(['user']);
    expect(r.map((x) => x.type)).toEqual(['tx.applied', 'selection']);
    const bad = await sync(1, [{ type: 'tx.submit', label: 'x', cmds: [{ ...cmd, layerId: 'nope' }] }, { type: 'bogus' }, { type: 'lock' }, { type: 'undo' }]);
    expect(bad.filter((x) => x.type === 'error')).toHaveLength(3);
    expect(session.history.entries()).toHaveLength(0); // the final undo worked
    expect(bad.map((x) => x.type)).toContain('tx.undone');
  });

  test('editor_sync runs Library tab messages too', async () => {
    const { session, sync } = await appClient(true);
    const r = await sync(0, [{ type: 'library.link', keyword: 'cat', description: 'grey cat' }, { type: 'library.rename', keyword: 'nope', to: 'x' }]);
    expect(r[0]).toEqual({ type: 'library', entries: [{ keyword: 'cat', description: 'grey cat', sprite: false, image: false }] });
    expect(r[1]).toEqual({ type: 'error', message: 'no saved keyword "nope"' });
    expect(session.history.entries()).toHaveLength(0);
  });
});

describe('keyword library', () => {
  const setup = async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-kw-'));
    const c = await connect(new Session(), new KeywordLibrary(dir));
    const png = join(dir, 'ref.png'); // a source image next to the library files
    await writeFile(png, PNG.sync.write(new PNG({ width: 2, height: 2 })));
    return { ...c, dir, png, store: join(dir, 'keywords.json') };
  };

  test('link, list, update, unlink; never touches the sprite or history', async () => {
    const { session, call, store } = await setup();
    const sprite = session.sprite;
    expect((await call('list_keywords')).text).toBe('the keyword library is empty');
    expect((await call('link_keyword', { keyword: '  Bali  Outfit (Resort) ', description: 'crochet top, sarong' })).text).toBe('ok: saved "bali outfit (resort)" (new)');
    expect((await call('link_keyword', { keyword: 'bali outfit (resort)', description: 'crochet top, sarong, rattan bag' })).text).toBe('ok: saved "bali outfit (resort)" (updated)');
    await call('link_keyword', { keyword: 'hair', description: 'short' });
    expect(JSON.parse((await call('list_keywords', { query: 'girl in a bali outfit' })).text)).toEqual([{ keyword: 'bali outfit (resort)', description: 'crochet top, sarong, rattan bag' }]);
    const none = await call('list_keywords', { query: 'castle' });
    expect(none.text).toBe('no saved keywords match "castle"');
    expect(none.isError).toBe(false);
    expect(JSON.parse((await call('list_keywords')).text)).toHaveLength(2);
    expect((await call('unlink_keyword', { keyword: 'HAIR' })).text).toBe('ok: removed "hair"');
    const gone = await call('unlink_keyword', { keyword: 'hair' });
    expect(gone.isError).toBe(true);
    expect(gone.text).toMatch(/no saved keyword "hair".*list_keywords/);
    expect(JSON.parse(await readFile(store, 'utf8')).links).toHaveLength(1);
    expect(session.history.entries()).toHaveLength(0);
    expect(session.sprite).toBe(sprite);
  });

  test('more than 50 matches are cut with a hint', async () => {
    const { store, call } = await setup();
    const links = Array.from({ length: 52 }, (_, i) => ({ keyword: `k${String(i).padStart(2, '0')}`, description: 'd' }));
    await writeFile(store, JSON.stringify({ format: 'ahpixeleditor-keywords', version: 1, links }));
    const t = (await call('list_keywords')).text;
    expect(t).toMatch(/\n\(2 more; use a narrower query\)$/);
    expect(JSON.parse(t.slice(0, t.lastIndexOf('\n')))).toHaveLength(50);
  });

  test('the image is copied under a generated name; kept on update; replaced and removed with the link', async () => {
    const { call, dir, png } = await setup();
    const r = await call('link_keyword', { keyword: 'bali', description: 'lace', image: png });
    const first = / image (.+)$/.exec(r.text)![1];
    expect(first).toMatch(/images[\\/][0-9a-f-]{36}\.png$/);
    expect(first.startsWith(dir)).toBe(true);
    await rm(png);
    expect(JSON.parse((await call('list_keywords')).text)[0].image).toBe(first); // original gone, copy stays
    expect((await call('link_keyword', { keyword: 'bali', description: 'lace and sash' })).text).toContain(first); // kept
    const jpg = join(dir, 'b.jpg');
    await writeFile(jpg, jpeg.encode({ data: Buffer.alloc(16), width: 2, height: 2 }, 80).data);
    const second = / image (.+)$/.exec((await call('link_keyword', { keyword: 'bali', description: 'x', image: jpg })).text)![1];
    expect(second).toMatch(/\.jpg$/);
    expect(existsSync(first)).toBe(false);
    expect(existsSync(second)).toBe(true);
    await call('unlink_keyword', { keyword: 'bali' });
    expect(await readdir(join(dir, 'images'))).toEqual([]);
  });

  test('bad input is an error and leaves the library unchanged', async () => {
    const { call, dir, png, store } = await setup();
    const gif = join(dir, 'a.gif'), fake = join(dir, 'fake.png'), big = join(dir, 'big.png');
    await writeFile(gif, 'GIF89a');
    await writeFile(fake, 'just text');
    await writeFile(big, Buffer.concat([PNG.sync.write(new PNG({ width: 1, height: 1 })), Buffer.alloc(10 * 1024 * 1024)]));
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ keyword: 'a', description: 'd', image: 'ref.png' }, /absolute/],
      [{ keyword: 'a', description: 'd', image: gif }, /\.png or \.jpg/],
      [{ keyword: 'a', description: 'd', image: fake }, /not a PNG or JPEG/],
      [{ keyword: 'a', description: 'd', image: big }, /larger than 10 MB/],
      [{ keyword: 'a', description: 'd', image: join(dir, 'missing.png') }, /not a file/],
      [{ keyword: 'a'.repeat(81), description: 'd' }, /1\.\.80/],
      [{ keyword: ' ', description: 'd' }, /1\.\.80/],
      [{ keyword: 'a\u0001b', description: 'd' }, /control/],
      [{ keyword: 'a', description: '   ' }, /description/],
    ];
    for (const [args, re] of cases) {
      const r = await call('link_keyword', args);
      expect(r.isError, JSON.stringify(args).slice(0, 80)).toBe(true);
      expect(r.text).toMatch(re);
    }
    expect(existsSync(store)).toBe(false);
    expect(existsSync(join(dir, 'images'))).toBe(false);
    expect((await call('link_keyword', { keyword: 'ok', description: 'd', image: png })).isError).toBe(false);
  });

  test('the 501st link is refused, but an existing one can still be updated', async () => {
    const { call, dir, store } = await setup();
    const links = Array.from({ length: 500 }, (_, i) => ({ keyword: `k${i}`, description: 'd' }));
    const seed = JSON.stringify({ format: 'ahpixeleditor-keywords', version: 1, links });
    await writeFile(store, seed);
    const r = await call('link_keyword', { keyword: 'one more', description: 'd' });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/full \(500 links\)/);
    expect(await readFile(store, 'utf8')).toBe(seed);
    expect((await call('link_keyword', { keyword: 'k7', description: 'new' })).text).toMatch(/updated/);
    expect(existsSync(join(dir, 'images'))).toBe(false);
  });

  test('sprite links: saved, listed, replaced with the link; built-in precedence and unlink messages', async () => {
    const built = await mkdtemp(join(tmpdir(), 'ahpe-kw-'));
    const name = '00000000-0000-0000-0000-000000000001.json';
    await mkdir(join(built, 'sprites'));
    await writeFile(join(built, 'sprites', name), serializeSprite(new Session().sprite));
    await writeFile(join(built, 'keywords.json'), JSON.stringify({ format: 'ahpixeleditor-keywords', version: 1, links: [{ keyword: 'slime', description: 'built-in blob', sprite: name }] }));
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-kw-'));
    const { call } = await connect(new Session(), new KeywordLibrary(dir, built));
    const saved = join(dir, 'mine.json');
    await writeFile(saved, serializeSprite(new Session().sprite));

    const listed = JSON.parse((await call('list_keywords', { query: 'slime' })).text);
    expect(listed).toEqual([{ keyword: 'slime', description: 'built-in blob', sprite: join(built, 'sprites', name), builtin: true }]);
    const gone = await call('unlink_keyword', { keyword: 'slime' });
    expect(gone.isError).toBe(true);
    expect(gone.text).toBe('"slime" is built in and cannot be removed; link_keyword with the same keyword replaces it with your own');

    const r = await call('link_keyword', { keyword: 'slime', description: 'mine', sprite: saved });
    expect(r.text).toMatch(/^ok: saved "slime" \(new\), sprite .*sprites[\\/][0-9a-f-]{36}\.json$/);
    const mine = JSON.parse((await call('list_keywords', { query: 'slime' })).text);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ description: 'mine' });
    expect(mine[0].builtin).toBeUndefined();
    expect((await call('unlink_keyword', { keyword: 'slime' })).text).toBe('ok: removed "slime"; the built-in link is used again');
    expect((await call('list_keywords', { query: 'slime' })).text).toContain('built-in blob');

    const bad = await call('link_keyword', { keyword: 'x', description: 'd', sprite: 'rel.json' });
    expect(bad.isError).toBe(true);
    expect(bad.text).toMatch(/sprite path must be absolute/);
  });

  test('Library tab over the WebSocket: link, list, get, rename, unlink; never the document', async () => {
    const session = new Session(), kw = new KeywordLibrary(await mkdtemp(join(tmpdir(), 'ahpe-kw-')));
    const { port } = await web(session, kw);
    const c = client(port);
    await c.open;
    await c.next(); // snapshot
    const text = serializeSprite(new Session().sprite);
    c.send({ type: 'library.link', keyword: 'Cat', description: 'grey cat', sprite: text });
    expect(await c.next()).toEqual({ type: 'library', entries: [{ keyword: 'cat', description: 'grey cat', sprite: true, image: false }] });
    c.send({ type: 'library.get', keyword: 'cat' });
    expect(await c.next()).toEqual({ type: 'library.item', keyword: 'cat', sprite: text });
    c.send({ type: 'library.rename', keyword: 'cat', to: 'kitty' });
    expect(await c.next()).toMatchObject({ type: 'library', entries: [{ keyword: 'kitty' }] });
    c.send({ type: 'library.link', keyword: 'kitty', description: 'black cat' }); // edit keeps the sprite
    expect(await c.next()).toMatchObject({ type: 'library', entries: [{ keyword: 'kitty', description: 'black cat', sprite: true }] });
    c.send({ type: 'library.link', keyword: 'x', description: 'd', sprite: '{}' });
    expect(await c.next()).toMatchObject({ type: 'error', message: /^sprite: / });
    c.send({ type: 'library.enable', keyword: 'kitty', enabled: false });
    expect(await c.next()).toMatchObject({ type: 'library', entries: [{ keyword: 'kitty', disabled: true }] });
    c.send({ type: 'library.enable', keyword: 'kitty', enabled: 'no' });
    expect(await c.next()).toEqual({ type: 'error', message: 'library.enable needs enabled' });
    c.send({ type: 'library.unlink', keyword: 'kitty' });
    expect(await c.next()).toEqual({ type: 'library', entries: [] });
    c.send({ type: 'library.unlink', keyword: 'kitty' });
    expect(await c.next()).toEqual({ type: 'error', message: 'no saved keyword "kitty"' });
    expect(session.history.entries()).toHaveLength(0);
    expect(session.version).toBe(0);
  });

  test('list_keywords mine lists only the user\'s links; the prompts point Claude at them', async () => {
    const built = await mkdtemp(join(tmpdir(), 'ahpe-kw-'));
    await writeFile(join(built, 'keywords.json'), JSON.stringify({ format: 'ahpixeleditor-keywords', version: 1, links: [{ keyword: 'slime', description: 'built-in blob' }] }));
    const { call, client } = await connect(new Session(), new KeywordLibrary(await mkdtemp(join(tmpdir(), 'ahpe-kw-')), built));
    expect((await call('list_keywords', { mine: true })).text).toBe('the user has no saved keywords yet');
    await call('link_keyword', { keyword: 'cat', description: 'grey cat' });
    expect(JSON.parse((await call('list_keywords', { mine: true })).text)).toEqual([{ keyword: 'cat', description: 'grey cat' }]);
    expect(JSON.parse((await call('list_keywords')).text)).toHaveLength(2);
    const t = ((await client.getPrompt({ name: 'pixel_art_from_idea', arguments: { idea: 'castle' } })).messages[0].content as { text: string }).text;
    expect(t).toContain('list_keywords with mine true');
  });

  test('both keyword prompts use the library; reference pairs are offered for saving', async () => {
    const { client } = await setup();
    const get = async (name: string, args: Record<string, string>) =>
      ((await client.getPrompt({ name, arguments: args })).messages[0].content as { text: string }).text;
    for (const t of [await get('pixel_art_from_idea', { idea: 'castle' }), await get('pixel_art_from_image', { image: 'C:/a.png' })]) {
      expect(t).toContain('list_keywords');
      expect(t).toContain('link_keyword');
    }
    expect(await get('pixel_art_from_idea', { idea: 'girl', reference: 'bali outfit: C:/ref/b.png' })).toContain('save these pairs');
  });
  test('prompts make references optional and carry the hand-drawing rules; the idea prompt states the limits; kit links say to redraw base clothes', async () => {
    const { client } = await setup();
    const get = async (name: string, args: Record<string, string>) =>
      ((await client.getPrompt({ name, arguments: args })).messages[0].content as { text: string }).text;
    const idea = await get('pixel_art_from_idea', { idea: 'castle' });
    for (const t of [idea, await get('pixel_art_from_image', { image: 'C:/a.png' })]) {
      expect(t).toContain('References are optional');
      expect(t).toContain('inspiration for the look, not a template to copy');
      expect(t).toContain('Drawing by hand:');
      expect(t).toMatch(/front-view character's head, face, eyes and body[\s\S]*mirror it in code/);
      expect(t).toMatch(/at least 3 px thick/);
      expect(t).toContain('draw_regions');
      expect(t).toContain('check_sprite');
      for (const re of [/Silhouette first/, /break the\s+symmetry/, /one shared cool near-black/, /not a pillow/, /steps down in 2 px runs/, /Dither only where two shades meet/]) expect(t).toMatch(re);
    }
    expect(await get('pixel_art_from_image', { image: 'C:/a.png' })).toContain('it reports a grid, even or uneven');
    expect(idea).toMatch(/hand-drawn pixels will look simpler than Gemini or OpenAI images/);
    const kw = JSON.parse(await readFile(fileURLToPath(new URL('../library/keywords.json', import.meta.url)), 'utf8')) as { links: { keyword: string; description: string }[] };
    for (const k of ['chibi (kit)', 'normal (kit)']) {
      expect(kw.links.find((l) => l.keyword === k)?.description).toMatch(/Redraw base clothes the outfit covers.*in the parts' style/);
    }
  });
});

describe('draw_regions', () => {
  const ramp = ['#000000', '#222222', '#444444', '#666666', '#888888', '#aaaaaa'];
  const disc = { ramp: [2, 3, 4, 5], shapes: [{ type: 'ellipse', cx: 12, cy: 12, rx: 8, ry: 8 }] };
  const pixels = (s: Session) => Array.from(getCel(s.sprite, 'L1', 0).image.pixels);

  test('one undo step; one undo restores the layer; result text', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 24, height: 24, palette: ramp });
    const before = pixels(session);
    const r = await call('draw_regions', { regions: [disc], outlineIndex: 1, details: [{ x: 1, y: 1, index: 3 }] });
    expect(r.isError, r.text).toBe(false);
    expect(r.text).toMatch(/^ok: painted 1 region \(\d+ pixels changed\)/);
    expect(session.history.entries()).toHaveLength(1);
    expect(session.history.entries()[0].tx.author).toBe('ai');
    expect(pixels(session)).not.toEqual(before);
    expect(pixels(session)[25]).toBe(3); // the detail
    await call('undo');
    expect(pixels(session)).toEqual(before);
  });

  test('an AI area clips it and the palette is untouched', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 24, height: 24, palette: ramp });
    session.setSelection({ x: 0, y: 0, w: 12, h: 24 });
    expect((await call('draw_regions', { regions: [disc] })).isError).toBe(false);
    const img = getCel(session.sprite, 'L1', 0).image;
    let left = 0;
    for (let y = 0; y < 24; y++) for (let x = 0; x < 24; x++) if (img.pixels[y * 24 + x]) { expect(x).toBeLessThan(12); left++; }
    expect(left).toBeGreaterThan(20);
    expect(session.sprite.palette.colors).toEqual(ramp);
  });

  test('a bad spec or a locked layer is an error and changes nothing', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 24, height: 24, palette: ramp });
    for (const args of [
      { regions: [{ ...disc, ramp: [9] }] }, // past the palette (core)
      { regions: [{ ...disc, ramp: [0] }] }, // zod
      { regions: [disc], outline: 'dark' }, // dark needs outlineIndex
      { regions: [disc], mirror: { axis: 'vertical', at: 5.25 } },
      { regions: [{ ...disc, shapes: [{ type: 'ellipse', cx: 99, cy: 99, rx: 2, ry: 2 }] }] }, // all off canvas
      { regions: [] },
    ]) {
      const r = await call('draw_regions', args);
      expect(r.isError, JSON.stringify(args)).toBe(true);
    }
    expect(session.history.entries()).toHaveLength(0);
    session.apply('lock', 'user', [{ type: 'setLayerProps', layerId: 'L1', locked: true }]);
    const r = await call('draw_regions', { regions: [disc] });
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/locked/);
    expect(pixels(session).every((v) => v === 0)).toBe(true);
  });

  test('the spec is checked again after the lock wait: a palette that shrank meanwhile is an error and nothing is drawn', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 24, height: 24, palette: ramp });
    const h = {};
    expect(session.lock(h)).toBe(true);
    const pending = call('draw_regions', { regions: [disc] }); // passes the early check, then waits for the lock
    await new Promise((r) => setTimeout(r, 50));
    session.apply('shrink', 'user', [{ type: 'setPalette', colors: ['#000000', '#111111', '#222222'] }]);
    session.unlock(h);
    const r = await pending;
    expect(r.isError).toBe(true);
    expect(r.text).toMatch(/ramp index/);
    expect(session.history.entries()).toHaveLength(1);
    expect(pixels(session).every((v) => v === 0)).toBe(true);
  });
});

describe('check_sprite', () => {
  const setup = async () => {
    const c = await connect();
    await c.call('create_sprite', { width: 24, height: 24, palette: ['#000000', '#808080', '#d04040'] });
    return c;
  };

  test('is registered; one floating pixel is reported with its coordinate; a clean sprite is ok', async () => {
    const { session, call, client } = await setup();
    expect((await client.listTools()).tools.map((t) => t.name)).toContain('check_sprite');
    await call('rect', { x: 2, y: 2, w: 4, h: 4, index: 1, filled: true });
    expect((await call('check_sprite')).text).toMatch(/^ok: no problems found \(16 opaque px, 1 of 3 palette colours/);
    await call('draw_pixels', { points: [{ x: 20, y: 20, index: 2 }] });
    const r = await call('check_sprite');
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/^check_sprite: frame 0, all visible layers/);
    expect(r.text).toMatch(/\n1\. 1 floating pixel \(no opaque neighbour\): 20,20\./);
    expect(session.sprite.width).toBe(24);
    expect((await (await setup()).call('check_sprite')).text).toBe('ok: nothing to check, the frame is empty');
  });

  test('read-only: no history, no change, answers while the user holds the lock', async () => {
    const session = new Session(200);
    const { port } = await web(session);
    const { call } = await connect(session);
    await call('create_sprite', { width: 24, height: 24, palette: ['#000000', '#808080', '#d04040'] });
    await call('draw_pixels', { points: [{ x: 3, y: 3, index: 2 }] });
    const before = JSON.stringify(serializeSprite(session.sprite)), n = session.history.entries().length;
    const c = client(port);
    await c.open;
    await c.next();
    c.send({ type: 'lock' });
    await new Promise((r) => setTimeout(r, 20));
    expect((await call('fill', { x: 0, y: 0, index: 1 })).text).toBe('busy');
    const r = await call('check_sprite', { mirror: 12 });
    expect(r.isError).toBe(false);
    expect(r.text).toMatch(/floating pixel/);
    expect(session.history.entries()).toHaveLength(n);
    expect(JSON.stringify(serializeSprite(session.sprite))).toBe(before);
    c.send({ type: 'unlock' });
  });

  test('layer checks only that layer; more than 20 lone pixels list 20 and (+N more); bad input is an error', async () => {
    const { call } = await setup();
    await call('rect', { x: 0, y: 0, w: 24, h: 24, index: 1, filled: true });
    await call('add_layer', { name: 'dots' });
    const points = Array.from({ length: 25 }, (_, i) => ({ x: (i % 5) * 4 + 1, y: Math.floor(i / 5) * 4 + 1, index: 2 }));
    await call('draw_pixels', { points });
    const all = await call('check_sprite'); // the dots sit on grey, so they are lone, not floating
    expect(all.text).toMatch(/25 lone pixels/);
    expect(all.text).toMatch(/\.\.\. \(\+5 more\)/);
    const one = await call('check_sprite', { layer: 'dots' });
    expect(one.text).toMatch(/layer L2 \(dots\), 25 opaque px/);
    expect(one.text).toMatch(/25 floating pixels/);
    expect((await call('check_sprite', { layer: 'Layer 1' })).text).toMatch(/Flat area/);
    expect((await call('check_sprite', { frame: 5 })).isError).toBe(true);
    expect((await call('check_sprite', { layer: 'nope' })).isError).toBe(true);
    expect((await call('check_sprite', { mirror: 3.3 })).isError).toBe(true);
  });

  test('reports a flat area, touching close colours and an asymmetric silhouette', async () => {
    const { call } = await (async () => {
      const c = await connect();
      await c.call('create_sprite', { width: 24, height: 24, palette: ['#000000', '#808080', '#828282'] });
      return c;
    })();
    await call('rect', { x: 2, y: 2, w: 10, h: 10, index: 1, filled: true });
    await call('rect', { x: 12, y: 2, w: 2, h: 10, index: 2, filled: true });
    await call('rect', { x: 2, y: 12, w: 8, h: 4, index: 1, filled: true }); // lopsided
    const r = await call('check_sprite', { mirror: 7.5 });
    expect(r.text).toMatch(/Flat area: index 1 \(#808080\), \d+ inner px, box 2,2 /);
    expect(r.text).toMatch(/Touching colours that read as one: 1 \(#808080\) and 2 \(#828282\)\./);
    expect(r.text).toMatch(/Silhouette not symmetric about x=7\.5: \d+ px/);
  });
});
