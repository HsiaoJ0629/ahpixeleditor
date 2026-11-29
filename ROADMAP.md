# Pixel Editor + MCP — Roadmap

Source: [draft-plan.md](draft-plan.md). This file turns that plan into trackable steps.
Tick a box when the step is done and its tests pass.

## Goal
A browser pixel-art editor that Claude draws on live through MCP. The user watches
every stroke, can undo each AI step, and can recolour afterwards.

**Final goal:** publish it on GitHub as open source under the MIT licence, with nothing in
the repo that we don't have the right to release.

Design is inspired by Aseprite. Ideas and architecture can be learned from; its code cannot
be copied (most of it is under a proprietary EULA). Some of its modules are MIT (the draft names
`undo`, `observable`, `laf`, `clip`, `ui`; check each file's licence header before relying on
that). Default: copy no Aseprite code at all, MIT or not, and write everything ourselves.

## Ground rules (apply to every phase)
- `core` has no UI or network dependencies. `server` and `editor` both depend on `core`.
- Nothing changes the document except commands. The AI and the user use the same commands.
- One MCP tool call = one transaction = one undo step.
- The server owns the document. The editor only shows it and sends requests.
- MCP uses stdio, so the server never writes logs to stdout (stderr only).
- Build one phase at a time, start each in plan mode, run tests at the end, commit when green.
- Keep `docs/design.md` up to date when a decision changes.

### Licence rules (so the repo can be MIT)
- No Aseprite code, comments or doc text pasted into this repo. Read it, close it, write it your own way.
- If code is ever adapted from an Aseprite MIT module, keep its copyright line and add it to
  `THIRD_PARTY_NOTICES.md` in the same commit.
- `docs/design.md` describes ideas in our own words; it links to Aseprite files instead of quoting them.
- Only add dependencies with permissive licences (MIT, ISC, BSD, Apache-2.0). No GPL/AGPL.
- Every asset (icons, fonts, sample sprites) is made by us or has a compatible licence, recorded
  in `THIRD_PARTY_NOTICES.md`.
- The product name and logo don't use "Aseprite" (trademark). Saying "inspired by Aseprite" in the README is fine.

## Milestones
| # | Milestone | Done when |
|---|-----------|-----------|
| M0 | Design written | `docs/design.md` covers data model, commands, MCP tool list |
| M1 | Core works headless | All `core` tests pass, including undo/redo and recolour |
| M2 | Claude can draw blind | Claude creates a sprite and checks it with `render_preview`, no editor needed |
| M3 | User can watch and edit | Editor shows AI strokes live; user edits reach the server |
| M4 | End-to-end demo | The slime test prompt passes every check in Phase 4 |
| M5 | Public release | Public MIT repo on GitHub that passes the Phase 5 licence audit |

---

## Phase 0 — Setup and research (no product code)

### Setup
- [x] `git init`, `.gitignore` (node_modules, dist, coverage)
- [x] Pick the project name (no "Aseprite" in it)
- [x] `LICENSE` (MIT, with your name as copyright holder) and `"license": "MIT"` in every `package.json`
- [x] Empty `THIRD_PARTY_NOTICES.md` to fill in as dependencies and assets are added
- [x] Root `package.json` with npm workspaces: `packages/core`, `packages/server`, `packages/editor`
- [x] Shared `tsconfig.base.json` (strict mode); vitest set up at the root
- [x] Root scripts: `build`, `test`, `dev` (server + editor together)

### Research
- [x] Clone aseprite to a folder outside this repo (keeps its code out of our history)
- [x] Read `src/README.md` (module layers)
- [x] Read `src/doc` (sprite, layer, frame, cel, image, palette)
- [x] Read `src/undo` (undo history, MIT)
- [x] Read `src/app/cmd` and transaction code to see how commands group into one undo step
- [x] Read the Lua scripting API docs; list functions worth mirroring as MCP tools

### Deliverable: `docs/design.md`
- [x] Data model, with how ours differs from Aseprite and why
- [x] Command and transaction design (execute/undo, grouping, author)
- [x] MCP tool list mapped to the Lua functions they mirror
- [x] WebSocket message format (see Phase 2)
- [x] The decisions at the bottom of this file

**Done when:** M0 reached.

---

