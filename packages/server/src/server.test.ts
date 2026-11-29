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
