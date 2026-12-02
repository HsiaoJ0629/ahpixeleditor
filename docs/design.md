# ahpixeleditor: design

Status: 0.5.0 (character kits, decision 26, §12; Library tab, decision 27), after 0.4.0 (keyword library and built-in library, decisions 24-25, §11). Update this file whenever a decision changes. The roadmap (kept locally, not in the repo) holds the steps;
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
| `rename_layer(layer, name)` | yes | `Layer.name = ...` | Decision 22. |
| `delete_layer(layer)` | yes | `Sprite:deleteLayer()` | Decision 20. |
| `move_layer(layer, index)` | yes | (none) | `moveLayer`; index 0 is the bottom (decision 26). |
| `import_pixel_art(path, ...)` | yes, resets | (none) | Decision 21; approximate results and errors point to the `pixel_art_from_image` prompt. |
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
| `open_editor()` | no | (none) | Only when the client renders MCP Apps; shows the editor in the conversation (decision 16, §10). |
| `editor_sync(since, msgs)` | via `msgs` | (none) | App-only (hidden from the model): the embedded editor's channel (§10). |
| `link_keyword(keyword, description, image?)` | no | (none) | Keyword library on disk, not the document; no transaction (decision 24, §11). |
| `unlink_keyword(keyword)` | no | (none) | Same. |
| `list_keywords(query?)` | no | (none) | Forgiving keyword match (§11). |
| `paste_sprite(path, x?, y?, layer?, below?, frame?)` | yes | (none; nearest is pasting a cel) | Adds a saved sprite's layers as new layers, pixels keep their palette indexes (decision 26, §12). |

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
  | { type: 'error'; message: string }                       // e.g. a submit was rejected
  | { type: 'library'; entries: LibraryEntry[] }             // replies to LibraryMsg (§11 "Library tab")
  | { type: 'library.item'; keyword: string; sprite?: string; image?: string };

// editor -> server
type ClientMsg =
  | { type: 'tx.submit'; label: string; cmds: Cmd[] }
  | { type: 'undo' } | { type: 'redo' }
  | { type: 'revert.lastAi' }
  | { type: 'lock' } | { type: 'unlock' }
  | { type: 'select'; rect: Rect | null }                   // null clears; the server clamps it to the sprite
  | { type: 'load'; text: string }                          // a save file; the server checks it, then resets like create_sprite
  | LibraryMsg;                                             // the Library tab (decision 27, §11); not the document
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
15. **Import image (removed):** an image import (resize, palette, dither; later a preview dialog and
    `image-to-pixel` extras, decision 19) was built and then removed before release because the
    results did not match the reference closely enough. Recreating a reference image is done by
    Claude instead (README example "A ninja, recreated from a reference image"): a throwaway script
    outside the project measures the pixel grid and colours, and the normal drawing tools draw it.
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
    padded, never scaled. Resize undo keeps each cel's old image by reference (not by position), so
    it stays right when a layer delete and its undo change the order of `sprite.cels`.
19. **Import fidelity and image-to-pixel (removed):** see decision 15; no import code or
    `image-to-pixel` dependency remains.
20. **Delete layer:** `removeLayer {layerId}` is undoable (undo re-inserts the layer at its index and
    restores its cels). The only layer and locked layers cannot be deleted. The AI's `delete_layer`
    is refused while an AI area is set (it changes pixels outside it).
