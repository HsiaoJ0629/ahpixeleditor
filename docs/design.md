# ahpixeleditor: design

Status: 0.2.0 in progress (Phases 2-5 of the roadmap; decisions 14-17 and sections 8-10 plan Phases 3-6). Update this file whenever a decision changes. The roadmap (kept locally, not in the repo) holds the steps;
this file holds the reasons and the shapes other packages depend on.

Inspired by Aseprite. Everything here is described in our own words; Aseprite files are linked,
never quoted. Reference checkout used for research: an Aseprite shallow clone outside this repo.

---

## 1. What we learned from Aseprite (summary, own words)

| Area | Aseprite idea | Licence of that module | What we take |
|------|---------------|------------------------|--------------|
| Module layers ([src/README.md](https://github.com/aseprite/aseprite/blob/main/src/README.md)) | Strict levels: independent libs (undo, observable) → document model (`doc`) → render / file IO → `app` (UI, commands). Lower levels never include higher ones. | n/a | Same shape: `core` = doc + commands + history + render, no UI or network. `server` and `editor` sit on top and never import each other. |
| Document model ([src/doc](https://github.com/aseprite/aseprite/tree/main/src/doc)) | Sprite owns layers (a tree, with groups), frames, cels and per-frame palettes. A cel joins one layer and one frame and holds an image placed at an offset; cels can share image data ("linked cels"). Layers carry flags (visible, editable, background, ...), opacity, blend mode. Several colour modes. | MIT | The sprite / layer / frame / cel / image / palette vocabulary. We cut most of it (section 2). |
| Undo library ([aseprite/undo](https://github.com/aseprite/undo), `undo_history.h`) | A history of opaque undoable commands; the library keeps a tree of states so redo branches are not lost. | MIT | Only the idea of a history of objects with undo/redo. We use a plain linear stack (decision 1), no tree. |
| Commands ([src/app/cmd](https://github.com/aseprite/aseprite/tree/main/src/app/cmd), [cmd.h](https://github.com/aseprite/aseprite/blob/main/src/app/cmd.h)) | Each low-level change (add layer, set palette, copy region of pixels, ...) is a small object with execute/undo/redo, and it saves just enough state to reverse itself (e.g. the old pixels of the touched region). | Aseprite EULA (proprietary) | Idea only: small commands that store their own minimal undo data. |
| Transactions ([transaction.h](https://github.com/aseprite/aseprite/blob/main/src/app/transaction.h), [cmd_sequence.h](https://github.com/aseprite/aseprite/blob/main/src/app/cmd_sequence.h), [cmd_transaction.h](https://github.com/aseprite/aseprite/blob/main/src/app/cmd_transaction.h)) | A user action opens a labelled transaction; commands run one by one inside it; on success it is committed to history as a single step; if it is dropped without commit, every command already run is undone in reverse order. A sequence undoes its children in reverse and redoes them in order. | Aseprite EULA | Idea only: one labelled transaction = one undo step; all-or-nothing on failure. |
| Lua API ([aseprite/api](https://github.com/aseprite/api)) | Scripts build sprites (`Sprite()`, `newLayer`, `newEmptyFrame`), edit palettes (`Palette:setColor`), draw (`Image:drawPixel`, `app.useTool{tool=...}`), group work in `app.transaction(label, fn)`, and step history with `app.undo()`. | MIT (docs) | The tool list in section 4 mirrors these, adapted for a text-only caller. |

Licence note: `src/doc`, `src/render`, `src/dio` and the `undo` submodule have MIT headers;
`src/app` (including `cmd` and `transaction`) is under the Aseprite EULA. Default stays: we copy no
Aseprite code at all, MIT or not.

---

## 2. Data model (`packages/core`)

```ts
type Hex = string;            // "#rrggbb", lowercase after validation
interface Palette { colors: Hex[] }          // 1..256 entries; index 0 is always transparent
interface Image   { width: number; height: number; pixels: Uint8Array } // row-major, 1 byte = palette index
interface Layer   { id: string; name: string; visible: boolean; locked: boolean }
interface Frame   { duration: number }       // ms, integer >= 1, default 100
interface Cel     { layerId: string; frame: number; image: Image } // image is always sprite-sized
interface Sprite {
  width: number; height: number;             // 1..256 each
  colorMode: 'indexed';
  palette: Palette;
  layers: Layer[];                           // bottom to top
  frames: Frame[];                           // index = frame number, 0-based
  cels: Cel[];                               // exactly one per layer x frame
}
function createSprite(width: number, height: number, palette?: Hex[]): Sprite;
function getCel(sprite: Sprite, layerId: string, frame: number): Cel; // throws if missing
```

Rules
- Out-of-bounds pixel writes are skipped, never wrapped, never thrown.
- Palette indices above `colors.length - 1` are rejected (command throws before touching anything).
- `colors[0]` is stored (so palettes round-trip) but always renders transparent.
- Layer ids are server-generated strings (`"L1"`, `"L2"`, ...), unique for the sprite's lifetime;
  names need not be unique.
- Default palette when none is given: a fixed 16-colour palette of our own choosing, slot 0 transparent.

### How this differs from Aseprite, and why

| Aseprite | Ours | Why |
|----------|------|-----|
| RGB, grayscale, indexed, tilemap modes | Indexed only | Recolouring a palette slot recolours every pixel using it, which is the main "fix it afterwards" feature. One pixel format keeps every command simple. |
| Configurable transparent index | Index 0 is always transparent | One less setting for Claude to get wrong. |
| A palette per frame | One palette per sprite | Nobody asked for palette animation. |
| Cel image placed at an x/y offset, can be smaller than the sprite | Every cel image is sprite-sized, no offset (the `x, y` fields in the old ROADMAP were dropped) | No cel growing/cropping logic in any command. Sprites are small (≤ 256²), so memory is not a concern. |
| Cels may be missing (empty) or linked | Dense: one cel per layer × frame, never shared | Every drawing target exists; no aliasing bugs in undo. |
| Layer tree with groups, opacity, blend modes, background layer | Flat list; `visible` and `locked` only | Enough for "slime on its own layer". `locked` = Aseprite's "not editable". |
| Tags, slices, tilesets, selections, user data | None | Out of scope (selections in Later). |
| Lua frame numbers start at 1 | Frames, coordinates and palette indices are 0-based everywhere (MCP included) | One convention across core, server, editor and the tools. |

---

## 3. Commands, transactions, history

### 3.1 Commands are plain data

A command is a JSON-serialisable object. It describes intent; `core` turns it into changes.

```ts
type Point = { x: number; y: number };
type Cmd =
  | { type: 'setPixels';  layerId: string; frame: number; points: (Point & { index: number })[] }
  | { type: 'pixelMap';   layerId: string; frame: number; x: number; y: number; rows: string[]; legend: Record<string, number> }
  | { type: 'line';       layerId: string; frame: number; from: Point; to: Point; index: number }
  | { type: 'rect';       layerId: string; frame: number; x: number; y: number; w: number; h: number; index: number; filled: boolean }
  | { type: 'fill';       layerId: string; frame: number; x: number; y: number; index: number }
  | { type: 'setPaletteColor'; index: number; color: Hex }
  | { type: 'setPalette'; colors: Hex[] }
  | { type: 'addLayer';   id: string; name: string }          // added on top, with an empty cel per frame
  | { type: 'addFrame';   duration: number; copy: boolean }   // appended; copy=false: empty cels, copy=true: copies of the last frame's cels
  | { type: 'setLayerProps'; layerId: string; name?: string; visible?: boolean; locked?: boolean };
```

Changes to ROADMAP 1.2: added `setPalette` (needed by the `set_palette` tool, which may change the
palette length) and `setLayerProps` (the editor's visible/locked toggles must be commands too,
because nothing else may change the document).

### 3.2 Execute and undo

```ts
// Pixels a drawing command would write, in drawing order, already clipped to the sprite.
// Pure: reads the sprite, never changes it. Empty for non-drawing commands. The editor uses it for playback.
function resolvePixels(sprite: Sprite, cmd: Cmd): { x: number; y: number; index: number }[];

type PixelChange = { x: number; y: number; before: number; after: number };
type UndoData =
  | { kind: 'pixels'; layerId: string; frame: number; changes: PixelChange[] } // only pixels that actually changed
  | { kind: 'paletteColor'; index: number; before: Hex }
  | { kind: 'palette'; before: Hex[]; cleared: { layerId: string; frame: number; changes: PixelChange[] }[] }
  | { kind: 'addLayer'; id: string }
  | { kind: 'addFrame'; frame: number }
  | { kind: 'layerProps'; layerId: string; before: Partial<Layer> };

function executeCmd(sprite: Sprite, cmd: Cmd): UndoData;   // validates first, throws on bad input
function undoCmd(sprite: Sprite, undo: UndoData): void;
```

- All pixel commands share one path: `resolvePixels` (clipped) → write → record
  `{before, after}` for pixels whose value changed. So undo data is exactly "the old indices of the
  pixels it changed", as the ROADMAP asks.
- `line`: Bresenham, both ends included. `rect`: outline or filled, `w`/`h` ≥ 1. `fill`:
  4-connected flood on the target cel only; filling with the colour already there is a no-op.
  `pixelMap`: `.` and space skip; every other char must be in `legend`.
- A command on a locked layer throws (`setLayerProps` itself is allowed, so a layer can be unlocked).
  Drawing on a hidden layer is allowed.
- Redo re-executes the command. That is safe because redo only happens from the exact state the
  command first ran on (linear history), so `fill` resolves to the same pixels.
- `setPalette` that shrinks the palette: pixels using a removed index are set to 0 and recorded,
  so undo restores them. (Simplest rule that keeps the "index < length" invariant.)
- Locks guard drawing only. Palette commands are sprite-wide and ignore locks (a shrink clears
  locked layers too). A revert that touches a locked layer fails as a whole with the "locked"
  error; the user unlocks and retries.
- A bad palette index throws even when every pixel is off-canvas. `line` endpoints must lie in
  -4096..4096 so a far-off point cannot make the walk run forever; `rect` loops only over the
  on-canvas part, so huge `w`/`h` are fine.

### 3.3 Transactions

```ts
type Author = 'ai' | 'user';
interface Transaction { id: number; label: string; author: Author; cmds: Cmd[] }
```

- One MCP tool call builds one transaction with `author: 'ai'` and a readable label
  (`"rect 4,4 12x12 #3"`). One user stroke / click / panel action builds one with `author: 'user'`.
- The server assigns `id` (counter) and `author`; it never trusts an author sent by the editor.
- The server also overwrites every `addLayer.id` in a submitted transaction with a fresh id of its
  own, so the editor cannot pick, reuse or collide layer ids.
- All or nothing: commands run in order; if one throws, the ones already run are undone in reverse
  order, nothing is pushed to history, and the error goes back to the caller.
- An empty transaction (no pixel actually changed) is still recorded, so "one call = one step"
  holds and undo counts stay predictable.

### 3.4 History

```ts
interface Entry { tx: Transaction; undo: UndoData[] }
class History {
  constructor(sprite: Sprite);
  apply(tx: Transaction): Entry;   // all-or-nothing; clears the redo stack
  undo(): Entry | undefined;       // newest entry, whoever wrote it
  redo(): Entry | undefined;
  entries(): readonly Entry[];     // undo stack, oldest first
  canRedo(): boolean;
  on(event: 'applied' | 'undone' | 'redone', fn: (e: Entry) => void): () => void;
}
function revertOf(entry: Entry, sprite: Sprite): Transaction | null; // id/author filled in by caller
```

- One shared linear stack for AI and user (decision 1). A new transaction clears redo. No size limit
  for now (sprites are tiny; the document dies with the session anyway).
- Revert last AI step (decision 2): the server finds the newest `author: 'ai'` entry in the undo
  stack and calls `revertOf`. It builds `setPixels` / `setPaletteColor` commands that put back
  `before` only where the sprite still holds that entry's `after`. User changes since then are left
  alone. Structural undo data (`addLayer`, `addFrame`, `layerProps`, `palette`) is not reverted; use
  undo for those. If nothing would change, `revertOf` returns `null` and the server reports
  "nothing to revert". Reverting again targets the same AI entry (and finds nothing); reaching older
  AI steps is not supported yet.
- Events use a tiny observer list in `core` (no dependency).

---

## 4. MCP tools

Common rules
- Drawing tools take optional `layer` (id or name) and `frame`; default is the server's current
  layer/frame. The current layer/frame is server session state for the AI, not part of the document,
  and separate from whatever layer the user has selected in the editor.
- Every tool that changes the sprite = exactly one transaction, `author: 'ai'`. While the user holds
  the lock, such tools wait up to 5 s, then return `"busy"` (decision 3). Read-only tools never wait.
- Deliberate exceptions to the ground rules (ROADMAP.md) "nothing changes the document except commands" and
  "one tool call = one transaction":
  - `create_sprite` (and `load`) replaces the whole document and clears history outside any command. A new
    document is not an edit of the old one; making it undoable would mean keeping the old sprite and
    its history inside a command, for a feature nobody asked for. Editors broadcast a new snapshot.
  - `undo` is a tool call that adds no transaction: it moves the existing history back one step.
    Recording "undo" as a transaction would make undo undo itself.
  The editor's `undo`/`redo` messages are the same exception. Every other change goes through commands.
- Input checks: integers for coordinates and sizes, indices inside the palette, `#rrggbb` colours,
  rows of equal length, legend keys single chars other than `.` and space. Bad input = MCP error
  result with a clear message, never a crash.

| Tool | Changes doc | Mirrors (Lua API) | Notes |
|------|-------------|-------------------|-------|
| `create_sprite(width, height, palette?)` | yes, resets | `Sprite(w, h, ColorMode.INDEXED)` | Replaces the sprite, clears history (not undoable), broadcasts a snapshot. |
| `get_sprite_info()` | no | `Sprite.width/height/layers/frames/palettes`, `app.layer`, `app.frame` | Includes current layer/frame and history length. |
| `set_palette(colors)` | yes | `Sprite:setPalette(Palette)` | |
| `set_palette_color(index, color)` | yes | `Palette:setColor(i, Color)` | |
| `draw_pixel_map(x, y, rows, legend)` | yes | (none; repeated `Image:drawPixel`) | Main drawing tool; text grid suits Claude. |
| `draw_pixels(points)` | yes | `Image:drawPixel(x, y, c)` | |
| `line(x1, y1, x2, y2, index)` | yes | `app.useTool{tool="line"}` | |
| `rect(x, y, w, h, index, filled?)` | yes | `app.useTool{tool="rectangle" / "filled_rectangle"}` | |
| `fill(x, y, index)` | yes | `app.useTool{tool="paint_bucket"}`, contiguous, current layer sampling | |
| `add_layer(name)` | yes | `Sprite:newLayer()` + `Layer.name` | Also makes it the current layer. |
| `select_layer(id \| name)` | no | `app.layer = ...` | Name lookup takes the topmost match. |
| `add_frame(duration?, copy?)` | yes | `Sprite:newEmptyFrame()` / `Sprite:newFrame()` | Appends a frame; `copy: false` (default) = empty, `copy: true` = copy of the last frame's cels. `duration` defaults to 100 ms. Makes it current. |
| `set_frame_duration(index, duration)` | yes | `Frame.duration = ...` | 1..65535 ms (decision 13). |
| `export_sprite_sheet(path, scale?)` | no | `app.command.ExportSpriteSheet` | All frames left to right in one PNG (decision 13). |
| `resize_canvas(width, height, anchor?)` | yes | `Sprite:resize()` / `app.command.CanvasSize` | Crops or pads every cel at the anchor (decision 18). |
| `select_frame(index)` | no | `app.frame = ...` | 0-based. |
| `get_pixels(layer?, frame?)` | no | `Image:getPixel`, `Image:pixels()` | Returns `rows` + `legend`. Fixed alphabet: `.` = 0, then `1-9`, `a-z`, `A-Z` = indices 1..61. A cel using an index > 61 returns an error (shortcut; revisit if large palettes become common). Note `.` means "transparent" here but "skip" in `draw_pixel_map`; to erase with a map, put an explicit char → 0 in the legend. |
| `render_preview(scale?)` | no | (none; `Sprite:saveCopyAs` is the nearest) | Current frame, all visible layers, PNG via pngjs, MCP image content. Default scale 8, max so the PNG stays ≤ 1024 px per side. |
| `undo()` | yes | `app.undo()` | Undoes the newest entry, even if the user made it (decision 1). |
| `export_png(path, scale?)` | no | `Sprite:saveCopyAs(filename)` | Current frame; writes to disk. |
| `save(path)` | no | `Sprite:saveAs(filename)` | Whole document as JSON (decision 5). |
| `load(path)` | yes, resets | `app.open(filename)` | Like `create_sprite`: replaces the sprite, clears history (decision 5). |
| `export_aseprite(path)` | no | `Sprite:saveCopyAs("x.aseprite")` | `.aseprite` / `.ase` path; whole document (decision 14, §8). |
| `import_image(path, style, colors?, dither?, mode?, whiteToTransparent?, name?, width?, height?)` | yes, or resets | (none) | PNG only. Without `width`/`height`: adds one layer sized to the sprite, appends palette colours, refused while an AI area is set. With both: replaces the sprite like `create_sprite` (decision 15, §9). |
| `open_editor()` | no | (none) | Only when the client renders MCP Apps; shows the editor in the conversation (decision 16, §10). |
| `editor_sync(since, msgs)` | via `msgs` | (none) | App-only (hidden from the model): the embedded editor's channel (§10). |

Not mirrored (on purpose): brushes, inks, selections, tags, slices, tilesets, `app.transaction`
(every tool call already is one), `redo` (not asked for; the user has redo in the editor).

---

## 5. WebSocket protocol (`ws://localhost:7777`)

Security: the server listens on `127.0.0.1` only, and rejects any WebSocket upgrade whose `Origin`
header is not exactly `http://localhost:7777` or `http://127.0.0.1:7777` (this blocks other web
pages in the user's browser from driving the document). A missing Origin is rejected too.

JSON text frames, one object per frame, discriminated by `type`. HTTP on the same port serves the
built editor (decision 6). If the port is taken at startup, the server exits with
"another session is already running" (decision 7).

```ts
interface SpriteJson extends Omit<Sprite, 'cels'> {
  cels: { layerId: string; frame: number; pixels: string }[]; // pixels = base64 of the Uint8Array
}
interface TxSummary { id: number; label: string; author: Author }
interface State { version: number; sprite: SpriteJson; history: TxSummary[]; canRedo: boolean; selection: Rect | null }

// server -> editor
type ServerMsg =
  | { type: 'snapshot'; state: State }                       // on connect and after create_sprite
  | { type: 'tx.applied'; version: number; tx: Transaction }
  | { type: 'tx.undone'; txId: number; state: State }
  | { type: 'tx.redone'; txId: number; state: State }
  | { type: 'selection'; rect: Rect | null }                // the user's AI area changed (decision 12)
  | { type: 'lock.denied' }                                  // someone else holds the lock (only one editor should, but be safe)
  | { type: 'error'; message: string };                      // e.g. a submit was rejected

// editor -> server
type ClientMsg =
  | { type: 'tx.submit'; label: string; cmds: Cmd[] }
  | { type: 'undo' } | { type: 'redo' }
  | { type: 'revert.lastAi' }
  | { type: 'lock' } | { type: 'unlock' }
  | { type: 'select'; rect: Rect | null }                   // null clears; the server clamps it to the sprite
  | { type: 'load'; text: string }                          // a save file; the server checks it, then resets like create_sprite
  | { type: 'import'; name: string; frame: number; rgba: string; // rgba = base64, already fitted (§9)
      style: PaletteStyle; colors?: number; dither: boolean; whiteToTransparent: boolean;
      size?: { width: number; height: number } };           // given = new sprite of that size (reset); omitted = new layer, sprite-sized
```

- Messages that change the document carry a version (`tx.applied.version`, or `state.version` in
  `snapshot` / `tx.undone` / `tx.redone`); `selection`, `lock.denied` and `error` carry none.
- `version` goes up by one on every change (apply, undo, redo, create). The editor applies a
  `tx.applied` only if `version` is its own + 1; on any gap it drops the connection and reconnects,
  which gets it a fresh snapshot.
- The editor never changes its copy on its own. A user stroke is drawn as a preview overlay, sent as
  `tx.submit`, and becomes real when the matching `tx.applied` comes back (localhost, so the delay is
  not visible). This keeps the editor's copy identical to the server's, so it can replay
  `tx.applied` with `core` and play it back pixel by pixel via `resolvePixels`.
- Undo/redo send the whole new state instead of a diff: sprites are tiny, and the editor then needs
  no undo data of its own (and works even after connecting mid-session). Changed from the old
  ROADMAP wording "with the commands".
- Revert runs on the server (it needs the undo data, which only the server has). Changed from the old
  ROADMAP wording "sends the inverse transaction from core".
- The server replaces every `addLayer.id` in a `tx.submit` with its own, and points later commands
  in the same transaction that used the client's id at the new one.
- Port: 7777 by default; the `AHPIXELEDITOR_PORT` environment variable overrides it (tests use this). The
  allowed Origins follow the port.
- Robustness: HTTP is reachable by any web page (only the WS upgrade checks Origin), so malformed
  URLs get 400 and handler errors 500; WS protocol errors close that socket. Neither may crash the
  process, since the document lives only in memory.
- Lock: the editor sends `lock` on stroke start and `unlock` on stroke end; a single click (fill,
  palette edit) needs no lock. The server releases the lock when that socket closes.

---

## 6. Decisions

1. **Shared history:** AI and user share one undo stack in strict order. Undo always removes the
   newest transaction, whoever made it. Linear stack, no redo branches.
2. **Revert last AI step:** a new transaction (`author: 'user'`), not a history rewind. Puts back old
   values only where pixels / palette slots still hold what the AI wrote. Built on the server.
   Structural changes are not reverted.
3. **Lock timeout:** AI tool calls that change the sprite wait up to 5 s while the user holds the
   lock, then return `"busy"`. Read-only tools don't wait.
4. **Animation cap:** each AI transaction plays for at most 1–2 s (~10 ms per pixel); the rest is
   drawn at once. Queued transactions play in order; "Skip animation" draws everything now.
5. **Server lifetime and save files:** the document lives in server memory; save/load keeps it.
   File: JSON `{format:'ahpixeleditor', version:1, sprite}` with `sprite` in the `SpriteJson` shape
   (§5); undo history, current layer/frame and the AI area are not saved. `deserializeSprite` checks
   everything (sizes, ids, one cel per layer × frame, pixel count, indices inside the palette) and
   throws rather than return a broken sprite; a newer `version` is refused. Load is a reset like
   `create_sprite` (not undoable, clears history and the AI area, broadcasts a snapshot), and new
   layer ids continue after the highest loaded `Ln`. MCP: `save(path)` / `load(path)`, `.json` paths.
   Editor: Save downloads its copy (disabled during playback, when the copy may lag); Open sends the
   file text as `{type:'load', text}` and the server checks and applies it.
6. **Editor hosting:** the server serves the built editor over HTTP on port 7777.
7. **One session only:** if port 7777 is taken, the server exits at startup with a message saying
   another session is already running.
8. **Licence:** whole repo MIT, public on GitHub. No Aseprite code, comments or doc text; links only.
   Copyright holder: HsiaoJ0629. Project name: `ahpixeleditor`. Packages: the server is published
   to npm as `ahpixeleditor` (it bundles `core` with esbuild and ships the built editor, so nothing
   else is published); `@ahpixeleditor/core` and `@ahpixeleditor/editor` stay private; the workspace
   root is `ahpixeleditor-workspace`.
9. **Data model cuts:** indexed only, index 0 always transparent, one palette, sprite-sized dense
   cels with no offset, flat layers with `visible`/`locked`, 0-based numbers everywhere.
10. **Editor copy is never optimistic:** it changes only from server messages; undo/redo arrive as
    full state; out-of-order `version` triggers a reconnect.
11. **TypeScript 6.0 repo-wide:** Angular 22's compiler supports only TypeScript `>=6.0 <6.1`, so the
    whole workspace pins `typescript ~6.0` (one compiler, no hoisting clashes). Revisit when Angular
    supports 7.
12. **AI area (selection):** the user can select one rectangle; the AI may only change pixels inside
    it. The server holds it as session state (like the current layer: not a command, not an undo
    step, cleared by `create_sprite`) and sends it in `State.selection` and `{type:'selection'}`;
    the editor sets it with `{type:'select', rect}` (server clamps it to the sprite). Every AI draw
    command gets `clip: selection`, which `resolvePixels` honours (fill treats the edge as a wall),
    so playback, undo and revert need no changes. Palette tools are refused while a selection is
    set, since recolouring changes pixels outside it. User drawing is never clipped.
13. **Animation:** frame durations are editable through a `setFrameDuration` command (undoable,
    1..65535 ms, the `.aseprite` field size; `addFrame` and save files use the same range). The
    sprite sheet is a horizontal strip, frame 0 on the left, with no JSON metadata (`renderSheet` in
    `core`; tool `export_sprite_sheet(path, scale?)`, scale capped so each side is ≤ 8192 px; editor
    "Export sheet" downloads it at 1x). Playback and onion skin (previous and next frame at 30 %
    opacity, no wrap-around, hidden while playing) are view-only editor state; pressing on the
    canvas stops playback so you always draw on the frame you see.
14. **`.aseprite` export:** the writer is our own code, built from the facts in Aseprite's published
    file-format description (§8), never from Aseprite's file-IO source. We write an indexed file
    (header, layer, palette and cel chunks) with raw, uncompressed cels, so the writer is a pure
    `core` function that the server (MCP tool) and the editor (download button) both call. No zlib,
    no new dependency. Tested with a small reader that lives only in the tests.
15. **Import image:** adds one new layer to the current sprite, sized to the sprite, as one
    transaction (append palette colours if needed, add the layer, set its pixels), so it is one undo
    step. Not a new sprite: a reset would break "one call = one undo step". Pixel art size = sprite
    size (Claude calls `create_sprite` first to pick it). The MCP tool reads PNG only (pngjs, already
    a dependency) and is refused while an AI area is set; the editor decodes any format the browser
    can read, fits it to the sprite size, and sends the pixels in one `import` message; the server
    quantises and applies it, so both entry points run the same `core` code on the server's own
    sprite. Limits: 4096 px per side, 32 MB file. Details in §9.
    Amended (user's choice): import can instead make a **new sprite** from the image at a chosen
    size (editor: 16×16, 32×32, 64×64 or custom; MCP: both `width` and `height` given, 1..256). That
    path is a reset like `load` / `create_sprite`: not undoable, clears history and the AI area, so it
    is allowed while an AI area is set; the editor asks for confirmation when there is history (same
    as Open). The default ("Current size", no `width`/`height`) stays the one-undo-step layer import,
    using the canvas size at import time (after any `resizeCanvas`).
16. **MCP App:** feasible in Claude Desktop (not Claude Code). The embedded editor talks only through
    the host's tool calls (an app-only `editor_sync` tool, polled), never to `localhost:7777`, so
    the WebSocket Origin check is unchanged and the server still owns the document. The tools and
    resource are registered only for clients that declare MCP Apps support. Details in §10.
17. **One release:** Phases 1-5 are built and pushed one by one but published together as 0.2.0
    (no 0.2.x patch per phase, so the npm history stays clean). Nothing after 0.1.3 is on npm.
18. **Canvas resize:** `resizeCanvas {width, height, x, y}` is an ordinary undoable command (not a
    reset): every cel gets a new sprite-sized image with the old one placed at (x, y), so negative
    x/y crop; undo keeps the old images. `resizeCmd(sprite, w, h, anchor)` turns one of 9 anchors
    into x/y (center splits extra space with floor). Any apply/undo/redo that changes the size clears
    the AI area. The AI's `resize_canvas` is refused while an AI area is set. Art is cropped or
    padded, never scaled.

## 7. Editor (`packages/editor`)

- Angular 22, standalone, zoneless, signals; one `App` component that owns a plain `Store` class (no DI, so vitest can test it without Angular decorators). Pure logic
  (stroke → command, playback timing, zoom) lives in `logic.ts` so vitest tests it without Angular.
- `ng build` writes `dist/index.html` directly (no `browser/` subfolder), which the server serves.
- Playback: `tx.applied` goes into a queue. AI drawing commands are revealed pixel by pixel from
  `resolvePixels` (exactly what `executeCmd` writes) at ~10 ms/pixel, at least one pixel per
  animation frame, and the rest at once after 1.5 s per transaction. User and non-drawing commands
  apply at once. A state replacement (snapshot/undo/redo) cancels playback; its state already
  contains everything queued. If replaying a command throws, the editor drops the connection to
  resync.
- Strokes: pointer moves are joined with `line` so fast moves leave no gaps; one stroke = one
  `setPixels` with each pixel once. The stroke shows as a preview overlay until the server echoes it
  (or an `error` clears it). `lock`/`unlock` wrap pencil/eraser strokes only.
- The editor's selected layer/frame is its own, separate from the AI's current layer/frame. Picker
  reads the selected layer's cel. Zoom ×16, smaller so the canvas stays ≤ 1024 px.

## 8. `.aseprite` export (`core/src/aseprite.ts`)

Source: Aseprite's file-format description,
[docs/ase-file-specs.md](https://github.com/aseprite/aseprite/blob/main/docs/ase-file-specs.md).

Licence: that document has no licence of its own; it sits in the Aseprite repository, whose
README puts the repository under the Aseprite EULA (some submodules are MIT). We copy none of its
text. We use only the facts it describes (field order, sizes, magic numbers, flag bits), which
is what any program needs to read or write the format, and the writer is our own code. We never
open Aseprite's file-IO source (`src/dio`, `src/app/file`). If the user wants a firmer answer than
this, it is a legal question, not a technical one.

What we write, in our words. Everything is little-endian. A string is a 16-bit byte count followed
by UTF-8 bytes, with no terminator. Every chunk starts with its total size (u32, including this
6-byte prefix) and its type (u16).

Header, 128 bytes:

| Offset | Type | We write |
|--------|------|----------|
| 0 | u32 | total file size in bytes |
| 4 | u16 | `0xA5E0` |
| 6 | u16 | number of frames |
| 8, 10 | u16, u16 | width, height |
| 12 | u16 | 8 (bits per pixel: indexed) |
| 14 | u32 | 1 (the layer opacity field is meaningful) |
| 18 | u16 | `frames[0].duration` (an old per-file speed; per-frame durations win) |
| 20 | 8 bytes | zero |
| 28 | u8 | 0 = the transparent palette index |
| 29 | 3 bytes | zero |
| 32 | u16 | palette length (1..256) |
| 34, 35 | u8, u8 | 1, 1 (square pixels) |
| 36, 38 | i16, i16 | 0, 0 (grid origin) |
| 40, 42 | u16, u16 | 16, 16 (grid size) |
| 44 | 84 bytes | zero |

Each frame: a 16-byte frame header, then its chunks.

| Offset | Type | We write |
|--------|------|----------|
| 0 | u32 | byte count of this frame, header included |
| 4 | u16 | `0xF1FA` |
| 6 | u16 | chunk count, or `0xFFFF` when it does not fit |
| 8 | u16 | `frame.duration` in ms (our model already caps it at 65535) |
| 10 | 2 bytes | zero |
| 12 | u32 | chunk count |

Frame 0 holds, in order: one layer chunk per layer (bottom to top), one palette chunk, then its
cels. Later frames hold only their cels. Cels are written in layer order.

- **Layer chunk (`0x2004`)**: u16 flags (bit 1 visible, bit 2 editable; locked = editable bit
  clear), u16 layer type 0 (normal), u16 child level 0, u16 ×2 zero (unused default size), u16 blend
  mode 0 (normal), u8 opacity 255, 3 zero bytes, string name. We never set the background bit, so
  index 0 is transparent on every layer.
- **Palette chunk (`0x2019`)**: u32 palette length, u32 first index 0, u32 last index (length − 1),
  8 zero bytes, then per colour: u16 flags 0 (no name), u8 red, green, blue, alpha. Alpha is 255
  for every entry, slot 0 included: transparency comes from the header's transparent index, and
  writing slot 0's stored colour keeps it round-tripping.
- **Cel chunk (`0x2005`)**: u16 layer index (position in `sprite.layers`), i16 x 0, i16 y 0,
  u8 opacity 255, u16 cel type 0 (raw pixels), i16 z-index 0, 5 zero bytes, then u16 width,
  u16 height and `width × height` bytes of palette indices, row by row. A cel whose pixels are all 0
  is not written (the format allows missing cels; they read as empty).

Not written: compressed cels, the old palette chunks, colour profile, tags, slices, user data,
tilesets. Raw cels keep the writer pure (no zlib in `core`, same function in the browser) and our
sprites are small: 64×64 with 4 layers and 8 frames is about 130 KB.
`shortcut: raw cels only; switch to zlib-compressed cels (type 2: node:zlib on the server,
CompressionStream in the browser) if file size becomes a complaint.`

Tests use a reader that lives only in the test file: it walks header, frames and chunks (skipping
unknown types) and rebuilds layers, durations, palette and pixels, so the round trip is checked
without Aseprite. The final check is opening a file in Aseprite by hand.

---

## 9. Import image (`core/src/import.ts`)

```ts
interface Rgba { width: number; height: number; data: Uint8Array } // 4 bytes per pixel, row-major, not premultiplied
type FitMode = 'fit' | 'crop';
type PaletteStyle = 'bw' | 'sepia' | 'green4' | 'rgb15' | 'auto';
interface QuantizeOptions {
  style: PaletteStyle;
  colors?: number;              // 2..255, only for 'rgb15' and 'auto'; default 16
  dither: boolean;              // Floyd–Steinberg
  whiteToTransparent: boolean;  // near-white touching the edge becomes transparent
}
interface Quantized { colors: Hex[]; pixels: Int16Array } // -1 = transparent, else index into colors
function fitImage(src: Rgba, width: number, height: number, mode: FitMode): Rgba;
function quantize(img: Rgba, opts: QuantizeOptions): Quantized;
// [setPalette (only if colours were appended), addLayer, setPixels (only if any pixel is opaque)]
function importCmds(sprite: Sprite, img: Rgba, opts: QuantizeOptions,
                    layerId: string, name: string, frame: number): Cmd[];
// New-sprite import: img is already fitted to the new size. Palette = [DEFAULT_PALETTE[0], ...q.colors],
// one layer L1 named `name`, one frame; pixels = colour index + 1 (transparent -> 0). Built directly,
// not through commands, like deserializeSprite: the caller then resets the session with it.
function spriteFromImage(img: Rgba, opts: QuantizeOptions, name: string): Sprite;
```

**Resize (`fitImage`).** Scale `s` = the smaller (`fit`) or larger (`crop`) of `width/src.width`
and `height/src.height`; the scaled image is centred, offset `ox = (width − src.width·s)/2` (same
for y). Output pixel (x, y) covers the source rectangle from `(x − ox)/s` to `(x + 1 − ox)/s`
(same for y). Its colour is the average of the source pixels whose centres fall inside that
rectangle, colour weighted by alpha, alpha a plain mean. If no centre falls inside (upscaling), take
the source pixel under the rectangle's centre; if that centre is outside the source, the pixel is
transparent (the letterbox). Finally alpha < 128 → fully transparent, else fully opaque.

**Near-white → transparent.** Flood (4-connected) from every edge pixel through opaque pixels whose
smallest channel is ≥ 240 and make them transparent. White enclosed by the subject (eyes,
highlights) stays.

**Palette styles** (descriptive names only, never console names; values are ours):

| Style | UI name | Colours |
|-------|---------|---------|
| `bw` | Black & white | `#000000 #ffffff` |
| `sepia` | Sepia | `#2b1d14 #4e3524 #7a5639 #a67c52 #cfa77a #f0dcb8` |
| `green4` | 4-shade green | `#1e3b23 #3e6b35 #86a83f #c4d68a` |
| `rgb15` | 15-bit colour | each channel snapped to 5 bits (`round(v·31/255)`, back with `round(q·255/31)`), then k-means to `colors`, centroids snapped again |
| `auto` | Auto | k-means on the image to `colors` |

**k-means** (deterministic, no randomness):
1. Count each distinct opaque colour.
2. If there are at most `k` distinct colours, use them all (most frequent first, ties by the
   packed `0xRRGGBB` value, lowest first). Done.
3. Start: the most frequent colour; then repeatedly add the distinct colour farthest from its
   nearest chosen centre (ties: lowest packed value) until there are `k`.
4. Repeat up to 20 times: give each distinct colour to its nearest centre (ties: lowest centre
   index); move each centre to the count-weighted mean of its colours; a centre with no colours
   stays put. Stop early when no colour changes centre.
5. Round the centres, drop duplicates (keep the first), order by total count, highest first.

Distance everywhere is squared RGB distance. Cost is `k × distinct colours × 20`, fine for
sprite-sized input (≤ 65,536 pixels) and the default 16.

**Mapping and dithering.** Without dither, each opaque pixel takes its nearest palette colour. With
dither, Floyd–Steinberg in a float RGB buffer, rows top to bottom, left to right: clamp the
pixel to 0..255, take the nearest colour, and push the difference to the right (7/16), below-left
(3/16), below (5/16) and below-right (1/16) neighbours. Transparent pixels neither take nor pass
on error; error aimed at them is dropped.

**Palette merge (`importCmds`).** For each colour the quantised pixels actually use, in
`Quantized.colors` order: reuse the sprite's palette slot ≥ 1 with exactly that colour, else
append it. More than 256 colours in total throws `palette full: needs N new colours, M slots free`
before any command is built. Existing pixels never change (the palette only grows). The pixels go
on `frame` of the new layer; other frames of that layer stay empty.

**Entry points.**
- MCP `import_image(path, style, colors?, dither = false, mode = 'fit', whiteToTransparent = false,
  name?)`: path must end in `.png`; file ≤ 32 MB (checked with `stat` before reading); the PNG
  signature and the IHDR width/height (≤ 4096 each) are checked before pngjs decodes it; then
  `fitImage` to the sprite size and `importCmds` on the AI's current frame. Refused while an AI area
  is set (it changes the palette). One `author: 'ai'` transaction labelled `import <name>`; the new
  layer becomes the AI's current layer. Name defaults to the file name without extension. Other
  formats get "only PNG files can be imported by path; convert it, or use Import image in the
  editor".
- Editor: `createImageBitmap(file)` (PNG, JPEG, WebP, GIF first frame, whatever the browser reads),
  refuse > 4096 px per side, draw to a canvas, `getImageData`, `fitImage` to the sprite size, send
  `{type:'import', ...}` (§5) with its selected frame. The server checks the options and that `rgba`
  decodes to exactly `width × height × 4` bytes for the current sprite (a sprite replaced in between
  fails this), then runs `importCmds` on its own sprite as one `author: 'user'` transaction. Quantising
  on the server, not in the browser, means the palette merge always sees the real palette, and the
  user action needs no lock (it is a single message, like a click). Not clipped by the AI area.
- New-sprite mode (decision 15 amendment). MCP: `width` and `height` both given or both omitted
  (one alone is an error), each 1..256; `fitImage` to that size, `spriteFromImage`, then the same
  reset as `create_sprite` (snapshot broadcast, history and AI area cleared, current layer L1,
  frame 0); waits for the user lock like `create_sprite`. Editor: a size selector (Current size,
  16×16, 32×32, 64×64, custom w×h); any choice but Current size fits to that size and sends
  `import` with `size`; the server checks `rgba` is `size.width × size.height × 4` bytes, then resets
  like `load`. The editor confirms first when history is not empty.
- No new dependency: JPEG by path would need one (e.g. jpeg-js); not worth it while the editor
  covers other formats.

---

## 10. MCP App (embedded editor)

Research, as of 2026-11 (sources: the [MCP Apps spec 2026-01-26](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/2026-01-26/apps.mdx),
[MCP Apps overview](https://modelcontextprotocol.io/extensions/apps/overview),
[Claude MCP Apps docs](https://claude.com/docs/connectors/building/mcp-apps)):
- MCP Apps is an official extension (`io.modelcontextprotocol/ui`). A tool names a `ui://` resource in
  `_meta.ui.resourceUri`; the host reads it (MIME `text/html;profile=mcp-app`) and shows it in a
  sandboxed iframe. The view is a small MCP client over `postMessage`: after a `ui/initialize`
  handshake it can call our tools (`tools/call`), which the host forwards over its normal
  connection to our server. Tools marked `_meta.ui.visibility: ['app']` are hidden from the model,
  and hosts must refuse app calls to tools without `app` visibility.
- Default CSP: inline scripts and styles allowed, no network connections. Extra origins can be
  declared (`_meta.ui.csp.connectDomains`), but hosts may still restrict them, and the iframe runs
  on a host sandbox origin, not ours.
- Clients: Claude (web, Desktop, mobile) renders MCP Apps, but only Claude Desktop runs local stdio
  servers like ours. Claude Code does not render them (it shows the tool's text). VS Code has
  experimental support.

Design:
- **Channel: host tool calls only.** The view never opens `ws://localhost:7777`. Allowing it would
  mean accepting the host's sandbox origin in our Origin check, which every MCP App in that host
  shares, so any of them could drive the document. Through the host, the view uses the stdio
  connection we already have: no new network surface, no Origin change, the server still owns the
  document.
- **Only for clients that support it.** The server registers the app tools and resource only when
  the client's initialize capabilities include `extensions['io.modelcontextprotocol/ui']` (registered disabled at
  startup and enabled after initialize, which sends `tools/list_changed`: the SDK cannot add the
  resources capability once connected, and a disabled tool is neither listed nor callable). Claude Code and other clients see no extra tools.
  This also matters for safety: `editor_sync` submits `author: 'user'` transactions, so it must only
  exist where the host hides it from the model.
- **`open_editor()`**: model-visible, linked to `ui://ahpixeleditor/editor`, changes nothing,
  returns "The editor is shown in the conversation; it is also at http://localhost:7777".
- **Resource `ui://ahpixeleditor/editor`**: the built editor's `index.html` with every
  `<script src>` and stylesheet `<link>` replaced by its file's contents, plus a first
  `<script>window.ahpixeleditorApp = true</script>` that switches the editor to app mode. Built
  on each read (it is small and stays in step with the built editor). No CSP needed. The editor build
  (`packages/editor/bundle.mjs`) folds Angular's `chunk-*.js` files into the main bundle, because
  relative imports cannot load from an inlined script.
- **`editor_sync({ since: number, msgs: ClientMsg[] })`**, visibility `['app']`: the server runs each
  `msgs` entry through the same handler as a WebSocket message (author `user`, same checks), then
  returns `{ msgs: ServerMsg[] }` in `structuredContent`: replies to this call (`error`), then every
  versioned broadcast with `version > since` from a log of up to 200 broadcasts that restarts at each
  full-state message (so it holds at most one full state), or one fresh `snapshot` if `since` is
  older than the log, `-1`, or newer than the current version (server restarted); then the current
  `selection`. The editor applies them with its existing handler. One call may carry up to 100
  user actions, each its own transaction: this is the editor's transport, not a model action, so
  "one tool call = one transaction" does not apply to it.
- **Trust:** without the apps extension the tools are disabled (not listed, not callable). With it,
  the server cannot tell an app call from a model call; it relies on the host honouring
  `visibility: ['app']`. A host that ignored it would let the model act as the user (draw outside
  the AI area, clear the selection, load/import, revert). `lock`/`unlock` are refused either way.
- **Editor app mode**: inline `if (this.app)` branches in `Store`. App mode uses the `App` client
  from ext-apps, polls `editor_sync` every 300 ms (one call in flight at a time), sends queued
  messages with the next poll, polls with `since: -1` first and on any version gap to get a
  snapshot. A failed poll drops its queued messages (a resend could apply them twice), shows the
  error and clears the stroke preview.
- **No user lock in app mode.** A poll is not a connection, so a closed iframe could never release
  the lock. `shortcut: the AI may draw during an embedded-editor stroke (the stroke is still one
  transaction); add a lock that expires unless polls renew it if that bites.`

Dependency: `@modelcontextprotocol/ext-apps` `^1.7` (MIT). The 1.7 line peers on
`@modelcontextprotocol/sdk ^1.29`, which we already use; 2.x needs SDK v2, so not yet. Editor
`devDependency` only (bundled into the editor build); the server writes `_meta` and the MIME
string itself, so the published package gains no runtime dependency. Recorded in
`THIRD_PARTY_NOTICES.md` because the bundle ships inside the package.
