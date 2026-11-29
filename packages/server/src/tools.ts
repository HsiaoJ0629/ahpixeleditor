import { readFile, writeFile } from 'node:fs/promises';
import { ANCHORS, deserializeSprite, getCel, pixelArtFromImage, spriteFromPixelArt, isDrawCmd, resizeCmd, serializeSprite, toAseprite, type Cmd, type Entry } from '@ahpixeleditor/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { basename, extname } from 'node:path';
import { addApp } from './app.js';
import { readImage } from './image.js';
import { addPrompts, PROMPT_TIP } from './prompts.js';
import { clampScale, encodePng, encodeSheetPng } from './png.js';
import { BusyError, type Session } from './session.js';

const int = z.number().int();
const coord = int.min(-4096).max(4096);
const index = int.min(0).max(255);
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'colour must be #rrggbb');
const target = {
  layer: z.string().optional().describe('Layer id or name; default: current layer'),
  frame: int.min(0).optional().describe('0-based frame; default: current frame'),
};

// get_pixels alphabet: '.' = 0, then 1-9, a-z, A-Z = indices 1..61.
const ALPHABET = '.123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';

type Text = { content: { type: 'text'; text: string }[] };
const text = (t: string): Text => ({ content: [{ type: 'text', text: t }] });

const changedPixels = (e: Entry) =>
  e.undo.reduce((n, u) => n + (u.kind === 'pixels' ? u.changes.length : 0), 0);