## Phase 1 — Core document (`packages/core`)

### 1.1 Data model
- [x] `Palette { colors: string[] }` — `#rrggbb` strings, 1..256 entries; index 0 is always transparent
- [x] `Image { width, height, pixels: Uint8Array }` — each byte is a palette index
- [x] `Layer { id, name, visible, locked }`
- [x] `Frame { duration }` (ms)
- [x] `Cel { layerId, frame, image }` — one per layer × frame; image is always sprite-sized (no x/y offset, see design.md §2)
- [x] `Sprite { width, height, colorMode: 'indexed', palette, layers, frames, cels }`
- [x] `createSprite(w, h, palette)` with one layer, one frame, one empty cel
- [x] Bounds checks: pixels outside the image are ignored, never wrap or throw

### 1.2 Commands
Commands are plain data; `executeCmd(sprite, cmd)` runs one and returns its undo data, `undoCmd(sprite, undoData)`
reverses it (design.md §3). Undo data holds only what is needed to undo (for pixel commands: the old indices of the pixels it changed).

- [x] `SetPixels` — list of `{x, y, index}`
- [x] `PixelMap` — char grid + legend (char → palette index); `.` or space = skip
- [x] `Line` — Bresenham, inclusive of both ends
- [x] `Rect` — outline or filled
- [x] `Fill` — flood fill, 4-connected, on the target cel only
- [x] `SetPaletteColor` — changes one slot; every pixel using it recolours for free
- [x] `AddLayer` — undo removes it and its cels
- [x] `AddFrame` — empty, or `copy: true` copies the last frame's cels; undo removes it and its cels
- [x] `SetPalette` — replaces the whole palette (for `set_palette`); pixels using a removed index become 0, undo restores them
- [x] `SetLayerProps` — name / visible / locked (the editor toggles must be commands too)
- [x] `resolvePixels(sprite, cmd)` — ordered, clipped pixels a drawing command writes; shared by execute and editor playback
- [x] Commands are plain data (JSON-serialisable) so the server and editor can send them
- [x] Commands refuse to draw on a locked layer

### 1.3 Transactions and history
- [x] `Transaction { id, label, author: 'ai' | 'user', cmds }`
- [x] `History.apply(tx)`, `undo()`, `redo()`; a new transaction clears the redo stack
- [x] One shared stack for AI and user, strict order (decision 1)
- [x] `revertOf(entry, sprite)` — builds the revert transaction for decision 2 from the entry's undo data (pixels and palette slots only)
- [x] Events (observer pattern): `applied`, `undone`, `redone`
- [x] If a command fails halfway, the commands already run are undone (all or nothing)

### 1.4 Rendering
- [x] `render(sprite, frame)` → RGBA `Uint8ClampedArray`, visible layers bottom to top
- [x] Index 0 renders as transparent

### 1.5 Tests (vitest)
- [x] Each command: execute gives the expected pixels; undo restores the exact old state
- [x] Undo/redo many transactions in a row, then redo after a new transaction (redo cleared)
- [x] Palette recolour: change slot 3, every slot-3 pixel renders in the new colour
- [x] Hidden layer is left out of `render`; locked layer rejects drawing
- [x] Out-of-bounds drawing does not throw
- [x] Serialise → deserialise a transaction gives the same result
- [x] Revert: AI rect, then user paints over part of it, then revert → AI pixels gone, user pixels kept

**Done when:** M1 reached; `npm test -w packages/core` is green.

---

## Phase 2 — MCP server (`packages/server`)

### 2.1 Process
- [ ] Node entry point; MCP over stdio with `@modelcontextprotocol/sdk`
- [ ] Holds the one authoritative `Sprite` + `History` in memory
- [ ] Tracks the current layer and frame (used by drawing tools when no layer is given)
- [ ] All logs go to stderr

### 2.2 MCP tools
Every tool that changes the sprite runs as exactly one transaction with `author: 'ai'`
and a readable label (e.g. `"rect 4,4 12x12 #3"`).

Document
- [ ] `create_sprite(width, height, palette?)` — replaces the current sprite, clears history (deliberate exception to the command rule, design.md §4)
- [ ] `get_sprite_info` — size, palette, layers, frames, current layer/frame

Palette
- [ ] `set_palette(colors)`
- [ ] `set_palette_color(index, color)`

