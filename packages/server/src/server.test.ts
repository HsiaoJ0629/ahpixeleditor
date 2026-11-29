import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import type { Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { getCel, serializeSprite, type ServerMsg } from '@ahpixeleditor/core';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { PNG } from 'pngjs';
import { afterEach, describe, expect, test } from 'vitest';
import { WebSocket } from 'ws';
import { Session } from './session.js';
import { createMcpServer } from './tools.js';
import { startWeb } from './web.js';

async function connect(session = new Session()) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(session).connect(a);
  const client = new Client({ name: 'test', version: '0' });
  await client.connect(b);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await client.callTool({ name, arguments: args }) as { isError?: boolean; content: { type: string; text?: string; data?: string }[] };
    return { isError: !!r.isError, text: r.content[0]?.text ?? '', content: r.content };
  };
  return { session, call };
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

  test('revert last AI step is refused after a resize; a 256x256 photo-like import stays fast', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 4, height: 4 });
    await call('draw_pixels', { points: [{ x: 1, y: 1, index: 2 }] });
    session.apply('grow', 'user', [{ type: 'resizeCanvas', width: 8, height: 8, x: 2, y: 2 }]);
    expect(() => session.revertLastAi()).toThrow(/resized/);
    expect(row(session, 3)[3]).toBe('2');

    await call('create_sprite', { width: 256, height: 256 });
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-big-'));
    const png = new PNG({ width: 256, height: 256 });
    for (let i = 0; i < 65536; i++) png.data.set([i & 255, i >> 8, (i * 7) & 255, 255], i * 4); // 65536 distinct colours
    await writeFile(join(dir, 'big.png'), PNG.sync.write(png));
    const t = performance.now();
    const r = await call('import_image', { path: join(dir, 'big.png'), style: 'auto', colors: 200, dither: true });
    expect(r.isError, r.text).toBe(false);
    expect(performance.now() - t).toBeLessThan(1500);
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

async function web(session = new Session()) {
  const editorDir = await mkdtemp(join(tmpdir(), 'ahpe-editor-'));
  await writeFile(join(editorDir, 'index.html'), '<h1>editor</h1>');
  const port = nextPort++;
  servers.push(await startWeb(session, { port, editorDir }));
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

// ---- import image

async function pngFile(w: number, h: number, rgba: (x: number, y: number) => [number, number, number, number], name = 'pic.png') {
  const png = new PNG({ width: w, height: h });
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) png.data.set(rgba(x, y), (y * w + x) * 4);
  const path = join(await mkdtemp(join(tmpdir(), 'ahpe-img-')), name);
  await writeFile(path, PNG.sync.write(png));
  return path;
}
const b64 = (px: number[]) => Buffer.from(px).toString('base64');
const importMsg = (w: number, h: number, extra: Record<string, unknown> = {}) => ({
  type: 'import', name: 'photo', frame: 0, rgba: b64(Array.from({ length: w * h }, (_, i) => (i % 2 ? [255, 0, 0, 255] : [0, 0, 255, 255])).flat()),
  style: 'auto', dither: false, whiteToTransparent: false, ...extra,
});

describe('import_image', () => {
  test('adds a sized layer in one undoable step', async () => {
    const { session, call } = await connect();
    await call('create_sprite', { width: 4, height: 4, palette: ['#000000', '#ff0000'] });
    const path = await pngFile(8, 8, (x) => (x < 4 ? [255, 0, 0, 255] : [0, 255, 0, 255]), 'flag.png');
    const r = await call('import_image', { path, style: 'auto' });
    expect(r.isError, r.text).toBe(false);
    expect(session.history.entries()).toHaveLength(1);
    expect(session.history.entries()[0]).toMatchObject({ tx: { author: 'ai', label: 'import flag' } });
    expect(session.sprite.layers.map((l) => l.name)).toEqual(['Layer 1', 'flag']);
    expect(session.currentLayer().name).toBe('flag');
    expect(session.sprite.palette.colors).toEqual(['#000000', '#ff0000', '#00ff00']);
    expect(row(session, 0)).toBe('1122');
    session.undo();
    expect(session.sprite.layers).toHaveLength(1);
    expect(session.sprite.palette.colors).toEqual(['#000000', '#ff0000']);
  });

  test('refused while an AI area is set', async () => {
    const { session, call } = await connect();
    session.setSelection({ x: 0, y: 0, w: 2, h: 2 });
    const path = await pngFile(2, 2, () => [1, 2, 3, 255]);
    const r = await call('import_image', { path, style: 'bw' });
    expect(r).toMatchObject({ isError: true });
    expect(r.text).toMatch(/selected an area/);
    expect(session.history.entries()).toHaveLength(0);
  });

  test('bad files give a clear error and change nothing', async () => {
    const { session, call } = await connect();
    const dir = await mkdtemp(join(tmpdir(), 'ahpe-bad-'));
    const good = PNG.sync.write(new PNG({ width: 4, height: 4 }));
    const files: Record<string, Buffer> = {
      'corrupt.png': good.subarray(0, good.length - 20),
      'photo.png': Buffer.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).fill(0)]), // a JPEG named .png
      'big.png': Buffer.concat([good.subarray(0, 16), Buffer.from([0, 0, 0x13, 0x88]), good.subarray(20)]), // header says 5000 px wide
      'huge.png': Buffer.alloc(33 * 1024 * 1024),
      'photo.jpg': Buffer.from([0xff, 0xd8]),
    };
    for (const [name, data] of Object.entries(files)) await writeFile(join(dir, name), data);
    const cases: [string, RegExp][] = [
      ['corrupt.png', /corrupt PNG/], ['photo.png', /not a PNG/], ['big.png', /5000x4/], ['huge.png', /larger than 32 MB/],
      ['photo.jpg', /only PNG files/], ['missing.png', /ENOENT/],
    ];
    for (const [name, re] of cases) {
      const r = await call('import_image', { path: join(dir, name), style: 'bw' });
      expect(r.isError, name).toBe(true);
      expect(r.text, name).toMatch(re);
    }
    expect(session.history.entries()).toHaveLength(0);
    expect(session.sprite.layers).toHaveLength(1);
  });

  test('width and height replace the sprite like create_sprite; one alone is an error', async () => {
    const { session, port } = await web();
    const { call } = await connect(session);
    const c = client(port);
    await c.open;
    await c.next();
    await call('rect', { x: 0, y: 0, w: 2, h: 2, index: 1 });
    await c.next();
    session.setSelection({ x: 0, y: 0, w: 1, h: 1 });
    await c.next();
    const path = await pngFile(8, 4, () => [255, 0, 0, 255], 'wide.png');
    for (const args of [{ width: 4 }, { height: 4 }]) {
      const r = await call('import_image', { path, style: 'bw', ...args });
      expect(r).toMatchObject({ isError: true });
      expect(r.text).toMatch(/both width and height/);
    }
    expect(session.sprite.width).toBe(16);
    const r = await call('import_image', { path, style: 'bw', width: 4, height: 4 });
    expect(r.isError, r.text).toBe(false);
    expect(await c.next()).toMatchObject({ type: 'snapshot', state: { sprite: { width: 4, height: 4 }, history: [], selection: null } });
    expect(session.sprite.palette.colors).toEqual(['#000000', '#000000', '#ffffff']); // transparent + bw
    expect(session.sprite.layers[0].name).toBe('wide');
    expect(row(session, 0)).toBe('0000'); // fit letterboxes the top bar
    expect(row(session, 1)).toBe('1111'); // red is nearer black than white
    expect(session.selection).toBeNull();
  });
});

