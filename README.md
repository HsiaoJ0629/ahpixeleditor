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
- Rename (double-click the name, or the pencil button) and delete (trash button) layers, both undoable; or `rename_layer` / `delete_layer`.
- **Import pixel art…** recreates a pixel-art image (PNG, JPG, or anything your browser opens) as a new
  sprite, with a preview: it finds the pixel grid (fractional scales such as 5.12× too, and the uneven
  grids of image-model pictures from Gemini or ChatGPT), takes one colour per art pixel, clears a plain background and builds the palette. When the grid is found the
  result is exact; for smoothly resized images, photos or art bigger than 256 px it scales to fit and
  says the result is approximate. Claude has the same as `import_pixel_art` (PNG or JPEG).
- When the import is not good enough, the `pixel_art_from_image` prompt has Claude recreate the image
  by hand in a style you describe (see [Recreate an image in your own style](#recreate-an-image-in-your-own-style)).
- Drawing tools with shortcuts: pencil `B`, eraser `E`, fill `G`, picker `I`, line `L`, rectangle `R`, ellipse `O`, select `M`,
  zoom `Z` and pan (hold `Space`); press `?` for the list.
- A light and a dark theme (the system setting by default; the header button switches and remembers it), pixel-art icons,
  and thumbnails of every layer and frame (a timeline strip under the canvas).
- Small screens: under about 900 px the side panel becomes a drawer, under about 600 px the tool bar moves to the bottom;
  on touch, two fingers pan and pinch zooms. The editor inside Claude (MCP App) uses the same layout.
- Select an area (`M`) to limit the AI to it: its drawing only changes pixels inside the selection,
  and palette changes are refused until you clear it (`Esc`).
- Character kits: chibi and normal base bodies plus hair, ears, horns, wings, hats and held items that
  Claude (or you, from the Library tab) pastes together (see [Character kits](#character-kits)).
- A Library tab to manage the keyword library: browse, preview, add, rename, disable, delete and paste.
- Drawing tools: pencil, eraser, line (`L`), rectangle (`R`), ellipse (`O`) with an outline or filled (`F`), fill, a
  picker that takes the colour you see (any tool: Alt+click), brush size 1 to 8 (`[` `]`); hold Shift to snap a line
  or make a square or circle. One drag is one undo step. Press `?` for the shortcut list.
- Honest limits: see [What to expect](#what-to-expect) for what hand-drawn pixels suit and when to use an image model.

## What to expect

Claude draws by hand with pixel tools, so its sprites look simpler than pictures from Gemini, OpenAI or other
image models.

- Hand-drawn suits icons, items, tiles and simple sprites up to about 40 px. Bigger sprites are built from
  shaded shapes (`draw_regions`), and look plainer than generated art.
- For illustration quality (a detailed character or scene), generate the picture with an image model, then
  bring it in with **Import pixel art…** or `import_pixel_art`. Claude can write the prompt for you with the
  `pixel_art_from_idea` prompt.
- Library links and character kits are optional references: Claude uses them when your request fits one, or
  when you ask, and otherwise draws freely.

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

Editor shortcuts (`?` lists them all): `B` pencil, `E` eraser, `L` line, `R` rectangle, `O` ellipse, `F` filled, `[` `]` brush size, `G` fill, `I` picker, `M` select AI area, `Esc` cancel a shape drag or clear the AI area,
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

To do the same with your own image, give Claude this prompt (replace the path):

```text
Recreate this pixel-art image in ahpixeleditor as closely as possible: C:/path/to/reference.png

1. Write a small throwaway script outside this project (Python with Pillow is fine) that:
   - finds the image's pixel grid: how many image pixels make one art pixel;
   - takes one colour per grid cell (the most common colour in the cell, not the average);
   - makes the plain background transparent;
   - reduces the colours to a palette of at most 16 colours (more only if the art needs it);
   - prints the sprite size, the palette as #rrggbb, and the rows as a text grid with one
     character per palette index ("." for transparent).
2. Draw it with the ahpixeleditor tools: create_sprite(width, height, palette), add_layer with a
   name, then draw_pixel_map in bands of about 12 rows, top to bottom.
3. Check render_preview against the reference and fix any pixels that differ.
```

Since 0.3.0 the editor's **Import pixel art…** and the `import_pixel_art` tool do steps 1 and 2 for you.

### Recreate an image in your own style

The server also ships a prompt, `pixel_art_from_image`, for when the import is not what you want: a
photo, a drawing, or pixel art in a different style. In Claude Code type
`/mcp__ahpixeleditor__pixel_art_from_image`; in Claude Desktop pick it from the server's prompts. Give it
the image path and, optionally, a style such as "16-bit RPG sprite, 32x32, 16 colours, dark outline,
no dithering". Claude tries the import first, and otherwise designs the sprite itself and draws it with
the tools, then checks it with `render_preview`.

### Draw from a short idea

The `pixel_art_from_idea` prompt turns a few words into a finished piece. Type
`/mcp__ahpixeleditor__pixel_art_from_idea` and give it an idea such as "farm with tiny house", plus
optional wishes ("night", "32x32 icon", "16 colours") and an optional `reference`: an image whose style to match, or keywords linked to images
(`bali outfit: C:/ref/bali.png; hair: C:/ref/hair.png`). When a word in the idea could mean more than one
thing, Claude asks you which, or for a reference, before drawing. Claude first expands the idea into a brief using
what is popular in pixel art for that subject (view, size, palette ramps, mood, the small details that
make it read), shows you the brief, then draws it layer by layer and cleans it up with `render_preview`.

### Keyword library

Claude can remember what your words mean. When you answer a question ("Bali outfit: resort wear") or
give a reference image, it offers to save the pair with `link_keyword`; next time it looks the word up
with `list_keywords` and does not ask again. A phrase in your request still wins ("bali outfit,
traditional this time"), and "forget bali outfit" removes it (`unlink_keyword`).

The library is `~/.ahpixeleditor/keywords/`: a `keywords.json` file plus copies of your reference
images. It stays on your computer and is never uploaded. The images may be copyrighted, so do not share
or publish that folder.

A link can also hold a sprite: a `.json` file written by `save`. It is exact pixel data, so Claude can
`load` it, read it with `get_pixels` and copy, measure or recolour it, which works far better than
looking at a picture. Pass its absolute path as `sprite` to `link_keyword`; a link may have an image, a
sprite, both or neither. `load` replaces the open sprite, so Claude saves your work first.

The package also ships a built-in, read-only library of sprite references (`packages/server/library/`):
two character kits (below), chibi and humanoid turnarounds, a few monsters, and 22 chibi hairstyle references
(`list_keywords("hairstyle")` lists them).
`list_keywords` searches it together with yours; if you link the same keyword yourself, your link wins,
and unlinking yours brings the built-in one back. Built-in links cannot be removed.

**Library tab.** Manage the library yourself in the editor's **Library** tab: browse your links and the
built-in ones, preview their sprites and images, add a link with the current sprite, a `.json` file or text
only, edit a description, rename, give a link a new sprite, delete it, open a sprite in the editor, or
**paste** it into the open sprite as new layers (one undo step; a kit part such as `chibi long (hair)` lands on
the head of a chibi base, and its back layer goes under the `body` layer). Reorder layers with ▲/▼ in the
layer list.
Built-in links are read-only there. Untick a link (yours or built-in) to disable it: it stays in the
library, but Claude and keyword search skip it until you tick it again. Library changes are not part of the sprite and have no undo step.

**Your taste.** Your own links are also how Claude learns your style: before drawing it lists them
(`list_keywords` with `mine: true`) and looks at a few of your sprites (size, palette, outline,
proportions), and follows that style unless your request says otherwise. Keep the sprites you like there.

### Character kits

Ask for a character ("a chibi elf girl with long silver hair and round glasses", "a tall elf ranger woman
with a bow") and Claude builds it from parts instead of drawing every pixel: it loads a bald base body,
pastes the parts with `paste_sprite`, draws the outfit on its own layer, and recolours skin and hair.

- **Families.** `chibi` (80x120, about 3 heads tall: girl, boy, muscular, heavy) and `normal` (64x128,
  about 7 heads tall: woman, man, tall, muscular, heavy). Every base of a family has the same head at the
  same pixels and the feet on the same row, so every part fits every base.
- **Parts.** Hairstyles (with a `back` layer that goes under the body), ears, horns, hats, glasses and held
  items in both families; tails, wings, earrings and a bag in chibi only. `list_keywords("chibi")` and `list_keywords("normal")` list a
  family; `chibi (kit)` and `normal (kit)` explain how to put one together.
- **Anchors.** A base's description lists its anchors (`head`, `hand-l`, `hand-r`, `back`, `tail`); a part's
  `Pin: <anchor> X,Y` says which of its pixels goes on that anchor.
- **Ramps.** All kit sprites share one 32-colour palette. `skin (ramps)` and `hair (ramps)` hold named
  4-colour ramps (light to deep skin, green, blue and grey fantasy skins, nine hair colours); one
  `set_palette` recolours the whole character.
- **By hand.** In the Library tab, open a base, then select a part and press **Paste into sprite**: it lands
  on that base's anchor.

## MCP tools

| Tool | What it does |
|------|--------------|
| `create_sprite(width, height, palette?)` | New sprite (replaces the current one, clears history) |
| `get_sprite_info()` | Size, palette, layers, frames, current layer/frame |
| `set_palette(colors)` / `set_palette_color(index, color)` | Change the palette |
| `draw_pixel_map(x, y, rows, legend)` | Draw a text grid; the main drawing tool |
| `draw_regions(regions, light?, outline?, outlineIndex?, mirror?, details?)` | Shaded, outlined shapes (ellipse, rect, polygon, stroke) with a palette ramp each, optional mirror and detail pixels, in one undo step; for sprites of about 40 px and up |
| `draw_pixels(points)`, `line(...)`, `rect(...)`, `fill(x, y, index)` | Basic drawing |
| `add_layer(name)`, `select_layer(layer)`, `rename_layer(layer, name)`, `move_layer(layer, index)`, `delete_layer(layer)` | Layers (index 0 is the bottom) |
| `add_frame(duration?, copy?)`, `select_frame(index)`, `set_frame_duration(index, duration)` | Frames |
| `export_sprite_sheet(path, scale?)` | Save all frames side by side as one PNG |
| `get_pixels(layer?, frame?)` | Read a layer back as a text grid |
| `check_sprite(layer?, frame?, mirror?)` | Read-only self-check: lone and floating pixels, flat areas, touching colours that read as one, silhouette asymmetry (with `mirror`); worst first, with coordinates |
| `render_preview(scale?)` | PNG preview of the current frame |
| `undo()` | Undo the newest step |
| `export_png(path, scale?)` | Save the current frame as a PNG |
| `resize_canvas(width, height, anchor?)` | Crop or extend the canvas; the art stays at the anchor (default `center`) |
| `export_aseprite(path)` | Save layers, frames and palette as an `.aseprite` file (uncompressed; no tags or slices) |
| `open_editor()` | Show the editor inside the conversation (Claude Desktop and other MCP Apps clients only) |
| `import_pixel_art(path, maxColors?, removeBackground?, pixelSize?, cleanup?, name?)` | Recreate a pixel-art PNG or JPEG as a new sprite (replaces the sprite, clears history); approximate when no grid is found |
| `save(path)` / `load(path)` | Save the document to a `.json` file / open one (load replaces the sprite and clears history) |
| `paste_sprite(path, x?, y?, layer?, below?, frame?)` | Paste a saved sprite (e.g. a hair or glasses part) into new layers, one undo step; colour indexes are kept, so both need the same palette |
| `link_keyword(keyword, description, image?, sprite?)` / `unlink_keyword(keyword)` / `list_keywords(query?, mine?)` | Your local keyword library (not the sprite; no undo step) |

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
Set `AHPIXELEDITOR_KEYWORDS_DIR` to keep the keyword library somewhere else.

## Licence

[MIT](https://github.com/HsiaoJ0629/ahpixeleditor/blob/main/LICENSE) © 2026 HsiaoJ0629. Third-party notices: [THIRD_PARTY_NOTICES.md](https://github.com/HsiaoJ0629/ahpixeleditor/blob/main/THIRD_PARTY_NOTICES.md).