Drawing (optional `layer`, `frame`; defaults to current)
- [ ] `draw_pixel_map(x, y, rows, legend)` — main tool for drawing shapes
- [ ] `draw_pixels(points)`
- [ ] `line(x1, y1, x2, y2, index)`
- [ ] `rect(x, y, w, h, index, filled?)`
- [ ] `fill(x, y, index)`

Structure
- [ ] `add_layer(name)`, `select_layer(id | name)`
- [ ] `add_frame(duration?, copy?)` (default empty), `select_frame(index)`

Reading
- [ ] `get_pixels(layer?, frame?)` — char grid + legend, so Claude can read it back as text
- [ ] `render_preview(scale?)` — scaled PNG (pngjs) returned as an MCP image

History and output
- [ ] `undo` — undoes the last transaction (adds no transaction; deliberate exception, design.md §4)
- [ ] `export_png(path, scale?)` — writes a PNG to disk

Input checks on every tool: indices inside the palette, coordinates are integers,
hex colours valid, grid rows the same length. Bad input returns a clear error, not a crash.

### 2.3 WebSocket (port 7777)
- [ ] On connect: send a full snapshot (sprite + history labels)
- [ ] Server → editor: `tx.applied` (with the commands), `tx.undone` / `tx.redone` (with the full new state), `error`, `lock.denied`; messages that change the document carry a version (design.md §5)
- [ ] Editor → server: `tx.submit` (user transaction), `undo`, `redo`, `revert.lastAi`, `lock`, `unlock`
- [ ] Server applies user transactions to the authoritative sprite, then broadcasts them
- [ ] If port 7777 is taken, exit at startup with "another session is already running" (decision 7)
- [ ] Serve the built editor (`packages/editor/dist`) over HTTP on the same port (decision 6)
- [ ] Listen on `127.0.0.1` only; reject WS upgrades whose `Origin` is not `http://localhost:7777` or `http://127.0.0.1:7777`
- [ ] Overwrite client-supplied `addLayer.id` in `tx.submit` with a server id

### 2.4 Lock
- [ ] Editor sends `lock` when the user starts a stroke and `unlock` when it ends
- [ ] While locked, AI tool calls wait up to 5 s, then return `"busy"`
- [ ] Lock is released automatically if the editor disconnects

### 2.5 Tests
- [ ] Each tool called through an MCP client in-process; check the resulting sprite
- [ ] One tool call adds exactly one history entry
- [ ] `render_preview` returns a valid PNG of the expected size
- [ ] WebSocket: a fake client gets the snapshot, then each transaction
- [ ] Lock: AI call during a user lock waits, then returns `"busy"` after 5 s
- [ ] Second server on a taken port exits with the clear message
- [ ] `GET /` serves the editor's `index.html`
- [ ] WS upgrade with a foreign or missing `Origin` is rejected; one with `http://localhost:7777` is accepted

**Done when:** M2 reached; Claude (via MCP Inspector or Claude Code) can create and
inspect a sprite with no editor open.

---

## Phase 3 — Editor (`packages/editor`, Angular + `<canvas>`)

### 3.1 Connection and rendering
- [ ] Opened from `http://localhost:7777` (served by the server); connect to `ws://localhost:7777`;
  load the snapshot; reconnect if dropped
- [ ] Show the sprite at zoom ×16 with a pixel grid; checkerboard for transparency
- [ ] Re-render from `core.render` after every change
- [ ] The editor's copy changes only from server messages (no optimistic apply); a version gap triggers reconnect

### 3.2 Watching the AI
- [ ] Play AI transactions pixel by pixel, about 10 ms per pixel
- [ ] Cap each transaction at 1–2 s of playback, then draw the rest at once
- [ ] Queue transactions that arrive while one is still playing
- [ ] "Skip animation" button

### 3.3 User tools
- [ ] Pencil, eraser (index 0), fill, colour picker
- [ ] One stroke (mouse down → up) = one user transaction; shown as a preview overlay until the server echoes it back
- [ ] Palette editor: click a slot to pick it, edit its colour → `SetPaletteColor`
  (every pixel using that slot recolours)

### 3.4 Panels
- [ ] Layers: list, add, select, toggle visible, toggle locked
- [ ] Frames: basic timeline, add, select
- [ ] History: each transaction's label and author (AI / user), newest on top