describe('WebSocket import', () => {
  test('a good message adds one user entry; bad ones are errors and change nothing', async () => {
    const { session, port } = await web();
    const c = client(port);
    await c.open;
    await c.next();
    c.send(importMsg(16, 16, { name: 'photo', colors: 4 }));
    expect(await c.next()).toMatchObject({ type: 'tx.applied', tx: { author: 'user', label: 'import photo' } });
    expect(session.history.entries()).toHaveLength(1);
    expect(session.sprite.layers).toHaveLength(2);
    const before = session.version;
    const bad: Record<string, unknown>[] = [
      importMsg(8, 8), // wrong pixel count
      { ...importMsg(16, 16), rgba: 'not base64!' },
      { ...importMsg(16, 16), rgba: 5 },
      importMsg(16, 16, { style: 'neon' }),
      importMsg(16, 16, { colors: 1 }),
      importMsg(16, 16, { colors: 1.5 }),
      importMsg(16, 16, { dither: 'yes' }),
      importMsg(16, 16, { frame: 3 }),
      importMsg(16, 16, { name: 7 }),
      importMsg(16, 16, { size: { width: 300, height: 4 } }),
      importMsg(16, 16, { size: 'big' }),
      importMsg(4, 4, { size: { width: 2, height: 2 } }),
    ];
    for (const m of bad) {
      c.send(m);
      expect((await c.next()).type, JSON.stringify(m).slice(0, 80)).toBe('error');
    }
    expect(session.version).toBe(before);
    expect(session.sprite.layers).toHaveLength(2);
  });

  test('palette full is an error', async () => {
    const { session, port } = await web();
    session.createSprite(2, 2, Array.from({ length: 255 }, (_, i) => `#${(i + 0x100001).toString(16).padStart(6, '0')}`));
    const c = client(port);
    await c.open;
    await c.next();
    c.send(importMsg(2, 2));
    expect(await c.next()).toMatchObject({ type: 'error', message: expect.stringMatching(/palette full/) });
    expect(session.history.entries()).toHaveLength(0);
  });

  test('with size it replaces the sprite at that size and clears history', async () => {
    const { session, port } = await web();
    const { call } = await connect(session);
    const c = client(port);
    await c.open;
    await c.next();
    await call('rect', { x: 0, y: 0, w: 2, h: 2, index: 1 });
    await c.next();
    c.send(importMsg(8, 4, { size: { width: 8, height: 4 }, name: 'new' }));
    expect(await c.next()).toMatchObject({ type: 'snapshot', state: { sprite: { width: 8, height: 4 }, history: [] } });
    expect(session.sprite.layers[0].name).toBe('new');
    expect(session.history.entries()).toHaveLength(0);
  });
});

describe('MCP App', () => {
  async function appClient(ui: boolean) {
    const dir = await mkdtemp(join(tmpdir(), 'ahp-editor-'));
    await writeFile(join(dir, 'index.html'), '<!doctype html><html><head><link rel="stylesheet" href="a.css" media="print"><noscript><link rel="stylesheet" href="a.css"></noscript></head><body><script src="m.js" type="module"></script></body></html>');
    await writeFile(join(dir, 'a.css'), 'body{color:red}');
    await writeFile(join(dir, 'm.js'), 'const s = "</script>$&";');
    const session = new Session();
    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer(session, dir).connect(a);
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
});