21. **Import pixel art (0.3.0):** recovers the original pixels of an upscaled pixel-art image
    (`core/src/pixelart.ts`, no dependencies), replacing decisions 15 and 19. Grid: first from colour
    runs (pixel art runs are whole multiples of the pixel size; the largest size near the best score,
    then the centre of its peak), else from edge strength (smallest candidate whose edge lines spread
    over every residue mod 2, 3 and 5, and whose cells are uniform, clearly more than at double the
    size). Cells: the most common 4-bit colour bucket of each cell's inner part. Background: flood from
    the edges through light low-colour cells and the colour 75 % of ALL edge cells share. Palette:
    median cut (default 40) plus up to 20 accent colours for badly matched groups. No grid, or art over
    256 px at its own grid: the smallest scale that fits 256 px, reported as approximate
    (`how: 'fitted'`). The result is a new sprite (a reset like `load`): the editor computes it in the
    browser and sends it as an ordinary `load`, so no new protocol message; `import_pixel_art` reads
    PNG (pngjs) or JPEG (`jpeg-js`, BSD-3-Clause, with its resolution and memory caps), 32 MB and
    4096 px per side at most. Tested on eight real images (Wikimedia Commons and the user's own).
    Optional `cleanup` (off by default; the editor dialog does not offer it yet): before the crop, clears light
    grey halo cells on the outer edge (up to 3 deep; saturated thin details stay), lone cells, and
    recolours a cell none of its 8 neighbours shares to the colour at least 5 of them share. Added after
    the beach-girl test, where both AI-image imports needed this same pass by script.
22. **Rename layer and the recreate prompt (0.3.0):** renaming is `setLayerProps {name}` (undoable),
    in the editor and as `rename_layer`. The server registers an MCP prompt, `pixel_art_from_image`
    (image, style), with the recreate-by-hand recipe as the fallback when the import is not good
    enough; import errors and approximate results point to it.
23. **Draw-from-idea prompt:** a second MCP prompt, `pixel_art_from_idea` (idea, style), expands a short
    request into a pixel-art brief (popular conventions for the subject, view, size, palette ramps,
    details), then draws it with the normal tools. A prompt, not a tool: the drawing is still ordinary
    tool calls, so undo and the one-call-one-transaction rule are unchanged. Scenes get a layout pass
    (focal point, framing border, leading paths, story spots, 15-30 props) and craft rules (textured
    surfaces, clustered tree canopies, selective outlines, cast shadows), because a first test gave a
    sparse 64x48 side view where a cozy 3/4 top-down scene was wanted. Tests on one object, an animated
    action, two objects, a scene and an attack effect added: kinds for compositions, animations and effects
    (frames, timing, fixed anchor), thin ground-only shadows, cropped draw calls, and sprite-sheet review.
    An optional `reference` image: if it shows the subject, import it and clean it up (an approximate
    import of an illustration kept far more detail than drawing by hand); if it is a style, import it once
    to measure proportions, outline and tones instead of guessing. Both prompts now offer an image-model
    route (the user's own generator, e.g. Gemini) for detailed characters and big outfit or design changes,
    with shared wording for that model's prompt: a keep-list for edits, a crisp grid with flat colours, and a
    plain background the subject does not use, with a margin and no ground shadow. A generator edit kept the
    character and redrew clothes with real cuts and patterns; recolouring pixels stayed locked to old shapes
    and twice lost a part (a sleeve, a hand). Both prompts start by linking each keyword of the request to a
    concrete picture, and ask the user (options or a reference image) when a keyword has several readings:
    "Bali outfit" was drawn as traditional dress while the user's generator made resort wear. `reference`
    may link keywords to images ("bali outfit: a.png; hair: b.png").
    The image prompt may tell Claude to save the sprite, edit the saved file with a script and `load` it back
    for edits of thousands of pixels. This goes around the drawing commands, so it is allowed only through
    `save`/`load` (the file format stays the contract) and the prompt must say that it clears undo and to keep
    the original file. Copying many long `draw_pixel_map` rows by hand produced wrong-length rows; the file
    route is exact.
24. **Keyword library:** the keyword links of decision 23 are kept between sessions, so each user's
    answers improve later results. Details in §11.
    - *Not the document.* The library is the user's own settings on disk, like a file written by `save` or
      `export_png`. Its tools never touch the sprite, the session, the history or the lock, so they add no
      transaction and no undo step, and need no core command. The rules "nothing changes the document except
      commands" and "one tool call = one transaction" are about the sprite and stay as they are; a library
      change is undone with another library call (`link_keyword` again, or `unlink_keyword`).
    - *Local and private.* One folder per user on this machine, nothing uploaded. Images are copied in
      (links survive the original moving) and may be copyrighted, so they are never shared or published.
      Sharing between users (for example text-only descriptions) is out of scope for now. (Decision 25 adds a
      built-in library shipped with the server; the user's own library stays private as described here.)
    - *Claude decides what to save, and only with the user's yes.* The prompts look keywords up first, ask
      only when one is missing or ambiguous, let a phrase in the request win over a saved link, and offer to
      save the user's answer or an approved result. The server does not parse the `reference` argument; the
      prompt asks Claude to offer saving its pairs.
    - *Small:* Node `fs`/`path`/`os`/`crypto` only, no new dependency; one JSON file, rewritten whole.
25. **References as sprite code, and a built-in library:** Claude draws by writing palette indexes at x,y
    and only glances at downscaled renders, so a reference picture helps little. The same reference as a
    save file (palette + pixel grid) is exact data: Claude `load`s it and reads it with `get_pixels` and
    `get_sprite_info`, then copies, measures, masks and recolours it with the normal tools. Details in §11.
    - *A link may hold a sprite file* (`sprite`, a `.json` written by `save`) next to or instead of an image.
      Both are optional and independent: a picture of a look and its pixel code are both useful, and
      allowing both costs nothing. The file is checked with core's `deserializeSprite` before it is
      copied, so a stored sprite always loads.
    - *No new tool.* Using a sprite reference is `load` (replaces the sprite and clears undo; save the
      work first) then `get_pixels`. No "import as layer" tool until a real need shows up.
    - *Built-in library:* `packages/server/library/`, the same `keywords.json` format and folder layout,
      shipped in the npm package and read-only. `list_keywords` searches both; on the same keyword the
      user's link wins (that is how a user replaces a built-in); results mark built-in links. Unlinking a
      keyword that exists only as built-in is an error. Built-in links hold sprites only, no images (the
      point is code; images are larger and their licences harder).
    - *Licence:* every built-in sprite is listed in `THIRD_PARTY_NOTICES.md` with its keyword and its
      origin (drawn for the project, or which image generator made the source and under which terms).
      A sprite converted from a generator whose terms forbid selling or redistributing outputs is not
      shipped: MIT lets anyone sell copies.
26. **Character kits (0.5.0):** human-like characters are assembled from parts instead of shipped as
    whole figures (paper doll). One full body per hairstyle costs 10-15 KB, cannot take another body's
    hair, and multiplies with every body, skin, race and accessory. Details in §12.
    - *Families share a head.* A family (`chibi`, later `normal`) has one canvas size and one head outline at
      the same pixels in every body of the family. Head parts (hair, ears, horns, hats, glasses, earrings)
      therefore fit every body of their family without per-body numbers. Bodies differ below the neck;
      hands, back and tail points are listed per body as anchors. A different head size is a new family.
    - *One library palette, recolour by ramps.* Every kit sprite (bases and parts) uses the same fixed
      palette (§12): skin, hair, eyes and three materials are fixed slots. Skin tone and hair colour are a
      palette change (one `set_palette`, one undo step), never extra sprites. Ramps to choose from are
      text-only built-in links (`skin (ramps)`, `hair (ramps)`). The idea of fixed swappable ramps is the
      usual paper-doll approach (the LPC character generator swaps palettes the same way); we use only the
      idea: LPC art is CC-BY-SA/GPL and none of it is in this repo or used as a generator input.
    - *Paste by index, a new tool.* Decision 25 deferred an "import as layer" tool until a real need; this is
      it: without one, Claude would copy a part through `get_pixels` and `draw_pixel_map`, which produced
      wrong-length rows before (decision 23). `paste_sprite` adds a saved sprite's layers as new layers, one
      transaction. Pixels keep their palette indexes, so a part takes the target's current skin and hair
      colours, even after a recolour. No colour-matching merge: no request needs it yet, and kit sprites share one
      palette. An index the target palette does not have is an error, never a silent wrong colour.
    - *Layer order.* `addLayer` gets an optional insert `index`; `paste_sprite` takes `below` (a layer) so back
      parts (hair back, wings, tail) go under the body after the base is loaded. Later (0.5.0): a `moveLayer
      {layerId, index}` command (0 = bottom; undo puts it back at its old index), used by the editor's ▲/▼ and
      the `move_layer` tool. The Library tab's *Paste into sprite* (`libPasteCmds` in the editor) places a kit
      part at x = 39 - X, y = 12 - Y from its pin, centres anything else, puts a `back` layer under `body`, and
      is not clipped to the AI area (it is the user's own action).
    - *Placement is text, checked by a test.* A base description lists its anchors and a part description
      its pin (§12). No new `keywords.json` field, no tool change in `link_keyword`: user links can follow
      the same convention, and a library test parses the built-in ones and checks that every part fits.
    - *Size budget.* The built-in library stays under 1 MiB and each file under 32 KB, enforced by a test.
      Kit parts are saved cropped to their pixels (cels are always sprite-sized, so an uncropped part costs
      as much as a base).
    - *Generated full bodies are not the kit.* The full-body chibi bases made one per hairstyle are source
      material: the canonical bodies are picked from them and made bald, the rest are not shipped.
    - *Front view only* in 0.5.0; back and side views of parts are later work.
27. **Library tab, and the library as the user's taste (0.5.0, before the kits):** users manage the keyword
    library themselves in an editor tab instead of only through Claude. Details in §11 "Library tab".
    - *Same library, same rules.* The tab uses the server's `KeywordLibrary` through new `library.*`
      messages (WebSocket and `editor_sync`); the editor never touches files. Decision 24 still holds: library
      changes are not the document, so no command, no transaction, no undo step, no lock. The server keeps one
      `KeywordLibrary` for the MCP tools and the web server, so all writes share one queue.
    - *Built-in links are read-only* in the tab (they carry licence notices and ship in the package); the
      user can open one in the editor and save their own link instead. User links can be added (from the
      current sprite or a `.json` save file, or text only), edited, renamed, given a new sprite and deleted.
      *Any link, built-in included, can be disabled* (`library.enable`): its keyword goes in a `disabled` list in
      the user's `keywords.json`, and `list_keywords` (so Claude) skips it until it is enabled again.
      Images can be seen but not added from the tab: the browser cannot give the server a file path, and
      sprites are the useful reference (decision 25). `shortcut: no image upload from the tab; add it if users ask.`
    - *Taste reference.* The user's own links are what they chose to keep, so they show their style (sizes,
      palettes, outlines, proportions). `list_keywords` gets `mine` (only the user's links), and the keyword
      step of the prompts tells Claude to look at them before drawing and follow their style unless the
      request says otherwise. No new tool.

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
  the AI area, clear the selection, load, revert). `lock`/`unlock` are refused either way.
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

---

## 11. Keyword library (decision 24)

**Where.** `AHPIXELEDITOR_KEYWORDS_DIR` if set (every test passes its own temp dir, so no test touches the real library), else `~/.ahpixeleditor/keywords`
(`os.homedir()`). Read at server start like `AHPIXELEDITOR_PORT` and passed in; nothing is created until
the first `link_keyword`.

```
<dir>/keywords.json
<dir>/images/<uuid>.png | <uuid>.jpg     // copies; names made by the server
<dir>/sprites/<uuid>.json                // copies of save files (decision 25)
```

**Built-in library** (decision 25): `packages/server/library/`, same layout and file format, read-only.
The server finds it next to its own code (`new URL('../library/', import.meta.url)`, which is
`packages/server/library/` both from `src/` and from `dist/`) and it is in the package's `"files"`.
It is made with the tools themselves: point `AHPIXELEDITOR_KEYWORDS_DIR` at it and call `link_keyword`.
Built-in links have no `image`; they have a `sprite`, except the text-only kit and ramp links of decision 26 (§12). A test checks this, that every sprite loads, that no
file in `sprites/` is unreferenced, and the size budget of §12.

**`keywords.json`**, version 1, rewritten whole on every change, links sorted by keyword:

```ts
interface KeywordFile {
  format: 'ahpixeleditor-keywords';
  version: 1;
  links: { keyword: string; description: string; image?: string /* file name in images/ */; sprite?: string /* file name in sprites/ */ }[];
}
```

**Keywords.** Stored normalised: trimmed, runs of whitespace made one space, lower case. 1..80 chars
after that, no control characters. Several readings of one word are separate keywords with a qualifier
in brackets: `bali outfit (traditional)`, `bali outfit (resort)`. A keyword is unique; linking an
existing one updates it. At most 500 links.

**Descriptions.** Trimmed, 1..1000 chars: the concrete picture (garments and cuts, materials, colours,
patterns, accessories, shapes), not the word repeated.

**Images.** Optional, given as an absolute path to an existing `.png`, `.jpg` or `.jpeg` file of at
most 10 MB whose first bytes are a PNG or JPEG signature. It is copied to `images/<randomUUID>.<png|jpg>`
(extension from the content); the source name never becomes part of a stored path. Linking again
without `image` keeps the old image; with `image` it replaces it. A stored `image` must match
`^[0-9a-f-]{36}\.(png|jpg)$` when the file is read; anything else makes the file invalid, so a
hand-edited `keywords.json` can never make the server read or delete a file outside `images/`.

**Sprites** (decision 25). Optional, given as an absolute path to an existing `.json` file of at most
10 MB that core's `deserializeSprite` accepts (errors: "sprite path must be absolute", "sprite must be a
.json file written by save", "sprite is larger than 10 MB", "<path>: <reason from deserializeSprite>"). The
bytes are copied unchanged to `sprites/<randomUUID>.json`. Same rules as images: linking again without
`sprite` keeps the old one, with `sprite` replaces it; a stored `sprite` must match
`^[0-9a-f-]{36}\.json$`; a link may have an image, a sprite, both or neither.

**Writes.** One change at a time (a promise queue inside the library). Order: copy the new image and sprite,
write `keywords.json.tmp`, rename it over `keywords.json`, then delete the replaced or unlinked
image and sprite. A crash leaves the old file or the new one, never half of one; at worst an orphan image.

**Reading.** Missing file or folder: an empty library. Invalid JSON or a wrong shape: the file is
renamed to `keywords.corrupt-<ms>.json` (kept for the user), a line goes to stderr, the library
starts empty and the tool result says so. A newer `version`: reads and writes are refused with an
error ("made by a newer ahpixeleditor"), the file is left alone. An image or sprite file that is gone is
reported as missing. A built-in `keywords.json` that cannot be read is an error, never moved aside.

**Built-in and user links together.** `list_keywords` matches the union of both libraries; when a
keyword is in both, only the user's link is listed. Limits (500 links) count the user's links only.
Linking a built-in keyword creates the user's own link, which then hides the built-in one; unlinking it
shows the built-in one again.

**Matching** (`list_keywords(query)`), case-insensitive, on the keyword only (not the description).
Words are runs of letters or digits, with a simple plural turned singular on both sides ("heads" → "head",
"dresses" → "dress"; words of 3 letters or less and words ending in "ss" are kept). A link matches when either
1. every query word is a whole word of its keyword ("bali" finds "bali outfit (resort)"; "human" does not find "humanoid base"), or
2. every word of its keyword outside brackets is a word of the query ("girl in a bali outfit" finds
   both bali outfit links).
No query, or an empty one, lists everything. At most 50 results, sorted by keyword.

**Tools.** None of them waits for the user lock or touches the session.

| Tool | Result text |
|------|-------------|
| `link_keyword(keyword, description, image?, sprite?)` | `ok: saved "<keyword>" (new \| updated)`, plus `, image <absolute path of the copy>` and `, sprite <absolute path of the copy>` when it has them |
| `unlink_keyword(keyword)` | `ok: removed "<keyword>"`, plus `; the built-in link is used again` when one exists; built-in only: error `"<keyword>" is built in and cannot be removed; link_keyword with the same keyword replaces it with your own`; unknown keyword: error `no saved keyword "<keyword>"; use list_keywords to see the saved ones` |
| `list_keywords(query?, mine?)` | `mine: true` lists only the user's links (their taste, decision 27). JSON `[{ keyword, description, image?, sprite?, builtin? }]` with `image` and `sprite` as absolute paths and `builtin: true` on built-in links; no match: `no saved keywords match "<query>"` (not an error); both libraries empty: `the keyword library is empty` |

Validation errors are MCP errors with the reason ("image must be a .png or .jpg file", "image is
larger than 10 MB", "image path must be absolute", "<path> is not a PNG or JPEG file", "the keyword
library is full (500 links)"); the library is unchanged.

**Library tab** (decision 27). Messages, answered only to the editor that sent them:

```ts
interface LibraryEntry { keyword: string; description: string; sprite: boolean; image: boolean; builtin?: true; disabled?: true }
type LibraryMsg =                                            // editor -> server
  | { type: 'library.list' }                                 // -> { type: 'library'; entries: LibraryEntry[] }, the whole union
  | { type: 'library.get'; keyword: string }                 // -> { type: 'library.item'; keyword; sprite?: string /* save file text */; image?: string /* data: URL */ }
  | { type: 'library.link'; keyword: string; description: string; sprite?: string /* save file text */ }
  | { type: 'library.rename'; keyword: string; to: string }
  | { type: 'library.unlink'; keyword: string }
  | { type: 'library.enable'; keyword: string; enabled: boolean };  // any link, built-in included
```

- `library.link`, `library.rename`, `library.unlink` and `library.enable` answer with a fresh `library` list
  (disabled links included, marked); a failure is an `error` message with the same reasons as the tools.
  A malformed `disabled` field in `keywords.json` is ignored, never a reason to move the file aside. A newly
  created link (`link` on a keyword that had none of the user's) starts enabled; rename and unlink leave a
  built-in under the old keyword as it was. A link's sprite text gets the same checks as a
  `sprite` path (10 MB, `deserializeSprite`) and is stored the same way.
- `rename` keeps the link's files. Errors: unknown keyword; a built-in-only keyword ("is built in and
  cannot be renamed"); `to` already one of the user's keywords. Renaming onto a built-in keyword hides it,
  like linking it.
- `library.list` has no 50-link cap (the tab shows everything); `list_keywords` keeps it.
- Opening a link in the editor is the ordinary `load` message with the sprite text.

Known limit: results give image paths, which Claude Code can open; a client that cannot read local
files sees only the description. `shortcut: paths only, return image content from list_keywords if
Claude Desktop users need the pictures.`

---

## 12. Character kits (decision 26)

**Families.** A family is a head size and a canvas. Every body of a family is a sprite of exactly the
family canvas, with the same head outline (skull and top of the neck; the face may differ) at the same
pixels and feet on the same row. The canvas leaves room around the body for hats and wings (about 12 px
on each side and above the head). 0.5.0 builds `chibi` (about 3 heads tall); `normal` (about 6-7 heads,
with `tall` as a body of the same family) comes after it. A child or elderly head is a new family (later).

**Library palette** (32 slots, the same in every kit sprite; colours are our own, chosen by eye):

| Slots | Use |
|-------|-----|
| 0 | transparent |
| 1 | outline |
| 2-5 | skin, darkest to lightest (elf ears, bare horns use it too) |
| 6-9 | hair, darkest to lightest (also fur: beast ears, fur tails) |
| 10-11 | eye iris dark, light |
| 12 | white (eye whites, highlights, teeth) |
| 13 | mouth and blush |
| 14-16 | base top (tank top) |
| 17-19 | base bottom (shorts) |
| 20-21 | shoes |
| 22-25 | metal (blades, frames of glasses, earrings, armour bits) |
| 26-28 | wood and leather (staffs, bags, belts, hat brims) |
| 29-31 | accent (horns, wings, hat cloth, gems) |

Two parts that use the same material change colour together; that is accepted (Claude can redraw one).
Outfits Claude draws add their own colours after slot 31.

**Keywords.** `<family> <words a request contains> (<slot or variant>)` (the `normal` family instead:
`<words> (normal <slot>)`, see Phase 4 below), because matching needs every
unbracketed word in the request (§11): `chibi girl (base)`, `chibi muscular (base)`, `chibi ponytail (hair)`,
`chibi elf (ears)`, `chibi cat (ears)`, `chibi cat (tail)`, `chibi demon (horns)`, `chibi glasses (round)`,
`chibi witch hat (hat)`, `chibi sword (held)`. Races use the race word (users say "elf girl"); accessories use the
object word (users say "glasses"). `list_keywords("chibi")` is the catalogue of a family (at most 50
results, so a family stays under 50 links). Text-only links: `chibi (kit)` (canvas, layer order, how to
assemble), `skin (ramps)`, `hair (ramps)` (named 4-colour ramps for slots 2-5 and 6-9, including
fantasy skins such as green, blue and grey).

**Descriptions.** Short (parts at most 300 characters) so the family catalogue stays small. Fixed phrases,
parsed by a library test:
- every kit sprite: `<w>x<h> px` (as today);
- a base: `Anchors: head X,Y; hand-l X,Y; hand-r X,Y; back X,Y; tail X,Y.` (`head` is the same in every
  body of a family; the others are per body; `hand-l` is the figure's left hand, on the viewer's right);
- a part: `Pin: <anchor> X,Y.` = the point in the part that goes on that anchor, so the part is pasted at
  `(anchorX - X, anchorY - Y)`. A two-piece part (hair with a back piece) has layers named `back` and
  `front`, pasted separately.

**Layer order** (bottom to top), written in `chibi (kit)`: back pieces (hair `back`, wings, tail), body,
outfit drawn by Claude, hair `front`, ears, horns, hat, glasses and earrings, held items.

**Assembly** (what `chibi (kit)` tells Claude): save any work; `load` the base (a new character, like
`create_sprite`); paste back pieces with `below` set to the body layer; draw the outfit on a new layer
(`add_layer`, reading the body with `get_pixels`); then paste the front parts on top in layer order (a part
added later that belongs lower uses `below`); recolour skin and hair with one `set_palette` (read the
palette with `get_sprite_info`, replace slots 2-5 / 6-9 with a ramp).

**`paste_sprite(path, x?, y?, layer?, below?, frame?)`** (server tool, one transaction, `author: 'ai'`,
waits for the user lock like other drawing tools):
- `path`: an absolute path to a save file (at most 10 MB, checked with `deserializeSprite`); usually a
  `sprite` path from `list_keywords`. Its frame 0 is pasted into `frame` (default the current frame).
- `x`, `y`: integers (default 0, may be negative), where the pasted sprite's top-left lands.
- `layer`: paste only the source layer with this name (error if none); default all layers that have pixels.
- `below`: a target layer (id or name); the new layers go just under it. Default: on top.
- Each pasted layer becomes a new layer with the source layer's name, in source order; the topmost new
  layer becomes current. Pixels keep their indexes; index 0 is skipped (transparent shows through);
  pixels outside the canvas or the AI area are skipped. The palette is never changed, so the tool works
  while an AI area is set.
- Errors, document unchanged: the source uses an index the target palette does not have ("<path> uses
  colour <i> but this sprite has <n> colours; paste_sprite keeps colour indexes, so both sprites need the
  same palette"), nothing to paste (every pasted pixel is 0 or off the canvas), bad `layer` or `below`.
- Result: `ok: pasted <n> layer(s) "<names>" at <x>,<y>`.

```ts
// core/src/paste.ts (pure), exported from index.ts
function pasteCmds(target: Sprite, source: Sprite, opts: {
  x: number; y: number; frame: number;
  layer?: string;          // source layer name
  below?: string;          // target layer id
  newLayerId: () => string;
}): Cmd[];                 // [addLayer{index?}, setPixels, addLayer, setPixels, ...]; throws on the errors above
// commands.ts: addLayer gains `index?: number` (0..layers.length, integer; default on top); undo unchanged
```

**Making kit sprites** (repeatable, scripts under `packages/server/scripts/` are not in the npm package):
- Small parts (ears, horns, glasses, earrings, hats, held items, tails, simple wings): drawn by Claude in
  code on a layer above the canonical base, using only library palette slots, then cropped and saved.
- Bodies and hair: the canonical base is upscaled x8 (nearest) onto a flat green 1024x1024 canvas at a
  multiple of 8, and the generator (SDXL base 1.0 + pixel-art-xl LoRA, the only shippable pair, decision 25)
  repaints only a masked region: the hair region for a hairstyle, the region below the neck for a body.
  The result is imported at grid 8, aligned to the base by the offset where unchanged pixels match best,
  and the changed pixels become the part.
  *Spike result (0.5.0 Phase 2): works for both.* Setup: base x8 nearest at a multiple of 8 (girl 72x112 at
  224,64), flat `#00ff00` around it; mask is a black/white PNG in sprite pixels x8; SDXL base 1.0 + pixel-art-xl
  at strength 1.0, `dpmpp_2m` `karras`, 28 steps, cfg 6.5; negative "blurry, smooth shading, gradient, 3d render,
  photo, text, watermark, extra limbs, deformed, cropped, background scenery".
  - Bald first, in code, not by the generator: inpainting the old hair's outline fills that whole shape with
    skin (a huge head). Code: hair pixels inside a skull ellipse above the jaw become skin, the rest
    transparent, forehead above the brows filled, eyes kept, then a 1 px outline around the head.
  - Hair: mask = head ellipse grown about 8 px (more for long hair), minus the face box, above the shoulders.
    `SetLatentNoiseMask` at denoise 0.95 keeps the hair tight on the skull (best); `VAEEncodeForInpaint` at 1.0
    gives fuller hair. Prompt: "pixel art, chibi girl with <hairstyle>, plain flat green background". 3/3 seeds
    sat on the head with no gap.
  - Body: mask = every opaque pixel from the neck row down, grown 8 px (a 4 px margin is too tight for a
    muscular body). Both encoders work (6/6 seeds); clothes colours drift, which the palette remap fixes.
- *Chibi kit as built (Phase 2).* Canvas 80x120, head anchor 39,12 (top of the skull), feet on row 116,
  base layer named `body`. Only the girl body was picked from the generated set (made bald in code); the boy
  body was repainted below the neck of the girl's head and the head rows copied back, so every base has the
  identical head by construction. Hair keywords carry only the words a request uses (`chibi long (hair)`,
  `chibi short (hair)`), the cut goes in the description. Making a part from a repaint: `import-generated.mjs`
  (cells at grid 8, aligned by best match), keep in-mask pixels that differ from the base, hair onto slots
  6-9 by brightness (very dark to 1), then `extract-part.mjs`. Library colours: `scripts/library-palette.json`.
- *Phase 3.* `chibi muscular (base)` and `chibi heavy (base)` were repainted below the neck like the boy; the
  generator drew them shorter, so the legs were lengthened in code (a mid-leg row repeated) to put the feet on
  row 116, and the floor shadow removed. Hair from the generator except the buzz cut (3/3 seeds came out bald;
  drawn as stubble in code). All race parts and accessories are drawn in code. Back pieces (wings, tails) are
  one layer named `back`; held items hang from `hand-r`, wings and the bag from `back`, tails from `tail`. The
  editor's *Paste into sprite* uses the anchors of the base last opened from the Library tab (kit defaults,
  the girl's, until then).
- *Normal kit (Phase 4).* Canvas 64x128, head anchor 31,12, feet on row 126, about 7 heads tall. The woman was
  generated text-to-image (front view, grid 8), remapped, made bald and given a hand-drawn neutral face in code; the
  other four bodies were repainted below her neck, the grey floor shadow removed (the most common grey on the rim),
  legs lengthened to row 126 and her head rows copied back. `tall` has the same head and feet as the others, so it
  is the lanky body (long legs, high waist), not a taller sprite. **Keywords put the family in the brackets**
  (`woman (normal base)`, `long hair (normal hair)`, `elf (normal ears)`), because matching needs every unbracketed
  word in the request and nobody writes "normal"; `list_keywords("normal")` is still the catalogue. The cost: a chibi
  request with "muscular" or "cat" also lists the normal part; Claude picks by family. `humanoid (base)` is removed.
  The editor's *Paste into sprite* defaults to the woman's anchors on a 64x128 canvas, the chibi girl's otherwise.
- `remap-palette.mjs <in.json> <map.json> <out.json>`: rewrites indexes into library slots (map written by
  hand or by Claude: old index to slot) and drops unused colours.
- `extract-part.mjs <base.json> <edited.json> <out.json>`: pixels that differ from the base; those where the
  base is transparent go to layer `back`, the rest to `front`; cropped to their bounding box; prints the
  pin for the description.

**Size budget** (test): every file under `packages/server/library/` together at most 1 MiB, each sprite
file at most 32 KB, kit sprites use exactly the library palette and at most 2 layers. Estimate for 0.5.0:
4 chibi bodies on an about 80x120 canvas about 14 KB each, 10 hairstyles about 6 KB each, about 15 small
parts about 1-2 KB each: about 140 KB for the chibi kit; the `normal` family about 70 KB; the whole
library about 300 KB (gzip in the npm package roughly a third of that).
