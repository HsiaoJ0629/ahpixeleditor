import { readFile, writeFile } from 'node:fs/promises';
import { deserializeSprite, getCel, isDrawCmd, serializeSprite, type Cmd, type Entry } from '@ahpixeleditor/core';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { clampScale, encodePng } from './png.js';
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

export function createMcpServer(session: Session): McpServer {
  const server = new McpServer({ name: 'ahpixeleditor', version: '0.2.0' });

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
    if (sel && cmds.some((c) => c.type === 'setPalette' || c.type === 'setPaletteColor')) {
      return { ...text('the user has selected an area, so palette changes (which recolour the whole sprite) are not allowed'), isError: true };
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

  server.registerTool('add_layer', {
    description: 'Add a layer on top and make it the current layer.',
    inputSchema: { name: z.string().min(1) },
  }, ({ name }) => {
    let id = '';
    return change(`add layer ${name}`, () => [{ type: 'addLayer', id: (id = session.newLayerId()), name }], () => session.selectLayer(id));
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
    inputSchema: { duration: int.min(1).optional(), copy: z.boolean().optional() },
  }, ({ duration = 100, copy = false }) =>
    change(`add frame${copy ? ' (copy)' : ''}`, () => [{ type: 'addFrame', duration, copy }],
      () => session.selectFrame(session.sprite.frames.length - 1)));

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

  return server;
}