export function createMcpServer(session: Session, editorDir?: string): McpServer {
  const server = new McpServer({ name: 'ahpixeleditor', version: '0.3.0' });

  const resolveTarget = (layer?: string, frame?: number) => {
    const l = layer === undefined ? session.currentLayer() : session.findLayer(layer);
    const f = frame ?? session.currentFrame();
    if (f >= session.sprite.frames.length) throw new Error(`frame must be 0..${session.sprite.frames.length - 1}`);
    return { layerId: l.id, frame: f };
  };

  /** Waits for the user's lock, then runs the commands as one AI transaction. */
  const change = async (label: string, build: () => Cmd[], after?: (e: Entry) => void) => {
    try {
      await session.waitForLock();
    } catch (e) {
      if (e instanceof BusyError) return { ...text('busy'), isError: true };
      throw e;
    }
    const sel = session.selection, cmds = build();
    if (sel && cmds.some((c) => c.type === 'setPalette' || c.type === 'setPaletteColor' || c.type === 'resizeCanvas' || c.type === 'removeLayer')) {
      return { ...text('the user has selected an area, so palette changes, canvas resizes and layer deletes (which change the whole sprite) are not allowed'), isError: true };
    }
    // The user's selection limits every AI drawing command; pixels outside it are skipped.
    const entry = session.apply(label, 'ai', cmds.map((c) => (sel && isDrawCmd(c) ? { ...c, clip: sel } : c)));
    after?.(entry);
    const where = sel ? `, limited to the user's selection ${sel.x},${sel.y} ${sel.w}x${sel.h}` : '';
    return text(`ok: ${label} (${changedPixels(entry)} pixels changed${where})`);
  };

  server.registerTool('create_sprite', {
    description: 'Create a new sprite, replacing the current one and clearing history (cannot be undone). Palette index 0 is always transparent.',
    inputSchema: { width: int.min(1).max(256), height: int.min(1).max(256), palette: z.array(hex).min(1).max(256).optional() },
  }, async ({ width, height, palette }) => {
    try { await session.waitForLock(); } catch { return { ...text('busy'), isError: true }; }
    session.createSprite(width, height, palette);
    return text(`ok: created ${width}x${height} sprite with ${session.sprite.palette.colors.length} colours`);
  });

  server.registerTool('get_sprite_info', {
    description: 'Size, palette, layers, frames, current layer/frame, history length, and the user selection (if set, AI drawing only changes pixels inside it).',
  }, async () => {
    const s = session.sprite;
    return text(JSON.stringify({
      width: s.width, height: s.height, palette: s.palette.colors, layers: s.layers, frames: s.frames,
      currentLayer: session.currentLayer().id, currentFrame: session.currentFrame(),
      historyLength: session.history.entries().length, selection: session.selection,
    }));
  });

  server.registerTool('set_palette', {
    description: 'Replace the whole palette (1..256 #rrggbb colours). Pixels using a removed index become transparent.',
    inputSchema: { colors: z.array(hex).min(1).max(256) },
  }, ({ colors }) => change(`palette ${colors.length} colours`, () => [{ type: 'setPalette', colors }]));

  server.registerTool('set_palette_color', {
    description: 'Change one palette slot; every pixel using it recolours.',
    inputSchema: { index, color: hex },
  }, ({ index, color }) => change(`palette #${index} = ${color.toLowerCase()}`, () => [{ type: 'setPaletteColor', index, color }]));

  server.registerTool('draw_pixel_map', {
    description: 'Main drawing tool. rows is a text grid placed with its top-left at (x, y); legend maps each char to a palette index. "." and space skip (to erase, map a char to 0).',
    inputSchema: {
      x: coord, y: coord,
      rows: z.array(z.string()).min(1).refine((r) => r.every((row) => row.length === r[0].length), 'all rows must be the same length'),
      legend: z.record(z.string().length(1).refine((k) => k !== '.' && k !== ' ', 'legend keys cannot be "." or space'), index),
      ...target,
    },
  }, ({ x, y, rows, legend, layer, frame }) =>
    change(`pixel map ${x},${y} ${rows[0].length}x${rows.length}`, () => [{ type: 'pixelMap', ...resolveTarget(layer, frame), x, y, rows, legend }]));

  server.registerTool('draw_pixels', {
    description: 'Set individual pixels.',
    inputSchema: { points: z.array(z.object({ x: coord, y: coord, index })).min(1), ...target },
  }, ({ points, layer, frame }) =>
    change(`pixels x${points.length}`, () => [{ type: 'setPixels', ...resolveTarget(layer, frame), points }]));

  server.registerTool('line', {
    description: 'Draw a 1-px line, both ends included.',
    inputSchema: { x1: coord, y1: coord, x2: coord, y2: coord, index, ...target },
  }, ({ x1, y1, x2, y2, index, layer, frame }) =>
    change(`line ${x1},${y1} -> ${x2},${y2} #${index}`, () => [{ type: 'line', ...resolveTarget(layer, frame), from: { x: x1, y: y1 }, to: { x: x2, y: y2 }, index }]));

  server.registerTool('rect', {
    description: 'Draw a rectangle outline, or a filled rectangle with filled: true.',
    inputSchema: { x: coord, y: coord, w: int.min(1), h: int.min(1), index, filled: z.boolean().optional(), ...target },
  }, ({ x, y, w, h, index, filled = false, layer, frame }) =>
    change(`rect ${x},${y} ${w}x${h} #${index}${filled ? ' filled' : ''}`, () => [{ type: 'rect', ...resolveTarget(layer, frame), x, y, w, h, index, filled }]));

  server.registerTool('fill', {
    description: 'Flood fill (4-connected) on the target layer only.',
    inputSchema: { x: coord, y: coord, index, ...target },
  }, ({ x, y, index, layer, frame }) =>
    change(`fill ${x},${y} #${index}`, () => [{ type: 'fill', ...resolveTarget(layer, frame), x, y, index }]));

  server.registerTool('resize_canvas', {
    description: 'Change the canvas size (1..256 each side) on every layer and frame, keeping the art at the anchor (default center). Growing adds transparent space; shrinking crops. Undoable.',
    inputSchema: { width: int.min(1).max(256), height: int.min(1).max(256), anchor: z.enum(ANCHORS as [string, ...string[]]).optional() },
  }, ({ width, height, anchor = 'center' }) =>
    change(`resize canvas ${width}x${height} (${anchor})`, () => [resizeCmd(session.sprite, width, height, anchor as (typeof ANCHORS)[number])]));

  server.registerTool('add_layer', {
    description: 'Add a layer on top and make it the current layer.',
    inputSchema: { name: z.string().min(1) },
  }, ({ name }) => {
    let id = '';
    return change(`add layer ${name}`, () => [{ type: 'addLayer', id: (id = session.newLayerId()), name }], () => session.selectLayer(id));
  });

  server.registerTool('delete_layer', {
    description: 'Delete a layer (by id or name) with all its pixels on every frame. Undoable. The only layer and locked layers cannot be deleted.',
    inputSchema: { layer: z.string() },
  }, ({ layer }) => {
    const l = session.findLayer(layer);
    return change(`delete layer ${l.name}`, () => [{ type: 'removeLayer', layerId: l.id }]);
  });

  server.registerTool('rename_layer', {
    description: 'Rename a layer (by id or name). Undoable.',
    inputSchema: { layer: z.string(), name: z.string().min(1).max(200) },
  }, ({ layer, name }) => {
    const l = session.findLayer(layer);
    return change(`rename layer ${l.name} to ${name}`, () => [{ type: 'setLayerProps', layerId: l.id, name }]);
  });

  server.registerTool('select_layer', {
    description: 'Make a layer current (by id, or by name: topmost match).',
    inputSchema: { layer: z.string() },
  }, async ({ layer }) => {
    const l = session.selectLayer(layer);
    return text(`ok: current layer ${l.id} (${l.name})`);
  });

  server.registerTool('add_frame', {
    description: 'Append a frame (empty, or copy: true copies the last frame) and make it current.',
    inputSchema: { duration: int.min(1).max(65535).optional(), copy: z.boolean().optional() },
  }, ({ duration = 100, copy = false }) =>
    change(`add frame${copy ? ' (copy)' : ''}`, () => [{ type: 'addFrame', duration, copy }],
      () => session.selectFrame(session.sprite.frames.length - 1)));

  server.registerTool('set_frame_duration', {
    description: 'Set how long a frame shows during playback, in ms (1..65535).',
    inputSchema: { index: int.min(0), duration: int.min(1).max(65535) },
  }, ({ index, duration }) =>
    change(`frame ${index} duration ${duration} ms`, () => [{ type: 'setFrameDuration', frame: index, duration }]));

  server.registerTool('select_frame', {
    description: 'Make a frame current (0-based).',
    inputSchema: { index: int.min(0) },
  }, async ({ index }) => {
    session.selectFrame(index);
    return text(`ok: current frame ${index}`);
  });

  server.registerTool('get_pixels', {
    description: 'Read a cel as a text grid. "." = transparent (0); legend maps each other char to its palette index.',
    inputSchema: target,
  }, async ({ layer, frame }) => {
    const t = resolveTarget(layer, frame);
    const { pixels, width, height } = getCel(session.sprite, t.layerId, t.frame).image;
    const used = new Set<number>();
    const rows: string[] = [];
    for (let y = 0; y < height; y++) {
      let row = '';
      for (let x = 0; x < width; x++) {
        const v = pixels[y * width + x];
        // shortcut: one char per index caps this at 61, upgrade to two-char cells if large palettes get common
        if (v >= ALPHABET.length) throw new Error(`pixel uses index ${v}; get_pixels supports indices up to ${ALPHABET.length - 1}`);
        if (v) used.add(v);
        row += ALPHABET[v];
      }
      rows.push(row);
    }
    const legend = Object.fromEntries([...used].sort((a, b) => a - b).map((i) => [ALPHABET[i], i]));
    return text(JSON.stringify({ layer: t.layerId, frame: t.frame, rows, legend }));
  });

  server.registerTool('render_preview', {
    description: 'PNG of the current frame (all visible layers), scaled up (default 8, capped so each side <= 1024 px).',
    inputSchema: { scale: int.min(1).optional() },
  }, async ({ scale = 8 }) => {
    const s = clampScale(session.sprite, scale);
    const png = encodePng(session.sprite, session.currentFrame(), s);
    return { content: [{ type: 'image', data: png.toString('base64'), mimeType: 'image/png' }] };
  });

  server.registerTool('undo', {
    description: 'Undo the newest history step, whoever made it (AI or user).',
  }, async () => {
    try { await session.waitForLock(); } catch { return { ...text('busy'), isError: true }; }
    const e = session.undo();
    return text(e ? `ok: undid "${e.tx.label}"` : 'nothing to undo');
  });

  server.registerTool('export_png', {
    description: 'Write the current frame as a PNG file (path must end in .png; an existing file is overwritten).',
    inputSchema: { path: z.string().regex(/\.png$/i, 'path must end in .png'), scale: int.min(1).optional() },
  }, async ({ path, scale = 1 }) => {
    const s = clampScale(session.sprite, scale);
    await writeFile(path, encodePng(session.sprite, session.currentFrame(), s));
    return text(`ok: wrote ${path} at scale ${s}`);
  });

  server.registerTool('export_sprite_sheet', {
    description: 'Write every frame side by side (left to right, frame 0 first) as one PNG file. Scale default 1, capped so each side <= 8192 px.',
    inputSchema: { path: z.string().regex(/\.png$/i, 'path must end in .png'), scale: int.min(1).optional() },
  }, async ({ path, scale = 1 }) => {
    const s = session.sprite;
    const sc = clampScale({ width: s.width * s.frames.length, height: s.height }, scale, 8192);
    await writeFile(path, encodeSheetPng(s, sc));
    return text(`ok: wrote ${s.frames.length} frames to ${path} at scale ${sc}`);
  });

  server.registerTool('export_aseprite', {
    description: 'Write the whole sprite (layers, frames, durations, palette) as an .aseprite file (path must end in .aseprite or .ase; an existing file is overwritten). Layers keep their visible/locked flags; no tags or slices.',
    inputSchema: { path: z.string().regex(/\.(aseprite|ase)$/i, 'path must end in .aseprite or .ase') },
  }, async ({ path }) => {
    const bytes = toAseprite(session.sprite);
    await writeFile(path, bytes);
    return text(`ok: wrote ${bytes.length} bytes to ${path}`);
  });

  server.registerTool('import_pixel_art', {
    description: 'Recreate a pixel-art image (an upscaled PNG or JPEG, e.g. a sprite or an AI-made pixel-art picture) as a new sprite: finds the pixel grid, takes one colour per art pixel, makes a plain light background transparent and builds a palette. Replaces the sprite and clears history, like create_sprite (cannot be undone). The size comes from the image (at most 256x256). If no pixel grid is found (the image was resized smoothly, or is not pixel art), it is scaled to fit 256 px and the result is approximate. Check the result with render_preview; for a closer result or a particular style, follow the pixel_art_from_image prompt.',
    inputSchema: {
      path: z.string().describe('a .png or .jpg file'),
      maxColors: int.min(2).max(247).optional().describe('palette colours before small accents get their own (default 40)'),
      removeBackground: z.boolean().optional().describe('clear a plain light background around the art (default true)'),
      pixelSize: z.number().min(1).max(256).optional().describe('image pixels per art pixel, if detection gets it wrong'),
      name: z.string().min(1).max(200).optional().describe('layer name (default: the file name)'),
    },
  }, async ({ path, maxColors, removeBackground, pixelSize, name }) => {
    // The tip is for the user (a slash command) and for Claude (the same steps, done by hand).
    const tip = ` ${PROMPT_TIP} Claude can also follow that prompt's steps directly: recreate the image with create_sprite, add_layer and draw_pixel_map.`;
    let art: ReturnType<typeof pixelArtFromImage>;
    try {
      art = pixelArtFromImage(await readImage(path), { maxColors, removeBackground, pixelSize }); // before the lock: a bad file changes nothing
    } catch (e) {
      return { ...text(`import failed: ${e instanceof Error ? e.message : String(e)}.${tip}`), isError: true };
    }
    const sprite = spriteFromPixelArt(art, name ?? (basename(path, extname(path)) || 'image'));
    try { await session.waitForLock(); } catch { return { ...text('busy'), isError: true }; }
    session.replace(sprite);
    const how = art.how === 'set' ? ' (scale as given)' : art.how !== 'fitted' ? ''
      : art.fittedBecause === 'too big' ? ' (the art at its own grid is bigger than 256 px, so it was scaled to fit; the result is approximate)'
      : ' (no pixel grid found, so scaled to fit 256 px; the result is approximate)';
    return text(`ok: grid ${art.grid.size} px per art pixel${how} -> ${art.width}x${art.height} sprite with ${art.colors.length} colours (plus transparent)${art.how === 'fitted' ? '.' + tip : ''}`);
  });

  const jsonPath = z.string().regex(/\.json$/i, 'path must end in .json');

  server.registerTool('save', {
    description: 'Save the whole document (palette, layers, frames, pixels; not the undo history) to a .json file. An existing file is overwritten.',
    inputSchema: { path: jsonPath },
  }, async ({ path }) => {
    // Never overwrite a .json that is not ours (package.json, tsconfig.json, ...).
    const old = await readFile(path, 'utf8').catch(() => null);
    if (old !== null && !/^\s*\{\s*"format"\s*:\s*"ahpixeleditor"/.test(old)) {
      return { ...text(`${path} exists and is not an ahpixeleditor save file; pick another path`), isError: true };
    }
    await writeFile(path, serializeSprite(session.sprite));
    return text(`ok: saved to ${path}`);
  });

  server.registerTool('load', {
    description: 'Open a .json file written by save. Replaces the current sprite and clears history and the user selection (cannot be undone).',
    inputSchema: { path: jsonPath },
  }, async ({ path }) => {
    const sprite = deserializeSprite(await readFile(path, 'utf8')); // checked before waiting, so a bad file changes nothing
    try { await session.waitForLock(); } catch { return { ...text('busy'), isError: true }; }
    session.replace(sprite);
    const s = session.sprite;
    return text(`ok: loaded ${path} (${s.width}x${s.height}, ${s.layers.length} layers, ${s.frames.length} frames)`);
  });

  addPrompts(server);

  // MCP App tools exist only for clients that declare MCP Apps support (decision 16).
  if (editorDir) {
    const enableApp = addApp(server, session, editorDir);
    server.server.oninitialized = () => {
      if (server.server.getClientCapabilities()?.extensions?.['io.modelcontextprotocol/ui']) enableApp();
    };
  }

  return server;
}
