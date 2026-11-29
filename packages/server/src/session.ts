import {
  checkInt, createSprite, History, revertOf, stateOf,
  type Cmd, type Entry, type Hex, type Layer, type Rect, type ServerMsg, type Sprite, type State,
} from '@ahpixeleditor/core';

const LOG_SIZE = 200;

export class BusyError extends Error {
  constructor() { super('busy'); }
}

/** The one authoritative document plus AI session state (current layer/frame, lock). */
export class Session {
  history!: History;
  version = 0;
  private txId = 0;
  private layerSeq = 1;
  private curLayerId = 'L1';
  private curFrame = 0;
  /** The user's selection; AI drawing is clipped to it. Not part of the document or history. */
  selection: Rect | null = null;
  private lockHolder: unknown = null;
  private unlockWaiters: (() => void)[] = [];
  private listeners = new Set<(msg: ServerMsg) => void>();
  private log: { version: number; msg: ServerMsg }[] = []; // the last LOG_SIZE versioned broadcasts

  constructor(readonly lockTimeoutMs = 5000) {
    this.reset(createSprite(16, 16));
  }

  get sprite(): Sprite { return this.history.sprite; }

  /** Broadcast hook; the WebSocket server subscribes here. */
  onMessage(fn: (msg: ServerMsg) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }
  private emit(msg: ServerMsg): void {
    const version = msg.type === 'tx.applied' ? msg.version : 'state' in msg ? msg.state.version : undefined;
    // A full-state message supersedes everything before it, so the log restarts there: at most one
    // full state is kept, and a client further behind gets a snapshot (messagesSince returns null).
    if (version !== undefined && msg.type !== 'tx.applied') this.log = [];
    if (version !== undefined) { this.log.push({ version, msg }); if (this.log.length > LOG_SIZE) this.log.shift(); }
    this.listeners.forEach((fn) => fn(msg));
  }

  /** Versioned broadcasts after `since` (for polling clients), or null if the log no longer reaches back that far. */
  messagesSince(since: number): ServerMsg[] | null {
    if (!Number.isInteger(since) || since < 0 || since > this.version) return null;
    const rest = this.log.filter((e) => e.version > since);
    return rest.length === this.version - since ? rest.map((e) => e.msg) : null;
  }

  state(): State { return stateOf(this.version, this.history, this.selection); }

  /** Set by the user only. Clamped to the sprite; null, or no overlap with the sprite, clears it. */
  setSelection(rect: Rect | null): void {
    let sel: Rect | null = null;
    if (rect) {
      for (const k of ['x', 'y', 'w', 'h'] as const) checkInt(rect[k], `selection ${k}`);
      const x0 = Math.max(0, rect.x), y0 = Math.max(0, rect.y);
      const x1 = Math.min(this.sprite.width, rect.x + rect.w), y1 = Math.min(this.sprite.height, rect.y + rect.h);
      if (x1 > x0 && y1 > y0) sel = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    }
    this.selection = sel;
    this.emit({ type: 'selection', rect: sel });
  }

  // ---- document reset (deliberate exception: not a command, not undoable)
  createSprite(width: number, height: number, palette?: Hex[]): void {
    this.replace(createSprite(width, height, palette));
  }
  /** Same exception as createSprite: a loaded file replaces the document and starts a fresh history. */
  replace(sprite: Sprite): void {
    this.reset(sprite);
    this.version++;
    this.emit({ type: 'snapshot', state: this.state() });
  }
  private reset(sprite: Sprite): void {
    // Continue after the highest Ln id, so new layers never reuse a loaded one (huge ids are skipped by newLayerId).
    let seq = 1;
    for (const l of sprite.layers) seq = Math.max(seq, Number(/^L(\d{1,9})$/.exec(l.id)?.[1] ?? 0));
    this.history = new History(sprite); // nothing above can throw after this, so a reset is all or nothing
    this.layerSeq = seq;
    this.curLayerId = sprite.layers[0].id;
    this.curFrame = 0;
    this.selection = null; // the size may have changed
  }

  newLayerId(): string {
    let id: string;
    do id = `L${++this.layerSeq}`; while (this.sprite.layers.some((l) => l.id === id));
    return id;
  }

