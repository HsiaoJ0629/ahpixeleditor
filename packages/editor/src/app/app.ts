import { Component, computed, effect, ElementRef, HostListener, signal, viewChild } from '@angular/core';
import { getCel, render, serializeSprite, type Cmd, type PixelPoint, type Point, type Rect } from '@ahpixeleditor/core';
import { segment, strokeCmd, zoomFor } from './logic';
import { Store } from './store';

type Tool = 'pencil' | 'eraser' | 'fill' | 'picker' | 'select';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
})
export class App {
  readonly tools: { id: Tool; label: string; key: string }[] = [
    { id: 'pencil', label: 'Pencil', key: 'B' },
    { id: 'eraser', label: 'Eraser', key: 'E' },
    { id: 'fill', label: 'Fill', key: 'G' },
    { id: 'picker', label: 'Picker', key: 'I' },
    { id: 'select', label: 'Select AI area', key: 'M' },
  ];
  readonly tool = signal<Tool>('pencil');
  readonly colorIndex = signal(1);
  readonly layerSel = signal(''); // '' = top layer until the user picks one
  readonly frameSel = signal(0);
  readonly preview = signal<PixelPoint[]>([]);

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private stroke: { last: Point; points: PixelPoint[] } | null = null;
  private dragStart: Point | null = null;
  readonly dragRect = signal<Rect | null>(null); // selection being dragged, before the server has it
  private wantNewLayer = false;
  private off: OffscreenCanvas | null = null;
  readonly hasAi = computed(() => this.store.history().some((h) => h.author === 'ai'));

  // Views of the document; each reads tick() so it updates on every change.
  readonly palette = computed(() => (this.store.tick(), [...(this.store.sprite?.palette.colors ?? [])]));
  readonly layers = computed(() => (this.store.tick(), [...(this.store.sprite?.layers ?? [])].reverse().map((l) => ({ ...l }))));
  readonly frames = computed(() => (this.store.tick(), (this.store.sprite?.frames ?? []).map((_, i) => i)));
  readonly historyNewestFirst = computed(() => [...this.store.history()].reverse());
  /** Selected layer/frame, falling back if they vanished (undo, new sprite). */
  readonly layer = computed(() => {
    const ls = this.layers();
    return ls.find((l) => l.id === this.layerSel()) ?? ls.at(0); // undefined before the first snapshot
  });
  readonly frame = computed(() => Math.min(this.frameSel(), Math.max(0, this.frames().length - 1)));
  readonly size = computed(() => (this.store.tick(), this.store.sprite ? `${this.store.sprite.width}×${this.store.sprite.height}` : ''));

  readonly store = new Store();

  constructor() {
    const store = this.store;
    store.onReset = () => this.preview.set([]);
    store.onApplied = (tx) => {
      if (tx.author !== 'user') return;
      this.preview.set([]);
      const added = tx.cmds.find((c) => c.type === 'addLayer');
      if (added && this.wantNewLayer) { this.wantNewLayer = false; this.layerSel.set(added.id); }
    };
    store.connect();
    effect(() => {
      this.store.tick();
      this.draw(this.frame(), this.preview(), this.dragRect() ?? this.store.selection());
    });
    effect(() => {
      // Keep the colour index inside the palette.
      const n = this.palette().length;
      if (n && this.colorIndex() >= n) this.colorIndex.set(n - 1);
    });
  }

  // ---- canvas

  private draw(frame: number, preview: PixelPoint[], sel: Rect | null): void {
    const s = this.store.sprite;
    const canvas = this.canvas().nativeElement;
    if (!s) return;
    const z = zoomFor(s);
    const w = s.width * z, h = s.height * z;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext('2d')!;

    // Checkerboard shows transparency.
    const c = Math.max(4, z / 2);
    for (let y = 0; y < h; y += c) {
      for (let x = 0; x < w; x += c) {
        ctx.fillStyle = (x / c + y / c) % 2 ? '#cfcfcf' : '#f4f4f4';
        ctx.fillRect(x, y, c, c);
      }
    }

    if (this.off?.width !== s.width || this.off.height !== s.height) this.off = new OffscreenCanvas(s.width, s.height);
    const off = this.off;
    off.getContext('2d')!.putImageData(new ImageData(render(s, frame) as Uint8ClampedArray<ArrayBuffer>, s.width, s.height), 0, 0);
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(off, 0, 0, w, h);

    for (const p of preview) {
      ctx.fillStyle = p.index === 0 ? 'rgba(255,255,255,0.7)' : s.palette.colors[p.index];
      ctx.fillRect(p.x * z, p.y * z, z, z);
    }

    if (z >= 6) {
      ctx.strokeStyle = 'rgba(0,0,0,0.12)';
      ctx.lineWidth = 1;
      ctx.beginPath();
      for (let x = 0; x <= w; x += z) { ctx.moveTo(x + 0.5, 0); ctx.lineTo(x + 0.5, h); }
      for (let y = 0; y <= h; y += z) { ctx.moveTo(0, y + 0.5); ctx.lineTo(w, y + 0.5); }
      ctx.stroke();
    }

    if (sel) {
      ctx.lineWidth = 2;
      for (const [color, offset] of [['#000', 0], ['#fff', 4]] as const) {
        ctx.strokeStyle = color;
        ctx.setLineDash([4, 4]);
        ctx.lineDashOffset = offset;
        ctx.strokeRect(sel.x * z + 1, sel.y * z + 1, sel.w * z - 2, sel.h * z - 2);
      }
      ctx.setLineDash([]);
    }
  }

