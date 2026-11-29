# ah-pixel-editor

A browser pixel-art editor that Claude draws on live through [MCP](https://modelcontextprotocol.io).
You watch every AI stroke appear, undo any AI step on its own, and recolour or edit the result
yourself in the same document.

![The editor showing a slime Claude drew on its own layer, with the AI steps in the history panel](docs/screenshot.png)

Inspired by [Aseprite](https://www.aseprite.org/). Not affiliated with or endorsed by it, and it
contains none of its code.

## Features

- Indexed colour: changing a palette slot recolours every pixel that uses it.
- Layers (visible / locked) and frames.
- AI strokes play back pixel by pixel in the editor.
- One shared undo history for you and the AI. Each AI tool call is one undo step.
- "Revert last AI step" removes the AI's last change but keeps your edits on top of it.
- While you draw a stroke, AI calls wait (up to 5 s) so the two never collide.

## Requirements

- Node.js 22.22 or newer
- Claude Code (or another MCP client, e.g. Claude Desktop)

## Install and build

```sh
git clone https://github.com/HsiaoJ0629/ahpixeleditor.git
cd ahpixeleditor
npm install
npm run build
```

`npm run build` must have run at least once before the MCP server can start: it compiles the server
and the editor the server serves.

## Connect it to Claude

### Claude Code (in this folder)

The repo ships a `.mcp.json`, so starting `claude` in the repo folder offers the
`ah-pixel-editor` server. Approve it when asked (or run `/mcp`).

### Claude Code (from any folder)

```sh
claude mcp add ah-pixel-editor -- node /absolute/path/to/ahpixeleditor/packages/server/dist/index.js
```

### Claude Desktop

Add this to `claude_desktop_config.json` (Settings → Developer → Edit Config) and restart Claude Desktop:

```json
{
  "mcpServers": {
    "ah-pixel-editor": {
      "command": "node",
      "args": ["/absolute/path/to/ahpixeleditor/packages/server/dist/index.js"]
    }
  }
}
```

## Use it

1. Start a Claude session with the server connected. The server starts with it.
2. Open **http://localhost:7777** in your browser.
3. Ask Claude to draw, for example:
   > Create a 32×32 sprite with a 16-colour palette and draw a slime on its own layer.
   > Check render_preview and fix mistakes.

Editor shortcuts: `B` pencil, `E` eraser, `G` fill, `I` picker, `Ctrl+Z` undo, `Ctrl+Y` or
`Ctrl+Shift+Z` redo (`Cmd` on macOS).

Only one session can run at a time (it uses port 7777). The document lives in the server's memory
and is lost when the Claude session ends; use `export_png` to keep a result.

## MCP tools

| Tool | What it does |
|------|--------------|
| `create_sprite(width, height, palette?)` | New sprite (replaces the current one, clears history) |
| `get_sprite_info()` | Size, palette, layers, frames, current layer/frame |
| `set_palette(colors)` / `set_palette_color(index, color)` | Change the palette |
| `draw_pixel_map(x, y, rows, legend)` | Draw a text grid; the main drawing tool |
| `draw_pixels(points)`, `line(...)`, `rect(...)`, `fill(x, y, index)` | Basic drawing |
| `add_layer(name)`, `select_layer(layer)` | Layers |
| `add_frame(duration?, copy?)`, `select_frame(index)` | Frames |
| `get_pixels(layer?, frame?)` | Read a layer back as a text grid |
| `render_preview(scale?)` | PNG preview of the current frame |
| `undo()` | Undo the newest step |
| `export_png(path, scale?)` | Save the current frame as a PNG |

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

Design notes: [docs/design.md](docs/design.md). Plan: [ROADMAP.md](ROADMAP.md).
Set `AH_PIXEL_PORT` to run the server on another port.

## Licence

[MIT](LICENSE) © 2026 HsiaoJ0629. Third-party notices: [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