  // ---- AI current layer / frame
  findLayer(ref: string): Layer {
    const s = this.sprite;
    const layer = s.layers.find((l) => l.id === ref) ?? [...s.layers].reverse().find((l) => l.name === ref);
    if (!layer) throw new Error(`no layer with id or name ${JSON.stringify(ref)}`);
    return layer;
  }
  /** Current layer; falls back to the top layer if it was removed by undo. */
  currentLayer(): Layer {
    const s = this.sprite;
    return s.layers.find((l) => l.id === this.curLayerId) ?? s.layers[s.layers.length - 1];
  }
  currentFrame(): number { return Math.min(this.curFrame, this.sprite.frames.length - 1); }
  selectLayer(ref: string): Layer { const l = this.findLayer(ref); this.curLayerId = l.id; return l; }
  selectFrame(frame: number): void {
    if (!Number.isInteger(frame) || frame < 0 || frame >= this.sprite.frames.length) {
      throw new Error(`frame must be 0..${this.sprite.frames.length - 1}`);
    }
    this.curFrame = frame;
  }

  // ---- lock
  lock(holder: unknown): boolean {
    if (this.lockHolder !== null && this.lockHolder !== holder) return false;
    this.lockHolder = holder;
    return true;
  }
  unlock(holder: unknown): void {
    if (this.lockHolder !== holder) return;
    this.lockHolder = null;
    const waiters = this.unlockWaiters;
    this.unlockWaiters = [];
    waiters.forEach((fn) => fn());
  }
  /** Resolves once nobody holds the lock; throws BusyError after lockTimeoutMs. */
  async waitForLock(): Promise<void> {
    if (this.lockHolder === null) return;
    await new Promise<void>((resolve, reject) => {
      const done = () => { clearTimeout(timer); resolve(); };
      const timer = setTimeout(() => {
        this.unlockWaiters = this.unlockWaiters.filter((w) => w !== done);
        reject(new BusyError());
      }, this.lockTimeoutMs);
      this.unlockWaiters.push(done);
    });
  }

  // ---- changes
  apply(label: string, author: 'ai' | 'user', cmds: Cmd[]): Entry {
    const size = this.size();
    const entry = this.history.apply({ id: this.txId + 1, label, author, cmds });
    this.txId++;
    this.version++;
    this.emit({ type: 'tx.applied', version: this.version, tx: entry.tx });
    if (this.size() !== size && this.selection) this.setSelection(null);
    return entry;
  }
  /** The AI area no longer means the same pixels once the canvas size changes, so a resize clears it. */
  private size(): string { return `${this.sprite.width}x${this.sprite.height}`; }
  private clearSelectionIfResized(size: string): void { if (this.size() !== size) this.selection = null; }
  undo(): Entry | undefined {
    const size = this.size();
    const entry = this.history.undo();
    if (entry) {
      this.clearSelectionIfResized(size);
      this.version++;
      this.emit({ type: 'tx.undone', txId: entry.tx.id, state: this.state() });
    }
    return entry;
  }
  redo(): Entry | undefined {
    const size = this.size();
    const entry = this.history.redo();
    if (entry) {
      this.clearSelectionIfResized(size);
      this.version++;
      this.emit({ type: 'tx.redone', txId: entry.tx.id, state: this.state() });
    }
    return entry;
  }
  /** Decision 2: inverse of the newest AI entry, as a new user transaction. */
  revertLastAi(): Entry {
    const entries = this.history.entries();
    const ai = [...entries].reverse().find((e) => e.tx.author === 'ai');
    if (!ai) throw new Error('no AI step to revert');
    // Pixel undo data holds pre-resize coordinates, so reverting across a resize would hit the wrong pixels.
    if (entries.slice(entries.indexOf(ai) + 1).some((e) => e.undo.some((u) => u.kind === 'resize'))) {
      throw new Error('the canvas was resized after that AI step, so it cannot be reverted; use Undo instead');
    }
    const tx = revertOf(ai, this.sprite);
    if (!tx) throw new Error('nothing to revert');
    return this.apply(tx.label, 'user', tx.cmds);
  }
}