### 3.5 Undo
- [ ] Undo / redo buttons and Ctrl+Z / Ctrl+Y
- [ ] "Revert last AI step" — sends `revert.lastAi`; the server builds and applies the inverse (decision 2)

### 3.6 Tests
- [ ] Unit tests for tool → command mapping (pencil stroke gives the right `SetPixels`)
- [ ] Manual check list: draw, undo, recolour, hide layer, reconnect

**Done when:** M3 reached.

---

## Phase 4 — Wire up and test end to end
- [ ] Add the server to the Claude Code MCP config (and Claude Desktop if used)
- [ ] Document setup in `README.md`: install, build, add to MCP config, open `http://localhost:7777`
- [ ] Run the test prompt:
  > Create a 32×32 sprite with a 16-colour palette and draw a slime on its own layer.
  > Check render_preview and fix mistakes.
- [ ] Check: AI strokes play live in the editor
- [ ] Check: each AI tool call undoes as one step
- [ ] Check: editing a palette slot recolours the slime
- [ ] Check: hiding the slime layer hides it
- [ ] Check: user edits while Claude is working do not corrupt the sprite (lock works)
- [ ] Write down problems found; fix or move them to Later

**Done when:** M4 reached.

---

## Phase 5 — Open-source release (MIT on GitHub)

### 5.1 Licence audit
- [ ] Search the repo for Aseprite text: `grep -ri "aseprite\|igara\|david capello"`; every hit
  is a link or "inspired by" line, never copied code or doc text
- [ ] If any code was adapted from an Aseprite MIT module, its notice is in `THIRD_PARTY_NOTICES.md`
- [ ] Dependency licence check (e.g. `npx license-checker --production --summary`):
  only permissive licences
- [ ] Every asset (icons, fonts, sample sprites) has a known source and licence
- [ ] `git log` history has no secrets, local paths or files that were deleted but are still in history

### 5.2 Repo files
- [ ] `README.md`: what it is, screenshot/GIF, setup, MCP config, "inspired by Aseprite, not affiliated"
- [ ] `LICENSE` (MIT) at the root; `"license": "MIT"` in every `package.json`
- [ ] `THIRD_PARTY_NOTICES.md` complete
- [ ] `CONTRIBUTING.md` (short: how to run tests, the licence rules above)
- [ ] GitHub Actions CI: install, build, test on every push and pull request

### 5.3 Publish
- [ ] Create the public GitHub repo and push
- [ ] Tag `v0.1.0` with release notes
- [ ] Optional: publish `packages/server` to npm so people can add it with `npx`

**Done when:** M5 reached.

---

## Later (not scheduled)
- Onion skin
- Frame animation playback
- Sprite sheet export
- `.aseprite` file export (build it from Aseprite's published file-format spec, not from its source code)
- Selections
- MCP App version that renders the editor inside Claude
- Save / load the document (today it lives only in server memory)

---

## Decisions (record in `docs/design.md` during Phase 0)
1. **Shared history:** AI and user share one undo stack in strict order. Undo always removes
   the newest transaction, whoever made it.
2. **Revert last AI step:** applied as a new inverse transaction (`author: 'user'`), not by
   rewinding history. It restores only pixels that still hold the value the AI wrote; pixels
   the user changed since are left alone.
3. **Lock timeout:** AI calls wait up to 5 s while the user draws, then return `"busy"`.
4. **Animation cap:** each AI transaction plays for at most 1–2 s; the rest is drawn at once.
5. **Server lifetime:** the document lives only in server memory and is lost when the MCP
   session ends. Accepted for now; save/load stays in Later.
6. **Editor hosting:** the server also serves the built editor over HTTP, so there is one thing to start.
7. **One session only:** if port 7777 is taken, the new server fails at startup with a clear
   message saying another session is already running.
8. **Licence:** the whole repo is MIT and goes public on GitHub. Licence rules in Ground rules apply from day one.
9. **Data model cuts:** indexed only, one palette, sprite-sized dense cels with no offset, flat layers, 0-based numbers everywhere.
10. **Editor copy is never optimistic:** it changes only from server messages; undo/redo arrive as full state; revert runs on the server.