  private cell(e: PointerEvent): Point {
    const s = this.store.sprite!;
    const r = this.canvas().nativeElement.getBoundingClientRect();
    return { x: Math.floor(((e.clientX - r.left) / r.width) * s.width), y: Math.floor(((e.clientY - r.top) / r.height) * s.height) };
  }

  down(e: PointerEvent): void {
    const s = this.store.sprite, layer = this.layer();
    if (!s || !layer || e.button !== 0) return;
    const p = this.cell(e), frame = this.frame();
    const tool = this.tool();
    if (tool === 'select') {
      (e.target as Element).setPointerCapture(e.pointerId);
      this.dragStart = p;
      this.dragRect.set(rectOf(p, p));
      return;
    }
    if (tool === 'picker') {
      const img = getCel(s, layer.id, frame).image;
      if (p.x >= 0 && p.y >= 0 && p.x < s.width && p.y < s.height) this.colorIndex.set(img.pixels[p.y * s.width + p.x]);
      return;
    }
    if (layer.locked) { this.store.error.set(`layer "${layer.name}" is locked`); return; }
    if (tool === 'fill') {
      this.submit(`fill ${p.x},${p.y} #${this.colorIndex()}`, [{ type: 'fill', layerId: layer.id, frame, x: p.x, y: p.y, index: this.colorIndex() }]);
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    this.store.send({ type: 'lock' });
    const points = segment(s, layer.id, frame, p, p, this.index());
    this.stroke = { last: p, points };
    this.preview.set(points);
  }

  move(e: PointerEvent): void {
    const s = this.store.sprite, layer = this.layer();
    if (this.dragStart && s) { this.dragRect.set(rectOf(this.dragStart, this.cell(e))); return; }
    if (!this.stroke || !s || !layer) return;
    const p = this.cell(e);
    if (p.x === this.stroke.last.x && p.y === this.stroke.last.y) return;
    this.stroke.points.push(...segment(s, layer.id, this.frame(), this.stroke.last, p, this.index()));
    this.stroke.last = p;
    this.preview.set([...this.stroke.points]);
  }

  up(): void {
    const drag = this.dragRect();
    if (this.dragStart) {
      this.dragStart = null;
      this.dragRect.set(null);
      this.store.send({ type: 'select', rect: drag }); // the server clamps it to the sprite
      return;
    }
    const layer = this.layer();
    if (!this.stroke || !layer) return;
    const { points } = this.stroke;
    this.stroke = null;
    // Submit before unlocking, so a waiting AI call cannot slip in ahead of the stroke.
    // Preview stays until the server echoes the stroke back (store.onApplied).
    if (points.length) this.submit(`${this.tool()} x${points.length} #${this.index()}`, [strokeCmd(points, layer.id, this.frame())]);
    this.store.send({ type: 'unlock' });
  }

  private index(): number { return this.tool() === 'eraser' ? 0 : this.colorIndex(); }

  private submit(label: string, cmds: Cmd[]): void {
    this.store.error.set(null);
    this.store.submit(label, cmds);
  }

  // ---- panels

  editColor(index: number, color: string): void {
    this.submit(`palette #${index} = ${color}`, [{ type: 'setPaletteColor', index, color }]);
  }

  addLayer(): void {
    this.wantNewLayer = true;
    // The server replaces this id with its own.
    this.submit('add layer', [{ type: 'addLayer', id: 'new', name: `Layer ${this.layers().length + 1}` }]);
  }

  toggle(layerId: string, prop: 'visible' | 'locked', value: boolean): void {
    this.submit(`${prop === 'visible' ? (value ? 'show' : 'hide') : value ? 'lock' : 'unlock'} layer`, [{ type: 'setLayerProps', layerId, [prop]: value }]);
  }

  addFrame(): void {
    this.submit('add frame', [{ type: 'addFrame', duration: 100, copy: false }]);
    this.frameSel.set(this.frames().length);
  }

  // ---- file (the server checks and applies a loaded file; the editor never changes its copy itself)

  save(): void {
    const s = this.store.sprite;
    if (!s) return;
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([serializeSprite(s)], { type: 'application/json' }));
    a.download = 'sprite.json';
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 0); // revoking at once can cancel the download
  }

  async open(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = ''; // so picking the same file again still fires change
    if (!file) return;
    if (this.store.history().length && !confirm('Open replaces the sprite and clears the undo history. Continue?')) return;
    this.store.error.set(null);
    this.store.send({ type: 'load', text: await file.text() });
  }

  clearSelection(): void { this.store.send({ type: 'select', rect: null }); }

  @HostListener('window:keydown', ['$event'])
  key(e: KeyboardEvent): void {
    if ((e.target as Element).closest('input') || e.altKey) return;
    const k = e.key.toLowerCase();
    if (k === 'escape' && (this.store.selection() || this.dragStart)) {
      this.dragStart = null; // so the pointerup of a drag in progress doesn't set it again
      this.dragRect.set(null);
      this.clearSelection();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); this.store.send({ type: 'undo' }); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); this.store.send({ type: 'redo' }); }
      return;
    }
    const t = this.tools.find((t) => t.key.toLowerCase() === k);
    if (t) this.tool.set(t.id);
  }
}

/** Rectangle covering both cells, inclusive. */
function rectOf(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
}
