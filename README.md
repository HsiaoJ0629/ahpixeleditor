# ahpixeleditor

A browser pixel-art editor that Claude draws on live through [MCP](https://modelcontextprotocol.io).
You watch every AI stroke appear, undo any AI step on its own, and recolour or edit the result
yourself in the same document.

![The editor showing a slime Claude drew on its own layer, with the AI steps in the history panel](https://raw.githubusercontent.com/HsiaoJ0629/ahpixeleditor/main/docs/screenshot.png)

Inspired by [Aseprite](https://www.aseprite.org/). Not affiliated with or endorsed by it, and it
contains none of its code.

## Features

- Indexed colour: changing a palette slot recolours every pixel that uses it.
- Layers (visible / locked) and frames.
- AI strokes play back pixel by pixel in the editor.
- One shared undo history for you and the AI. Each AI tool call is one undo step.
- "Revert last AI step" removes the AI's last change but keeps your edits on top of it.
- While you draw a stroke, AI calls wait (up to 5 s) so the two never collide.
- Animation: play frames at their own durations, onion skin, and export a sprite sheet PNG.
- Save and Open the document as a `.json` file, from the editor or through the `save` / `load` tools.
- Zoom in and out (up to 64×, less for big sprites so the canvas stays at most 4096 px) or fit to the window.
- Change the canvas size (common sizes or custom; crop or extend at any of 9 anchors), undoable, in the editor or with `resize_canvas`.
- Export an `.aseprite` file (layers, frames, palette) with **Export .aseprite** or the `export_aseprite` tool.
- Import a picture as pixel art: **Import image** in the editor (any format your browser reads) or the
  `import_image` tool (PNG). Pick a palette style (black & white, sepia, 4-shade green, 15-bit colour or
  auto), colour count, dithering, fit or crop, and "white to transparent" for a plain white background.
  At the current size it adds a layer (one undo step); at 16x16, 32x32, 64x64 or a custom size it starts
  a new sprite instead. Photos usually need dithering to read at 32x32.
- Select an area (`M`) to limit the AI to it: its drawing only changes pixels inside the selection,
  and palette changes are refused until you clear it (`Esc`).

## Requirements

- Node.js 22.22 or newer
- Claude Code (or another MCP client, e.g. Claude Desktop)

## Connect it to Claude

No install step: the server runs from npm with `npx`.

### Claude Code

```sh
claude mcp add ahpixeleditor -- npx -y ahpixeleditor
```

On native Windows (not WSL), `npx` must be started through `cmd`:

```sh
claude mcp add ahpixeleditor -- cmd /c npx -y ahpixeleditor
```

### Claude Desktop

Add this to `claude_desktop_config.json` (Settings → Developer → Edit Config) and restart Claude Desktop:

```json
{
  "mcpServers": {
    "ahpixeleditor": {
      "command": "npx",
      "args": ["-y", "ahpixeleditor"]
    }
  }
}
```

On Windows, use `"command": "cmd"` and `"args": ["/c", "npx", "-y", "ahpixeleditor"]`.

### From a clone of this repo

```sh
git clone https://github.com/HsiaoJ0629/ahpixeleditor.git
cd ahpixeleditor
npm install
npm run build
```

The repo ships a `.mcp.json`, so starting `claude` in the repo folder offers the `ahpixeleditor`
server (built from source). Approve it when asked, or run `/mcp`.

### The editor inside Claude Desktop

Claude Desktop can show the editor inside the conversation (an MCP App). Ask Claude to "open the pixel editor" (it calls the `open_editor` tool). What Claude draws appears there within about a second, and you can draw in it too. It talks to the server through Claude Desktop, not through the network. Claude Code does not show embedded apps; use the browser editor at http://localhost:7777 there. The browser editor keeps working next to the embedded one.
Two differences in the embedded editor: AI calls do not wait while you draw a stroke (there is no
lock), and the hidden tool it syncs through relies on Claude Desktop keeping it away from the model.

## Use it

1. Start a Claude session with the server connected. The server starts with it.
2. Open **http://localhost:7777** in your browser.
3. Ask Claude to draw, for example:
   > Create a 32×32 sprite with a 16-colour palette and draw a slime on its own layer.
   > Check render_preview and fix mistakes.

Editor shortcuts: `B` pencil, `E` eraser, `G` fill, `I` picker, `M` select AI area, `Esc` clear it,
`Ctrl` + `+` / `-` zoom (or Ctrl+wheel, or `+` / `-` alone), `Ctrl+0` or `0` fit and centre, hold `Space` (or
the middle mouse button) and drag, or use the wheel, to move the canvas anywhere, `Ctrl+Z` undo, `Ctrl+Y` or `Ctrl+Shift+Z` redo (`Cmd` on macOS).

Only one session can run at a time (it uses port 7777). The document lives in the server's memory
and is lost when the Claude session ends; use **Save** (or the `save` tool) to keep it, and
`export_png` for an image.

## Examples

### A slime, drawn from a prompt

The screenshot at the top. Claude got the prompt above, designed a 32×32 slime with a 16-colour
palette on its own layer, checked `render_preview`, and fixed its own mistake: the first ground
shadow was too dark and merged with the outline, so it lightened that palette slot and widened the
shadow with two `rect` calls.

### A ninja, recreated from a reference image

![A pixel-art ninja reference image on the left, and the 88×123 sprite drawn through the MCP server on the right](https://raw.githubusercontent.com/HsiaoJ0629/ahpixeleditor/main/docs/example-ninja.png)

Left: the reference image. Right: the sprite drawn through the MCP server. A small script measured
the reference's pixel grid (about 5 image pixels per art pixel), took one colour per cell, made the
white background transparent and reduced the colours to a 16-colour palette. The MCP tools then
drew the result: `create_sprite(88, 123, palette)`, `add_layer("ninja")`, and 11
`draw_pixel_map` calls of 12 rows each, so the editor played it back top to bottom and each band is
one undo step.


## MCP tools

| Tool | What it does |
|------|--------------|
| `create_sprite(width, height, palette?)` | New sprite (replaces the current one, clears history) |
| `get_sprite_info()` | Size, palette, layers, frames, current layer/frame |
| `set_palette(colors)` / `set_palette_color(index, color)` | Change the palette |
| `draw_pixel_map(x, y, rows, legend)` | Draw a text grid; the main drawing tool |
| `draw_pixels(points)`, `line(...)`, `rect(...)`, `fill(x, y, index)` | Basic drawing |
| `add_layer(name)`, `select_layer(layer)` | Layers |
| `add_frame(duration?, copy?)`, `select_frame(index)`, `set_frame_duration(index, duration)` | Frames |
| `export_sprite_sheet(path, scale?)` | Save all frames side by side as one PNG |
| `get_pixels(layer?, frame?)` | Read a layer back as a text grid |
| `render_preview(scale?)` | PNG preview of the current frame |
| `undo()` | Undo the newest step |
| `export_png(path, scale?)` | Save the current frame as a PNG |
| `resize_canvas(width, height, anchor?)` | Crop or extend the canvas; the art stays at the anchor (default `center`) |
| `export_aseprite(path)` | Save layers, frames and palette as an `.aseprite` file (uncompressed; no tags or slices) |
| `import_image(path, style, colors?, dither?, mode?, whiteToTransparent?, name?, width?, height?)` | Turn a PNG into pixel art. `style` is `bw`, `sepia`, `green4`, `rgb15` or `auto` (`colors` 2..255, default 16); `mode` is `fit` (default) or `crop`. Without `width`/`height`: a new layer at the sprite size, one undo step, refused while an area is selected. With both (1..256): a new sprite, like `create_sprite` |
| `open_editor()` | Show the editor inside the conversation (Claude Desktop and other MCP Apps clients only) |
| `save(path)` / `load(path)` | Save the document to a `.json` file / open one (load replaces the sprite and clears history) |

The drawing tools also take optional `layer` (id or name) and `frame`; by default they draw on the
current layer and frame. Palette index 0 is always transparent. Coordinates, frames and indices
start at 0.

## Development

```sh
npm test        # vitest, all packages
npm run build   # core, server, editor
```

- `packages/core`: document model, commands, history, render (no UI or network code).
- `packages/server`: MCP over stdio, plus HTTP and WebSocket on `127.0.0.1:7777`.
- `packages/editor`: Angular + `<canvas>` editor.

Design notes: [docs/design.md](https://github.com/HsiaoJ0629/ahpixeleditor/blob/main/docs/design.md).
Set `AHPIXELEDITOR_PORT` to run the server on another port.

## Licence

[MIT](https://github.com/HsiaoJ0629/ahpixeleditor/blob/main/LICENSE) © 2026 HsiaoJ0629. Third-party notices: [THIRD_PARTY_NOTICES.md](https://github.com/HsiaoJ0629/ahpixeleditor/blob/main/THIRD_PARTY_NOTICES.md).
