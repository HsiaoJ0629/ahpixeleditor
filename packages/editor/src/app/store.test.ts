import { createSprite, getCel, History, stateOf, type ServerMsg, type Transaction } from '@ahpixeleditor/core';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { BACKLOG_MAX } from './logic';
import { Store } from './store';

class FakeWs {
  static OPEN = 1;
  static last: FakeWs;
  readyState = 1;
  sent: unknown[] = [];
  closed = false;
  onopen?: () => void;
  onmessage?: (e: { data: string }) => void;
  onclose?: () => void;
  constructor() { FakeWs.last = this; }
  send(d: string) { this.sent.push(JSON.parse(d)); }
  close() { this.closed = true; }
  recv(msg: ServerMsg) { this.onmessage!({ data: JSON.stringify(msg) }); }
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('WebSocket', FakeWs);
  vi.stubGlobal('location', { protocol: 'http:', host: 'localhost:7777' });
  vi.stubGlobal('requestAnimationFrame', (fn: (t: number) => void) => setTimeout(() => fn(performance.now()), 16));
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

function setup() {
  const h = new History(createSprite(8, 8));
  const store = new Store();
  const applied: number[] = [];
  store.onApplied = (tx) => applied.push(tx.id);
  store.connect();
  const ws = FakeWs.last;
  ws.recv({ type: 'snapshot', state: stateOf(1, h) });
  const px = (x: number, y: number) => getCel(store.sprite!, 'L1', 0).image.pixels[y * 8 + x];
  return { store, ws, applied, px };
}
const rect = (id: number, index: number): Transaction => ({
  id, label: 'r', author: 'ai',
  cmds: [{ type: 'rect', layerId: 'L1', frame: 0, x: 0, y: 0, w: 8, h: 8, index, filled: true }],
});

test('AI transactions play in order, pixel by pixel, within the cap', async () => {
  const { store, ws, applied, px } = setup();
  ws.recv({ type: 'tx.applied', version: 2, tx: rect(1, 3) });
  ws.recv({ type: 'tx.applied', version: 3, tx: rect(2, 4) });
  expect(store.playing()).toBe(true);
  await vi.advanceTimersByTimeAsync(100);
  expect(px(0, 0)).toBe(3);   // first pixels shown
  expect(px(7, 7)).toBe(0);   // not finished yet
  expect(applied).toEqual([]);
  await vi.advanceTimersByTimeAsync(4000);
  expect(applied).toEqual([1, 2]);
  expect(px(7, 7)).toBe(4);
  expect(store.playing()).toBe(false);
  expect(store.history().map((h) => h.id)).toEqual([1, 2]);
});

test('skip draws everything queued at once', async () => {
  const { store, ws, applied, px } = setup();
  ws.recv({ type: 'tx.applied', version: 2, tx: rect(1, 3) });
  store.skipAnimation();
  await vi.advanceTimersByTimeAsync(20);
  expect(applied).toEqual([1]);
  expect(px(7, 7)).toBe(3);
});

test('a long backlog is drawn at once, except the last few transactions', async () => {
  const { store, ws, applied, px } = setup();
  for (let i = 1; i <= 100; i++) ws.recv({ type: 'tx.applied', version: i + 1, tx: rect(i, 1 + (i % 5)) });
  await vi.advanceTimersByTimeAsync(20);
  expect(applied.length).toBe(100 - BACKLOG_MAX - 1); // one is playing, BACKLOG_MAX wait
  await vi.advanceTimersByTimeAsync(BACKLOG_MAX * 1600);
  expect(applied).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  expect(px(7, 7)).toBe(1); // the last transaction's colour
  expect(store.playing()).toBe(false);
});

test('a new state during playback cancels it and replaces the sprite', async () => {
  const { store, ws, applied, px } = setup();
  ws.recv({ type: 'tx.applied', version: 2, tx: rect(1, 3) });
  await vi.advanceTimersByTimeAsync(50);
  const fresh = new History(createSprite(8, 8));
  ws.recv({ type: 'tx.undone', txId: 1, state: stateOf(3, fresh) });
  await vi.advanceTimersByTimeAsync(4000);
  expect(px(0, 0)).toBe(0);
  expect(applied).toEqual([]);
  expect(store.playing()).toBe(false);
});

test('a version gap drops the connection to resync', () => {
  const { ws } = setup();
  ws.recv({ type: 'tx.applied', version: 5, tx: rect(1, 3) });
  expect(ws.closed).toBe(true);
});

test('user transactions apply at once; errors are shown', async () => {
  const { store, ws, applied, px } = setup();
  ws.recv({ type: 'tx.applied', version: 2, tx: { ...rect(1, 6), author: 'user' } });
  await vi.advanceTimersByTimeAsync(0);
  expect(applied).toEqual([1]);
  expect(px(7, 7)).toBe(6);
  ws.recv({ type: 'error', message: 'layer L1 is locked' });
  expect(store.error()).toBe('layer L1 is locked');
});

test('selection follows the server', () => {
  const { store, ws } = setup();
  expect(store.selection()).toBeNull();
  ws.recv({ type: 'selection', rect: { x: 1, y: 1, w: 2, h: 2 } });
  expect(store.selection()).toEqual({ x: 1, y: 1, w: 2, h: 2 });
  ws.recv({ type: 'snapshot', state: stateOf(1, new History(createSprite(8, 8))) });
  expect(store.selection()).toBeNull();
});

// ---- app mode (embedded in Claude): polls the editor_sync tool, no WebSocket, no lock
const callTool = vi.hoisted(() => vi.fn());
vi.mock('@modelcontextprotocol/ext-apps', () => ({ App: class { connect = async () => {}; callServerTool = callTool; } }));

test('app mode polls editor_sync, sends queued messages once, skips the lock, and resyncs on a gap', async () => {
  vi.stubGlobal('ahpixeleditorApp', true);
  const snap = (v: number) => ({ type: 'snapshot', state: stateOf(v, new History(createSprite(8, 8))) });
  callTool.mockRejectedValueOnce(new Error('host busy')).mockResolvedValue({ structuredContent: { msgs: [snap(5)] } });
  const store = new Store();
  store.connect();
  await vi.advanceTimersByTimeAsync(0);
  expect(store.error()).toBe('host busy');
  await vi.advanceTimersByTimeAsync(300); // a failed first poll still asks for a snapshot next time
  expect(callTool).toHaveBeenLastCalledWith({ name: 'editor_sync', arguments: { since: -1, msgs: [] } });
  expect(store.connected()).toBe(true);
  expect(store.sprite).not.toBeNull();
  store.send({ type: 'lock' });
  store.send({ type: 'undo' });
  store.send({ type: 'unlock' });
  callTool.mockResolvedValue({ structuredContent: { msgs: [{ type: 'tx.applied', version: 9, tx: rect(1, 3) }] } }); // gap: 5 -> 9
  await vi.advanceTimersByTimeAsync(300);
  expect(callTool).toHaveBeenLastCalledWith({ name: 'editor_sync', arguments: { since: 5, msgs: [{ type: 'undo' }] } });
  await vi.advanceTimersByTimeAsync(300);
  expect(callTool).toHaveBeenLastCalledWith({ name: 'editor_sync', arguments: { since: -1, msgs: [] } });
});

test('library replies fill the library signals and leave the sprite alone', () => {
  const { store, ws } = setup();
  const before = store.tick();
  ws.recv({ type: 'library', entries: [{ keyword: 'cat', description: 'grey', sprite: true, image: false }] });
  ws.recv({ type: 'library.item', keyword: 'cat', sprite: '{}' });
  expect(store.library()).toEqual([{ keyword: 'cat', description: 'grey', sprite: true, image: false }]);
  expect(store.libraryItem()).toEqual({ keyword: 'cat', sprite: '{}', image: undefined });
  expect(store.tick()).toBe(before);
});
