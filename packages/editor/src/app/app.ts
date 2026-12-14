import { Component, computed, DestroyRef, effect, ElementRef, HostListener, inject, signal, untracked, viewChild } from '@angular/core';
import { ANCHORS, deserializeSprite, detectGrid, normalizeKeyword, pixelArtFromImage, spriteFromPixelArt, render, resizeCmd, renderSheet, serializeSprite, toAseprite, type Anchor, type Cmd, type PixelPoint, type Point, type PixelArt, type Rect, type Rgba } from '@ahpixeleditor/core';
import { addColorCmd, BRUSH_MAX, clampBrush, frameAt, parseHex, libPasteCmds, linePoints, paintPoints, parseAnchors, pickVisible, nextChoice, pinchStep, readChoice, resolveTheme, ShapeDrag, SHORTCUTS, stamp, storeChoice, thumbDelay, thumbSize, type Anchors, maxZoom, onionFrames, stepZoom, strokeCmd, type ThemeChoice, type Tool, zoomFor } from './logic';
import { Icon } from './icons';
import { Store } from './store';

@Component({
  selector: 'app-root',
  templateUrl: './app.html',
  imports: [Icon],
})
export class App {
  readonly tools = SHORTCUTS.filter((s) => s.tool).map((s) => ({ id: s.tool!, label: s.action.replace(/(:| \().*/, ''), key: s.keys }));
  readonly toolGroups = [['pencil', 'eraser', 'fill', 'picker'], ['line', 'rect', 'ellipse'], ['select', 'zoom', 'pan']]
    .map((g) => g.map((id) => this.tools.find((t) => t.id === id)!));
  readonly hints: Record<Tool, string> = {
    pencil: 'Drag to draw. Alt+click picks a colour.', eraser: 'Drag to erase to transparent.', fill: 'Click to fill the connected area.',
    picker: 'Click to pick the colour you see.', line: 'Drag. Shift: 0, 45 or 90 degrees. Esc cancels.', rect: 'Drag corner to corner. Shift: square. F: filled. Esc cancels.',
    ellipse: 'Drag the box. Shift: circle. F: filled. Esc cancels.', select: 'Drag to limit the AI to an area. Esc clears it.',
    zoom: 'Click to zoom in, Alt+click to zoom out.', pan: 'Drag to move the canvas (or hold Space).',
  };
  readonly shortcuts = SHORTCUTS;
  readonly drawer = signal(false); // the right panel as a drawer on narrow screens
  private readonly lightQuery = globalThis.matchMedia?.('(prefers-color-scheme: light)');
  readonly themeChoice = signal<ThemeChoice>(readChoice(storage()));
  private readonly systemLight = signal(this.lightQuery?.matches ?? false);
  readonly theme = computed(() => resolveTheme(this.themeChoice(), this.systemLight()));
  readonly themeTitle = computed(() => `Theme: ${this.themeChoice() === 'system' ? 'following the system (' + this.theme() + ')' : this.theme()}. Click to switch to ${nextChoice(this.themeChoice(), this.systemLight())}`);
  private readonly drawerBtn = viewChild.required<ElementRef<HTMLElement>>('drawerBtn');
  private readonly panel = viewChild.required<ElementRef<HTMLElement>>('panel');
  private tap: { tool: Tool; p: Point } | null = null; // a touch tap with Fill, Zoom or Picker acts on release, so a pinch never fills
  readonly thumbs = signal<{ layers: Record<string, string>; frames: string[] }>({ layers: {}, frames: [] });
  private thumbAt = -Infinity;
  private thumbTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly menu = viewChild.required<ElementRef<HTMLDetailsElement>>('menu');
  readonly brush = signal(1);
  readonly filled = signal(false);
  readonly maxBrush = BRUSH_MAX;
  readonly tool = signal<Tool>('pencil');
  readonly colorIndex = signal(1);
  readonly layerSel = signal(''); // '' = top layer until the user picks one
  readonly frameSel = signal(0);
  readonly preview = signal<PixelPoint[]>([]);
  readonly animFrame = signal<number | null>(null); // frame shown by playback; null = not playing (view-only)
  readonly onion = signal(false);

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private stroke: { last: Point; cells: Point[] } | null = null;
  private shape: ShapeDrag | null = null;
  private dragStart: Point | null = null;
  readonly dragRect = signal<Rect | null>(null); // selection being dragged, before the server has it
  // ---- pan (view-only): hold Space or use the middle button, then drag to scroll the stage
  readonly spaceHeld = signal(false);
  readonly panMode = computed(() => this.spaceHeld() || this.tool() === 'pan');
  private touches = new Map<number, Point>(); // fingers down on the stage
  private gesture: { dist: number; x: number; y: number } | null = null; // two-finger pan and pinch
  readonly panning = signal(false);
  private pan: { x: number; y: number; ox: number; oy: number } | null = null;
  readonly panX = signal(0); // canvas offset from the centre of the stage, in screen px; free, not limited by scrolling
  readonly panY = signal(0);
  private wantNewLayer = false;
  private wantColor = false; // "+" pressed: select the new slot when the server echoes it
  private off: OffscreenCanvas | null = null;
  readonly hasAi = computed(() => this.store.history().some((h) => h.author === 'ai'));

  // Views of the document; each reads tick() so it updates on every change.
  readonly palette = computed(() => (this.store.tick(), [...(this.store.sprite?.palette.colors ?? [])]));
  readonly layers = computed(() => (this.store.tick(), [...(this.store.sprite?.layers ?? [])].reverse().map((l) => ({ ...l }))));
  readonly frames = computed(() => (this.store.tick(), (this.store.sprite?.frames ?? []).map((_, i) => i)));
  readonly duration = computed(() => (this.store.tick(), this.store.sprite?.frames[this.frame()]?.duration ?? 100));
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
    store.onSnapshot = () => {
      // shortcut: a reconnect snapshot of the same document also falls back to the family defaults; track the loaded keyword server-side if that bites
      this.baseAnchors = this.pendingAnchors; // only the snapshot of our own library load keeps that base's anchors
      this.pendingAnchors = null;
    };
    store.onApplied = (tx) => {
      if (tx.author !== 'user') return;
      this.preview.set([]);
      if (this.wantColor && tx.cmds.some((c) => c.type === 'setPalette')) { this.wantColor = false; this.colorIndex.set(this.store.sprite!.palette.colors.length - 1); }
      const added = tx.cmds.find((c) => c.type === 'addLayer');
      if (added && this.wantNewLayer) { this.wantNewLayer = false; this.layerSel.set(added.id); }
    };
    store.connect();
    const onSystem = () => this.systemLight.set(this.lightQuery!.matches);
    this.lightQuery?.addEventListener?.('change', onSystem); // follows the system while nothing is saved
    inject(DestroyRef).onDestroy(() => { this.lightQuery?.removeEventListener?.('change', onSystem); if (this.thumbTimer) clearTimeout(this.thumbTimer); });
    effect(() => { document.documentElement.dataset['theme'] = this.theme(); });
    effect(() => {
      // Drawer opened: move focus into it, once it is visible.
      if (this.drawer()) setTimeout(() => [...this.panel().nativeElement.querySelectorAll<HTMLElement>('button:not(:disabled), input, select')].find((el) => el.offsetParent)?.focus());
    });
    effect(() => {
      // Thumbnails follow the document, at most 4 times a second; the trailing redraw covers the end of AI playback.
      this.store.tick(); this.store.playing(); this.frame();
      untracked(() => this.scheduleThumbs());
    });
    effect(() => {
      this.theme(); // the checkerboard colours come from the theme
      this.store.tick();
      const a = this.animFrame(), anim = a !== null && a < this.frames().length ? a : null; // undo may remove frames mid-play
      const onion = anim === null && this.onion() ? onionFrames(this.frames().length, this.frame()) : [];
      this.draw(anim ?? this.frame(), this.preview(), this.dragRect() ?? this.store.selection(), onion);
    });
    effect(() => {
      // Rename: focus the name box and select its text when it appears.
      const el = this.nameInput()?.nativeElement;
      if (el) { el.focus(); el.select(); }
    });
    effect(() => {
      // Pixel-art import preview: the result, scaled up on a checkerboard.
      const art = this.pixelArt(), el = this.pixelCanvas()?.nativeElement;
      this.theme();
      if (!art || !el) return;
      const { width: w, height: h } = art, k = Math.max(1, Math.floor(320 / Math.max(w, h)));
      el.width = w * k; el.height = h * k;
      const ctx = el.getContext('2d')!;
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const p = art.pixels[y * w + x];
        ctx.fillStyle = p >= 0 ? art.colors[p] : (x + y) % 2 ? cssVar('--check-b') : cssVar('--check-a');
        ctx.fillRect(x * k, y * k, k, k);
      }
    });
    effect(() => {
      const w = this.libWait;
      if (w && this.store.library()?.some((e) => e.keyword === w.keyword && !e.builtin)) { this.libWait = null; untracked(w.done); }
    });
    effect(() => {
      // Library tab preview: frame 0 of the selected link's sprite, scaled up on a checkerboard.
      const s = this.libSprite(), el = this.libCanvas()?.nativeElement;
      this.theme();
      if (!s || typeof s === 'string' || !el) return;
      const k = Math.max(1, Math.floor(256 / Math.max(s.width, s.height)));
      el.width = s.width * k; el.height = s.height * k;
      const ctx = el.getContext('2d')!, off = new OffscreenCanvas(s.width, s.height);
      for (let y = 0; y < s.height; y++) for (let x = 0; x < s.width; x++) {
        ctx.fillStyle = (x + y) % 2 ? cssVar('--check-b') : cssVar('--check-a');
        ctx.fillRect(x * k, y * k, k, k);
      }
      off.getContext('2d')!.putImageData(new ImageData(render(s, 0) as Uint8ClampedArray<ArrayBuffer>, s.width, s.height), 0, 0);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(off, 0, 0, el.width, el.height);
    });
    effect(() => {
      // Keep the colour index inside the palette.
      const n = this.palette().length;
      if (n && this.colorIndex() >= n) this.colorIndex.set(n - 1);
    });
  }

  // ---- canvas

  private draw(frame: number, preview: PixelPoint[], sel: Rect | null, onion: number[] = []): void {
    const s = this.store.sprite;
    const canvas = this.canvas().nativeElement;
    if (!s) return;
    const z = this.zoomLevel();
    const w = s.width * z, h = s.height * z;
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const ctx = canvas.getContext('2d')!;

    // Checkerboard shows transparency.
    const c = Math.max(4, z / 2);
    // One pattern fill, not a fillRect per square (a 4096 px canvas would need ~260k of them).
    const tile = new OffscreenCanvas(2 * c, 2 * c), t = tile.getContext('2d')!;
    t.fillStyle = cssVar('--check-a'); t.fillRect(0, 0, 2 * c, 2 * c);
    t.fillStyle = cssVar('--check-b'); t.fillRect(c, 0, c, c); t.fillRect(0, c, c, c);
    ctx.fillStyle = ctx.createPattern(tile, 'repeat')!;
    ctx.fillRect(0, 0, w, h);

    if (this.off?.width !== s.width || this.off.height !== s.height) this.off = new OffscreenCanvas(s.width, s.height);
    const off = this.off;
    ctx.imageSmoothingEnabled = false;
    const blit = (f: number, alpha: number) => {
      off.getContext('2d')!.putImageData(new ImageData(render(s, f) as Uint8ClampedArray<ArrayBuffer>, s.width, s.height), 0, 0);
      ctx.globalAlpha = alpha;
      ctx.drawImage(off, 0, 0, w, h);
      ctx.globalAlpha = 1;
    };
    for (const f of onion) blit(f, 0.3); // neighbours faded under the current frame
    blit(frame, 1);

    for (const p of preview) {
      ctx.fillStyle = p.index === 0 ? 'rgba(255,255,255,0.7)' : s.palette.colors[p.index];
      ctx.fillRect(p.x * z, p.y * z, z, z);
    }

    if (z >= 6) {
      ctx.strokeStyle = cssVar('--grid');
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
    if (!s || !layer || e.button !== 0 || this.panMode()) return; // Space or the Pan tool: dragging pans instead (panDown)
    if (e.pointerType === 'touch' && this.touches.size) return; // a second finger starts a pinch, not a stroke
    this.tap = null;
    if (e.pointerType === 'touch' && !e.altKey && ['zoom', 'picker', 'fill'].includes(this.tool())) { this.tap = { tool: this.tool(), p: this.cell(e) }; return; }
    if (this.tool() === 'zoom') { this.zoomBy(e.altKey ? -1 : 1); return; }
    this.animFrame.set(null); // drawing stops playback, so you always draw on the frame you see
    const p = this.cell(e), frame = this.frame();
    const tool = this.tool();
    if (tool === 'select') {
      (e.target as Element).setPointerCapture(e.pointerId);
      this.dragStart = p;
      this.dragRect.set(rectOf(p, p));
      return;
    }
    if (tool === 'picker' || e.altKey) { this.colorIndex.set(pickVisible(s, frame, p.x, p.y)); return; } // Alt+click picks with any tool
    if (layer.locked) { this.store.error.set(`layer "${layer.name}" is locked`); return; }
    if (tool === 'fill') {
      this.fillAt(p);
      return;
    }
    (e.target as Element).setPointerCapture(e.pointerId);
    if (tool === 'line' || tool === 'rect' || tool === 'ellipse') {
      this.shape = new ShapeDrag(this.store, { tool, layerId: layer.id, frame, index: this.colorIndex(), brush: this.brush(), filled: this.filled(), w: s.width, h: s.height }, p);
      this.preview.set(this.shape.points());
      return;
    }
    this.store.send({ type: 'lock' });
    this.stroke = { last: p, cells: linePoints(p, p) };
    this.preview.set(this.strokePoints());
  }

  private strokePoints(): PixelPoint[] {
    const s = this.store.sprite!;
    return paintPoints(stamp(this.stroke!.cells, this.brush()), this.index(), s.width, s.height);
  }

  move(e: PointerEvent): void {
    const s = this.store.sprite, layer = this.layer();
    if (this.dragStart && s) { this.dragRect.set(rectOf(this.dragStart, this.cell(e))); return; }
    if (this.shape) { this.shape.move(this.cell(e), e.shiftKey); this.preview.set(this.shape.points()); return; }
    if (!this.stroke || !s || !layer) return;
    const p = this.cell(e);
    if (p.x === this.stroke.last.x && p.y === this.stroke.last.y) return;
    this.stroke.cells.push(...linePoints(this.stroke.last, p));
    this.stroke.last = p;
    this.preview.set(this.strokePoints());
  }

  up(): void {
    const t = this.tap;
    this.tap = null;
    if (t) this.runTap(t.tool, t.p);
    this.endDrag(true);
  }

  private fillAt(p: Point): void {
    const layer = this.layer();
    if (layer) this.submit(`fill ${p.x},${p.y} #${this.colorIndex()}`, [{ type: 'fill', layerId: layer.id, frame: this.frame(), x: p.x, y: p.y, index: this.colorIndex() }]);
  }

  /** The touch version of a click with Zoom, Picker or Fill: the same as in down(), run on release. */
  private runTap(tool: Tool, p: Point): void {
    const s = this.store.sprite, layer = this.layer();
    if (!s || !layer) return;
    if (tool === 'zoom') { this.zoomBy(1); return; }
    this.animFrame.set(null);
    if (tool === 'picker') { this.colorIndex.set(pickVisible(s, this.frame(), p.x, p.y)); return; }
    if (layer.locked) { this.store.error.set(`layer "${layer.name}" is locked`); return; }
    this.fillAt(p);
  }

  /** Ends whatever drag is running; does nothing when none is, so the lostpointercapture after a pointerup is harmless.
   *  commit false (pointercancel) sends nothing but the unlock. Also called when the window loses focus. */
  endDrag(commit: boolean): void {
    if (!commit) this.tap = null;
    const drag = this.dragRect();
    if (this.dragStart) {
      this.dragStart = null;
      this.dragRect.set(null);
      if (commit) this.store.send({ type: 'select', rect: drag }); // the server clamps it to the sprite
      return;
    }
    if (this.shape) { // submit goes before the unlock inside finish; the preview stays until the server echoes it
      const sh = this.shape;
      this.shape = null;
      if (commit) this.submitShape(sh); else { sh.cancel(); this.preview.set([]); }
      return;
    }
    const layer = this.layer();
    if (!this.stroke) return;
    const points = commit && layer ? this.strokePoints() : [];
    this.stroke = null;
    // Submit before unlocking, so a waiting AI call cannot slip in ahead of the stroke.
    // Preview stays until the server echoes the stroke back (store.onApplied).
    if (!points.length) this.preview.set([]);
    if (points.length) this.submit(`${this.tool()} x${points.length} #${this.index()}`, [strokeCmd(points, layer!.id, this.frame())]);
    this.store.send({ type: 'unlock' });
  }

  private submitShape(sh: ShapeDrag): void { this.store.error.set(null); sh.finish(); if (!sh.points().length) this.preview.set([]); }

  private index(): number { return this.tool() === 'eraser' ? 0 : this.colorIndex(); }

  private submit(label: string, cmds: Cmd[]): void {
    this.store.error.set(null);
    this.store.submit(label, cmds);
  }

  // ---- panels

  private readonly helpDlg = viewChild.required<ElementRef<HTMLDialogElement>>('helpDlg');
  openHelp(): void { this.helpDlg().nativeElement.showModal(); }
  setBrush(v: string): void { const n = clampBrush(v); if (n) this.brush.set(n); }

  /** "#rrggbb" or "rrggbb" typed in the hex box sets the current slot (nothing sent if invalid or unchanged). */
  setHex(v: string): void {
    const c = parseHex(v);
    if (c && this.colorIndex() > 0 && c !== this.palette()[this.colorIndex()].toLowerCase()) this.editColor(this.colorIndex(), c);
  }

  /** "+": a new palette slot holding the current colour, which becomes the current one. */
  addColor(): void {
    const cmd = addColorCmd(this.palette(), this.colorIndex());
    if (!cmd) { if (this.palette().length >= 256) this.store.error.set('the palette is full (256 colours)'); return; }
    this.wantColor = true;
    this.submit('add palette colour', [cmd]);
  }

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
    if (s) download(new Blob([serializeSprite(s)], { type: 'application/json' }), 'sprite.json');
  }

  exportAseprite(): void {
    const s = this.store.sprite;
    if (s) download(new Blob([toAseprite(s) as BlobPart], { type: 'application/octet-stream' }), 'sprite.aseprite');
  }

  /** All frames side by side as a 1x PNG (the same image as the export_sprite_sheet tool at scale 1). */
  exportSheet(): void {
    const s = this.store.sprite;
    if (!s) return;
    const { data, width, height } = renderSheet(s);
    const c = new OffscreenCanvas(width, height);
    c.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
    void c.convertToBlob({ type: 'image/png' }).then((b) => download(b, 'sheet.png'));
  }

  // ---- animation (view-only: nothing is sent to the server)

  togglePlay(): void {
    if (this.animFrame() !== null) { this.animFrame.set(null); return; }
    const start = performance.now();
    const step = (now: number) => {
      const s = this.store.sprite;
      if (this.animFrame() === null || !s) return; // stopped
      this.animFrame.set(frameAt(s.frames.map((f) => f.duration), now - start));
      requestAnimationFrame(step);
    };
    this.animFrame.set(0);
    requestAnimationFrame(step);
  }

  readonly anchors = ANCHORS;
  readonly dims = computed(() => (this.store.tick(), { w: this.store.sprite?.width ?? 0, h: this.store.sprite?.height ?? 0 }));
  readonly anchor = signal<Anchor>('center');

  // ---- view zoom (view-only); null = fit the sprite to about 1024 px
  readonly zoom = signal<number | null>(null);
  // Clamped every time, so a zoom chosen on a small sprite cannot blow up after a resize or Open.
  readonly zoomLevel = computed(() => {
    const d = this.dims(), size = { width: d.w, height: d.h };
    return d.w ? Math.min(this.zoom() ?? zoomFor(size), maxZoom(size)) : 1;
  });
  private wheelZoom = 0; // pinch/ctrl+wheel deltas add up until they pass one step
  zoomBy(dir: 1 | -1): void {
    const d = this.dims();
    if (!d.w) return;
    const from = this.zoomLevel(), to = stepZoom(from, dir, { width: d.w, height: d.h });
    // Scale the pan offset too, so the spot at the centre of the screen stays there.
    this.panX.update((x) => Math.round((x * to) / from));
    this.panY.update((y) => Math.round((y * to) / from));
    this.zoom.set(to);
  }
  /** Fit: automatic zoom, canvas back in the middle. */
  fit(): void { this.zoom.set(null); this.panX.set(0); this.panY.set(0); }
  wheel(e: WheelEvent): void {
    e.preventDefault();
    const px = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? 400 : 1; // Firefox wheels report lines
    if (e.ctrlKey || e.metaKey) {
      this.wheelZoom += e.deltaY * px;
      if (Math.abs(this.wheelZoom) >= 50) { this.zoomBy(this.wheelZoom < 0 ? 1 : -1); this.wheelZoom = 0; }
      return;
    }
    this.panX.update((x) => x - e.deltaX * px); // plain wheel / trackpad moves the canvas
    this.panY.update((y) => y - e.deltaY * px);
  }

  // ---- canvas size: common square sizes or custom
  readonly sizePresets = [16, 32, 48, 64, 128, 256];
  readonly sizeChoice = signal<string | null>(null); // null = follow the current size
  readonly sizeValue = computed(() => {
    const d = this.dims();
    return this.sizeChoice() ?? (d.w === d.h && this.sizePresets.includes(d.w) ? String(d.w) : 'custom');
  });

  resize(w: string, h: string): void {
    this.sizeChoice.set(null);
    const s = this.store.sprite, width = Number(w), height = Number(h);
    if (!s || !Number.isInteger(width) || !Number.isInteger(height)) return;
    if (width === s.width && height === s.height) return;
    this.submit(`resize canvas ${width}x${height} (${this.anchor()})`, [resizeCmd(s, width, height, this.anchor())]);
  }

  setDuration(frame: number, value: string): void {
    const duration = Number(value);
    if (Number.isInteger(duration) && duration >= 1) this.submit(`frame ${frame} duration ${duration} ms`, [{ type: 'setFrameDuration', frame, duration }]);
  }

  async open(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = ''; // so picking the same file again still fires change
    if (!file) return;
    if (this.store.history().length && !confirm('Open replaces the sprite and clears the undo history. Continue?')) return;
    this.store.error.set(null);
    this.store.send({ type: 'load', text: await file.text() });
  }

  // ---- import pixel art: a dialog with a preview; the result is sent as an ordinary Open (load)
  private readonly pixelDlg = viewChild.required<ElementRef<HTMLDialogElement>>('pixelDlg');
  private readonly pixelCanvas = viewChild<ElementRef<HTMLCanvasElement>>('pixelPreview');
  readonly pixelSrc = signal<{ name: string; image: Rgba } | null>(null);
  readonly pixelErr = signal<string | null>(null);
  /** Same advice as the server's PROMPT_TIP: the skill-like MCP prompt that recreates an image by hand. */
  readonly promptTip = 'Tip: for a closer result or a particular style, ask Claude to use the "pixel_art_from_image" prompt '
    + '(in Claude Code: /mcp__ahpixeleditor__pixel_art_from_image), and tell it the style you want.';
  readonly pixelColors = signal(40);
  readonly pixelBg = signal(true);
  readonly pixelSize = signal<number | null>(null); // null = detect
  /** Grid detection is the slow step, so it only reruns when the image changes. */
  private readonly pixelGrid = computed(() => { const src = this.pixelSrc(); return src ? detectGrid(src.image) : null; });
  readonly pixelResult = computed((): PixelArt | string | null => {
    const src = this.pixelSrc();
    if (!src) return null;
    try {
      return pixelArtFromImage(src.image, {
        maxColors: this.pixelColors(), removeBackground: this.pixelBg(), pixelSize: this.pixelSize() ?? undefined, detected: this.pixelGrid(),
      });
    } catch (e) { return (e as Error).message; }
  });
  readonly pixelArt = computed(() => { const r = this.pixelResult(); return r && typeof r !== 'string' ? r : null; });
  readonly pixelError = computed(() => { const r = this.pixelResult(); return typeof r === 'string' ? r : null; });

  openPixelArt(): void { this.pixelDlg().nativeElement.showModal(); }
  closePixelArt(): void { this.pixelDlg().nativeElement.close(); }
  /** On every close (Cancel, Esc, Import): forget the image and the per-image settings. */
  resetPixelArt(): void { this.pixelSrc.set(null); this.pixelSize.set(null); this.pixelErr.set(null); }
  setPixelSize(v: string): void { const n = Number(v); this.pixelSize.set(v.trim() && n >= 1 && n <= 256 ? n : null); }
  setPixelColors(v: string): void { const n = Math.round(Number(v)); if (n >= 2 && n <= 247) this.pixelColors.set(n); }

  async choosePixelFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (!file) return;
    this.pixelErr.set(null);
    let bmp: ImageBitmap;
    try { bmp = await createImageBitmap(file); } catch { this.pixelErr.set('this browser cannot read that image'); return; }
    if (bmp.width > 4096 || bmp.height > 4096) { bmp.close(); this.pixelErr.set(`image is ${bmp.width}×${bmp.height}; the limit is 4096 px per side`); return; }
    const c = new OffscreenCanvas(bmp.width, bmp.height), ctx = c.getContext('2d')!;
    ctx.drawImage(bmp, 0, 0);
    const { width, height } = bmp;
    bmp.close();
    const px = ctx.getImageData(0, 0, width, height).data;
    this.pixelSrc.set({ name: file.name.replace(/[.][^.]*$/, '') || 'image', image: { width, height, data: new Uint8Array(px.buffer, px.byteOffset, px.length) } });
  }

  importPixelArt(): void {
    const art = this.pixelArt(), src = this.pixelSrc();
    if (!art || !src) return;
    if (this.store.history().length && !confirm('Importing replaces the sprite and clears the undo history. Continue?')) return;
    this.store.error.set(null);
    this.closePixelArt();
    this.store.send({ type: 'load', text: serializeSprite(spriteFromPixelArt(art, src.name)) });
  }

  readonly renaming = signal<string | null>(null); // id of the layer whose name is being edited
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('nameInput');
  rename(layerId: string, name: string): void {
    if (this.renaming() !== layerId) return; // Enter then blur: only the first one counts
    this.renaming.set(null);
    const old = this.layers().find((l) => l.id === layerId)?.name, next = name.trim().slice(0, 200);
    if (next && next !== old) this.submit(`rename layer ${old} to ${next}`, [{ type: 'setLayerProps', layerId, name: next }]);
  }

  removeLayer(layerId: string, name: string): void { this.submit(`delete layer ${name}`, [{ type: 'removeLayer', layerId }]); }

  clearSelection(): void { this.store.send({ type: 'select', rect: null }); }

  // ---- Library tab (decision 27): the keyword library on the server's disk; never the document, no undo step
  readonly tab = signal<'editor' | 'library'>('editor');
  readonly libFilter = signal('');
  readonly libSel = signal<string | null>(null);
  readonly libSource = signal<'current' | 'file' | 'none'>('current');
  readonly libFile = signal<{ name: string; text: string } | null>(null);
  private readonly libCanvas = viewChild<ElementRef<HTMLCanvasElement>>('libPreview');
  private readonly libEntries = computed(() => {
    const q = this.libFilter().trim().toLowerCase();
    return (this.store.library() ?? []).filter((e) => !q || e.keyword.includes(q) || e.description.toLowerCase().includes(q));
  });
  readonly libMine = computed(() => this.libEntries().filter((e) => !e.builtin));
  readonly libBuiltin = computed(() => this.libEntries().filter((e) => e.builtin));
  readonly libEntry = computed(() => this.store.library()?.find((e) => e.keyword === this.libSel()));
  readonly libItem = computed(() => { const i = this.store.libraryItem(); return i && i.keyword === this.libSel() ? i : null; });
  /** The selected link's sprite, or the reason it cannot be shown. */
  readonly libSprite = computed(() => {
    const text = this.libItem()?.sprite;
    if (!text) return null;
    try { return deserializeSprite(text); } catch (e) { return (e as Error).message; }
  });

  openTab(tab: 'editor' | 'library'): void {
    this.tab.set(tab);
    this.drawer.set(false);
    if (tab === 'library') this.store.send({ type: 'library.list' }); // Claude may have changed it since
  }

  selectLib(keyword: string): void {
    this.libSel.set(keyword);
    this.store.send({ type: 'library.get', keyword });
  }

  async chooseLibFile(input: HTMLInputElement): Promise<void> {
    const file = input.files?.[0];
    input.value = '';
    if (file) this.libFile.set({ name: file.name, text: await file.text() }); // the server checks it
  }

  addLib(kwIn: HTMLInputElement, descIn: HTMLTextAreaElement): void {
    const keyword = normalizeKeyword(kwIn.value), description = descIn.value, src = this.libSource(), s = this.store.sprite;
    const sprite = src === 'current' ? (s ? serializeSprite(s) : undefined) : src === 'file' ? this.libFile()?.text : undefined;
    if (src !== 'none' && !sprite) { this.store.error.set(src === 'file' ? 'choose a .json file first' : 'no sprite to save'); return; }
    if (!keyword || !description.trim()) { this.store.error.set('a link needs a keyword and a description'); return; }
    if (this.store.library()?.some((e) => e.keyword === keyword && !e.builtin) && !confirm(`"${keyword}" is already in your library. Replace it?`)) return;
    this.store.error.set(null);
    this.store.send({ type: 'library.link', keyword, description, sprite }); // the server checks keyword, description and sprite
    // On a refusal the server's error is shown and the form is kept.
    this.libWait = { keyword, done: () => { this.libFile.set(null); kwIn.value = descIn.value = ''; this.selectLib(keyword); } };
  }

  saveLib(keyword: string, newKeyword: string, description: string): void {
    this.store.error.set(null);
    const to = normalizeKeyword(newKeyword);
    this.store.send({ type: 'library.link', keyword, description }); // keeps the sprite and image
    if (to && to !== keyword) {
      this.store.send({ type: 'library.rename', keyword, to });
      this.libWait = { keyword: to, done: () => this.libSel.set(to) };
    }
  }

  /** Runs once a library reply lists the keyword just added or renamed. */
  private libWait: { keyword: string; done: () => void } | null = null;

  replaceLibSprite(keyword: string, description: string): void {
    const s = this.store.sprite;
    if (!s || !confirm(`Replace the sprite of "${keyword}" with the current sprite?`)) return;
    this.store.send({ type: 'library.link', keyword, description, sprite: serializeSprite(s) });
    this.store.send({ type: 'library.get', keyword });
  }

  deleteLib(keyword: string): void {
    if (!confirm(`Delete "${keyword}" and its files from your library?`)) return;
    this.store.send({ type: 'library.unlink', keyword });
    if (this.libSel() === keyword) this.libSel.set(null);
  }

  /** Off: the link stays in the library but Claude and search skip it. */
  enableLib(keyword: string, enabled: boolean): void {
    this.store.send({ type: 'library.enable', keyword, enabled });
    this.store.send({ type: 'library.list' }); // if the server refuses, this puts the ticked-by-the-browser checkbox back
  }

  /** Anchors of the open document when it is a kit base opened from the Library tab, else null (family defaults by canvas size).
   *  Set when the server's snapshot of that load arrives (onSnapshot), so any other load (a file, an import, Claude) resets them. */
  private baseAnchors: Anchors | null = null;
  private pendingAnchors: Anchors | null = null;

  /** Pastes the selected link's sprite into new layers of the open sprite, one undo step (like paste_sprite).
   *  A kit part lands on its pin's anchor; anything else is centred. A "back" layer goes under a layer named "body". */
  pasteLibSprite(): void {
    const src = this.libSprite(), target = this.store.sprite, e = this.libEntry();
    if (!src || typeof src === 'string' || !target || !e) return;
    try {
      const { cmds, x, y } = libPasteCmds(target, src, e.description, this.frame(), this.baseAnchors);
      this.store.error.set(null);
      this.submit(`paste ${e.keyword} at ${x},${y}`, cmds);
      this.openTab('editor');
    } catch (err) { this.store.error.set(`${e.keyword}: ${(err as Error).message}`); }
  }

  /** Moves a layer up (+1, towards the top) or down (-1) in the stack; undoable. */
  moveLayer(layerId: string, delta: number): void {
    const layers = this.store.sprite?.layers ?? [], from = layers.findIndex((l) => l.id === layerId), to = from + delta;
    if (from < 0 || to < 0 || to >= layers.length) return;
    this.submit(`move layer ${layers[from].name} ${delta > 0 ? 'up' : 'down'}`, [{ type: 'moveLayer', layerId, index: to }]);
  }

  openLibSprite(): void {
    const text = this.libItem()?.sprite;
    if (!text) return;
    if (this.store.history().length && !confirm('Opening replaces the sprite and clears the undo history. Continue?')) return;
    this.store.error.set(null);
    this.store.send({ type: 'load', text });
    this.pendingAnchors = parseAnchors(this.libEntry()?.description ?? '');
    this.tab.set('editor');
  }

  panDown(e: PointerEvent, stage: HTMLElement): void {
    if (e.pointerType === 'touch') {
      this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (this.touches.size === 2) { // the first finger may have started a stroke: drop it, then pan and zoom the view
        this.endDrag(false); // also drops a waiting tap
        this.pan = null; this.panning.set(false);
        this.gesture = this.measure();
        return;
      }
    }
    if (e.button !== 1 && !(e.button === 0 && this.panMode())) return;
    e.preventDefault(); // middle button would otherwise start the browser's autoscroll
    stage.setPointerCapture(e.pointerId);
    this.pan = { x: e.clientX, y: e.clientY, ox: this.panX(), oy: this.panY() };
    this.panning.set(true);
  }
  panMove(e: PointerEvent): void {
    if (this.touches.has(e.pointerId)) this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.gesture && this.touches.size === 2) {
      const now = this.measure(), g = this.gesture, step = pinchStep(g.dist, now.dist);
      this.panX.update((x) => x + now.x - g.x);
      this.panY.update((y) => y + now.y - g.y);
      if (step) this.zoomBy(step);
      this.gesture = { dist: step ? now.dist : g.dist, x: now.x, y: now.y };
      return;
    }
    if (!this.pan) return;
    this.panX.set(this.pan.ox + e.clientX - this.pan.x);
    this.panY.set(this.pan.oy + e.clientY - this.pan.y);
  }
  panUp(e: PointerEvent): void {
    this.touches.delete(e.pointerId);
    if (this.touches.size < 2) this.gesture = null;
    this.pan = null; this.panning.set(false);
  }
  /** Distance between the two fingers and the point halfway between them. */
  private measure(): { dist: number; x: number; y: number } {
    const [a, b] = [...this.touches.values()];
    return { dist: Math.hypot(a.x - b.x, a.y - b.y), x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  }

  // ---- theme and thumbnails
  toggleTheme(): void {
    const c = nextChoice(this.themeChoice(), this.systemLight());
    this.themeChoice.set(c);
    storeChoice(storage(), c);
  }

  frameDuration(f: number): number { return this.store.sprite?.frames[f]?.duration ?? 100; }

  private scheduleThumbs(): void {
    const delay = thumbDelay(this.thumbAt, performance.now(), this.thumbTimer !== null);
    if (delay === null) return;
    if (!delay) this.drawThumbs();
    else this.thumbTimer = setTimeout(() => { this.thumbTimer = null; this.drawThumbs(); }, delay);
  }

  private drawThumbs(): void {
    const s = this.store.sprite;
    this.thumbAt = performance.now();
    if (!s) return;
    const { w, h } = thumbSize(s.width, s.height);
    const url = (sp: typeof s, frame: number): string => {
      const full = document.createElement('canvas');
      full.width = s.width; full.height = s.height;
      full.getContext('2d')!.putImageData(new ImageData(render(sp, frame) as Uint8ClampedArray<ArrayBuffer>, s.width, s.height), 0, 0);
      if (w === s.width && h === s.height) return full.toDataURL();
      const small = document.createElement('canvas');
      small.width = w; small.height = h;
      const ctx = small.getContext('2d')!;
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(full, 0, 0, w, h);
      return small.toDataURL();
    };
    const frame = Math.min(this.frameSel(), s.frames.length - 1);
    this.thumbs.set({
      layers: Object.fromEntries(s.layers.map((l) => [l.id, url({ ...s, layers: [{ ...l, visible: true }] }, frame)])),
      frames: s.frames.map((_, i) => url(s, i)),
    });
  }

  @HostListener('window:keyup', ['$event'])
  keyUp(e: KeyboardEvent): void {
    if (e.key === ' ') this.spaceHeld.set(false);
    if (e.key === 'Shift' && this.shape) { this.shape.setShift(false); this.preview.set(this.shape.points()); }
  }
  @HostListener('document:click', ['$event'])
  outside(e: MouseEvent): void { if (!(e.target as Element).closest('.menu')) this.menu().nativeElement.open = false; }
  @HostListener('window:blur')
  blur(): void { this.spaceHeld.set(false); this.touches.clear(); this.gesture = null; this.tap = null; this.endDrag(true); } // a keyup we never saw (switched windows)

  @HostListener('window:keydown', ['$event'])
  key(e: KeyboardEvent): void {
    if (e.key === 'Escape' && !(e.target as Element).closest('dialog')) {
      const menu = this.menu().nativeElement;
      if (menu.open) { menu.open = false; menu.querySelector('summary')?.focus(); return; }
      if (this.drawer()) { this.drawer.set(false); this.drawerBtn().nativeElement.focus(); return; }
    }
    if (this.tab() === 'library' || (e.target as Element).closest('dialog, textarea, input:not([type=checkbox], [type=color])') || e.altKey) return;
    if (e.key === 'Shift' && this.shape) { this.shape.setShift(true); this.preview.set(this.shape.points()); return; }
    if (e.key === ' ') {
      if ((e.target as Element).closest('button, select, input, textarea, summary, [contenteditable]')) return; // keep Space for the focused control
      e.preventDefault(); // no page scroll
      if (!this.stroke && !this.dragStart && !this.shape) this.spaceHeld.set(true);
      return;
    }
    const k = e.key.toLowerCase();
    if (k === 'escape' && this.shape) { this.shape.cancel(); this.shape = null; this.preview.set([]); return; }
    if (k === 'escape' && (this.store.selection() || this.dragStart)) {
      this.dragStart = null; // so the pointerup of a drag in progress doesn't set it again
      this.dragRect.set(null);
      this.clearSelection();
      return;
    }
    if (e.ctrlKey || e.metaKey) {
      if (k === 'z' && !e.shiftKey) { e.preventDefault(); this.store.send({ type: 'undo' }); }
      else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); this.store.send({ type: 'redo' }); }
      // Ctrl/Cmd + = - 0 zoom the canvas instead of the browser page.
      else if (k === '=' || k === '+') { e.preventDefault(); this.zoomBy(1); }
      else if (k === '-') { e.preventDefault(); this.zoomBy(-1); }
      else if (k === '0') { e.preventDefault(); this.fit(); }
      return;
    }
    if (k === '+' || k === '=') { this.zoomBy(1); return; }
    if (k === '-') { this.zoomBy(-1); return; }
    if (k === '0') { this.fit(); return; }
    if (k === 'f') { this.filled.update((f) => !f); return; }
    if (k === '[' || k === ']') { this.brush.update((b) => Math.max(1, Math.min(BRUSH_MAX, b + (k === ']' ? 1 : -1)))); return; }
    if (e.key === '?') { this.helpDlg().nativeElement.showModal(); return; }
    const t = this.tools.find((t) => t.key.toLowerCase() === k);
    if (t) this.tool.set(t.id);
  }
}

/** The value of a theme CSS variable (the canvas is painted by script, so it reads the colours from the stylesheet). */
function cssVar(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

/** localStorage, or undefined where the browser blocks it (a sandboxed frame throws on access). */
function storage(): Storage | undefined {
  try { return localStorage; } catch { return undefined; }
}

function download(blob: Blob, name: string): void {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 0); // revoking at once can cancel the download
}

/** Rectangle covering both cells, inclusive. */
function rectOf(a: Point, b: Point): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x) + 1, h: Math.abs(a.y - b.y) + 1 };
}
