import { signal } from '@angular/core';
import { App } from '@modelcontextprotocol/ext-apps';
import {
  executeCmd, getCel, isDrawCmd, resolvePixels, spriteFromJson,
  type ClientMsg, type Cmd, type LibraryEntry, type Rect, type ServerMsg, type Sprite, type State, type Transaction, type TxSummary,
} from '@ahpixeleditor/core';
import { BACKLOG_MAX, revealUpTo } from './logic';

const nextFrame = () => new Promise<number>((r) => requestAnimationFrame(r));

/**
 * The editor's copy of the document. It changes only from server messages (decision 10):
 * user edits are sent as requests and become real when the server echoes them back.
 */
export class Store {
  sprite: Sprite | null = null;
  readonly tick = signal(0); // bumped on every change to `sprite`
  readonly history = signal<TxSummary[]>([]);
  readonly canRedo = signal(false);
  readonly connected = signal(false);
  readonly playing = signal(false);
  readonly error = signal<string | null>(null);
  /** The user's selection, as the server has it; AI drawing is limited to it. */
  readonly selection = signal<Rect | null>(null);
  /** The keyword library as the server last sent it (Library tab); null until asked for. Not the document. */
  readonly library = signal<LibraryEntry[] | null>(null);
  /** The files of the last library link asked for with library.get. */
  readonly libraryItem = signal<{ keyword: string; sprite?: string; image?: string } | null>(null);
  /** Called after a transaction is fully applied locally (used to clear previews, select new layers). */
  onApplied: (tx: Transaction) => void = () => {};
  onReset: () => void = () => {};
  /** Called when a snapshot replaces the whole document (a load, a new sprite, a reconnect). */
  onSnapshot: () => void = () => {};

  private ws: WebSocket | null = null;
  private app: App | null = null; // app mode (embedded in Claude): polls editor_sync instead of using a WebSocket
  private outbox: ClientMsg[] = [];
  private fullSync = true; // the first poll asks for a snapshot (since -1): version 0 may already be the server's
  private version = 0;
  private queue: Transaction[] = [];
  private gen = 0; // bumped when the state is replaced; stops any playback in progress
  private skip = false;

  connect(): void {
    if ((globalThis as { ahpixeleditorApp?: boolean }).ahpixeleditorApp) { void this.connectApp(); return; }
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}`);
    this.ws = ws;
    ws.onopen = () => this.connected.set(true);
    ws.onmessage = (e) => this.handle(JSON.parse(e.data) as ServerMsg);
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.connected.set(false);
      this.ws = null;
      setTimeout(() => this.connect(), 1000);
    };
  }

  /** App mode: one editor_sync call at a time; queued messages go with the next poll. No lock (polls are not connections). */
  private async connectApp(): Promise<void> {
    const app = this.app = new App({ name: 'ahpixeleditor', version: '0.6.0-beta.1' });
    try {
      await app.connect();
      this.connected.set(true);
    } catch (e) {
      this.error.set('cannot reach the host: ' + (e instanceof Error ? e.message : e));
      return;
    }
    const poll = async () => {
      const msgs = this.outbox.splice(0), since = this.fullSync || !this.sprite ? -1 : this.version; // no sprite yet: keep asking for a snapshot
      this.fullSync = false;
      try {
        const r = await app.callServerTool({ name: 'editor_sync', arguments: { since, msgs } });
        const out = (r.structuredContent as { msgs?: ServerMsg[] } | undefined)?.msgs;
        if (r.isError || !out) this.error.set('editor_sync failed');
        else for (const m of out) this.handle(m);
      } catch (e) {
        // Not re-sent: the call may have reached the server, and a resend could apply a stroke twice.
        this.error.set(e instanceof Error ? e.message : String(e));
        if (msgs.length) this.onReset(); // clear a stroke preview that will not be echoed back
      }
      setTimeout(poll, 300);
    };
    void poll();
  }

  send(msg: ClientMsg): void {
    if (this.app) { if (msg.type !== 'lock' && msg.type !== 'unlock') this.outbox.push(msg); return; }
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(msg));
    else this.error.set('not connected');
  }
  submit(label: string, cmds: Cmd[]): void { this.send({ type: 'tx.submit', label, cmds }); }

  /** Draw everything still queued right now. */
  skipAnimation(): void { this.skip = true; }

  /** Drop the connection; the reconnect brings a fresh snapshot. */
  private resync(): void { if (this.app) this.fullSync = true; else this.ws?.close(); }

  private handle(msg: ServerMsg): void {
    switch (msg.type) {
      case 'snapshot':
      case 'tx.undone':
      case 'tx.redone':
        this.load(msg.state);
        break;
      case 'tx.applied':
        if (!this.sprite || msg.version !== this.version + 1) { this.resync(); return; }
        this.version = msg.version;
        this.history.update((h) => [...h, { id: msg.tx.id, label: msg.tx.label, author: msg.tx.author }]);
        this.canRedo.set(false);
        this.queue.push(msg.tx);
        void this.play();
        break;
      case 'selection':
        if (JSON.stringify(msg.rect) !== JSON.stringify(this.selection())) this.selection.set(msg.rect); // app-mode polls repeat it
        break;
      case 'library':
        this.library.set(msg.entries);
        break;
      case 'library.item':
        this.libraryItem.set({ keyword: msg.keyword, sprite: msg.sprite, image: msg.image });
        break;
      case 'lock.denied':
        this.error.set('someone else is drawing');
        break;
      case 'error':
        this.error.set(msg.message);
        this.onReset();
        break;
    }
  }

  private load(state: State): void {
    this.gen++;
    this.queue = [];
    this.skip = false;
    this.playing.set(false);
    this.version = state.version;
    this.sprite = spriteFromJson(state.sprite);
    this.history.set(state.history);
    this.canRedo.set(state.canRedo);
    this.selection.set(state.selection ?? null);
    this.onReset();
    this.onSnapshot();
    this.tick.update((n) => n + 1);
  }

  /** Plays queued transactions in order: AI drawing pixel by pixel, everything else at once. */
  private async play(): Promise<void> {
    if (this.playing()) return;
    this.playing.set(true);
    const gen = this.gen;
    const fast = () => this.skip || this.queue.length > BACKLOG_MAX;
    while (this.queue.length && gen === this.gen) {
      const tx = this.queue.shift()!;
      const start = performance.now();
      for (const cmd of tx.cmds) {
        const sprite = this.sprite!;
        if (tx.author === 'ai' && isDrawCmd(cmd) && !fast()) {
          // resolvePixels is exactly what executeCmd writes, so writing them one by one gives the same result.
          const pts = resolvePixels(sprite, cmd);
          const { pixels, width } = getCel(sprite, cmd.layerId, cmd.frame).image;
          let shown = 0, last = performance.now();
          while (shown < pts.length) {
            const now = await nextFrame();
            if (gen !== this.gen) return;
            const next = fast() ? pts.length : revealUpTo(pts.length, shown, now - last, now - start);
            for (; shown < next; shown++) pixels[pts[shown].y * width + pts[shown].x] = pts[shown].index;
            last = now;
            this.tick.update((n) => n + 1);
          }
        } else {
          try {
            executeCmd(sprite, cmd);
          } catch {
            this.resync(); // our copy differs from the server's
            return;
          }
        }
      }
      this.tick.update((n) => n + 1);
      this.onApplied(tx);
    }
    if (gen === this.gen) {
      this.skip = false;
      this.playing.set(false);
    }
  }
}
