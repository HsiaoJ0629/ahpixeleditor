import { createSprite, executeCmd, getCel, type PixelPoint } from '@ahpixeleditor/core';
import { describe, expect, test } from 'vitest';
import { addColorCmd, clampBrush, parseHex, ellipsePoints, linePoints, pickVisible, rectPoints, ShapeDrag, SHORTCUTS, stamp, frameAt, libPasteCmds, parseAnchors, onionFrames, maxZoom, revealUpTo, segment, stepZoom, strokeCmd, TX_CAP_MS, zoomFor, pinchStep, readChoice, nextChoice, resolveTheme, storeChoice, thumbDelay, readTheme, redrawDelay, storeTheme, THEME_KEY, thumbSize } from './logic';
import { iconPaths, ICONS } from './icon-data';

describe('libPasteCmds (Library tab paste)', () => {
  /** A 2x2 part: layers named as given, each with one pixel of colour 2 at (0,0) unless empty. */
  const part = (names: string[], empty: string[] = []) => {
    const s = createSprite(2, 2);
    names.forEach((name, i) => {
      if (i === 0) s.layers[0].name = name; else executeCmd(s, { type: 'addLayer', id: `S${i}`, name });
      if (!empty.includes(name)) getCel(s, s.layers[i].id, 0).image.pixels[0] = 2;
    });
    return s;
  };
  const target = () => { const t = createSprite(80, 120); t.layers[0].name = 'body'; executeCmd(t, { type: 'addLayer', id: 'L2', name: 'top' }); return t; };
  const run = (t: ReturnType<typeof target>, cmds: ReturnType<typeof libPasteCmds>['cmds']) => { cmds.forEach((c) => executeCmd(t, c)); return t.layers.map((l) => l.name); };

  test('a pinned part lands on the kit head anchor; no pin is centred', () => {
    expect(libPasteCmds(target(), part(['front']), 'Chibi kit part. Pin: head 30,-14.', 0)).toMatchObject({ x: 9, y: 26 });
    expect(libPasteCmds(target(), part(['front']), 'a slime', 0)).toMatchObject({ x: 39, y: 59 });
  });

  test('other anchors: the opened base\'s, else the kit defaults', () => {
    const anchors = parseAnchors('Bald base. Anchors: head 39,12; hand-l 56,83; hand-r 23,83; back 39,60; tail 39,86.')!;
    expect(anchors['hand-r']).toEqual([23, 83]);
    expect(libPasteCmds(target(), part(['front']), 'Sword. Pin: hand-r 5,33.', 0, anchors)).toMatchObject({ x: 18, y: 50 });
    expect(libPasteCmds(target(), part(['front']), 'Sword. Pin: hand-r 5,33.', 0)).toMatchObject({ x: 17, y: 50 });
    expect(parseAnchors('no anchors here')).toBeNull();
    expect(libPasteCmds(target(), part(['front']), 'Thing. Pin: knee 1,1.', 0)).toMatchObject({ x: 39, y: 59 }); // unknown anchor: centred
    // no base opened: the normal family's 64x128 canvas uses the normal defaults
    const normal = createSprite(64, 128);
    expect(libPasteCmds(normal, part(['front']), 'Elf ears. Pin: head 17,-3.', 0)).toMatchObject({ x: 14, y: 15 });
  });

  test('back goes just under body, the rest on top; a back-only part still goes under; an empty front is skipped', () => {
    let t = target();
    expect(run(t, libPasteCmds(t, part(['back', 'front']), 'Pin: head 0,0.', 0).cmds)).toEqual(['back', 'body', 'top', 'front']);
    t = target();
    expect(run(t, libPasteCmds(t, part(['back']), 'Pin: head 0,0.', 0).cmds)).toEqual(['back', 'body', 'top']);
    t = target();
    expect(run(t, libPasteCmds(t, part(['back', 'front'], ['front']), 'Pin: head 0,0.', 0).cmds)).toEqual(['back', 'body', 'top']);
  });
});

describe('tool -> command mapping', () => {
  test('a pencil stroke gives one setPixels with gap-free, unique points', () => {
    const s = createSprite(8, 8);
    // Fast mouse: samples at (0,0), (4,0), back to (2,0).
    const pts: PixelPoint[] = [
      ...segment(s, 'L1', 0, { x: 0, y: 0 }, { x: 0, y: 0 }, 3),
      ...segment(s, 'L1', 0, { x: 0, y: 0 }, { x: 4, y: 0 }, 3),
      ...segment(s, 'L1', 0, { x: 4, y: 0 }, { x: 2, y: 0 }, 3),
    ];
    const cmd = strokeCmd(pts, 'L1', 0);
    expect(cmd).toEqual({ type: 'setPixels', layerId: 'L1', frame: 0, points: [0, 1, 2, 3, 4].map((x) => ({ x, y: 0, index: 3 })) });
    executeCmd(s, cmd);
    expect(Array.from(getCel(s, 'L1', 0).image.pixels.subarray(0, 8))).toEqual([3, 3, 3, 3, 3, 0, 0, 0]);
  });

  test('eraser stroke writes index 0; strokes off the canvas are clipped', () => {
    const s = createSprite(4, 4);
    const cmd = strokeCmd(segment(s, 'L1', 0, { x: -2, y: 1 }, { x: 5, y: 1 }, 0), 'L1', 0);
    expect(cmd.type === 'setPixels' && cmd.points.map((p) => [p.x, p.index])).toEqual([[0, 0], [1, 0], [2, 0], [3, 0]]);
  });
});

describe('playback timing', () => {
  test('about one pixel per 10 ms, at least one per frame', () => {
    expect(revealUpTo(100, 0, 16, 16)).toBe(1);
    expect(revealUpTo(100, 10, 35, 200)).toBe(13);
    expect(revealUpTo(100, 99, 50, 300)).toBe(100);
  });
  test('everything is shown once the transaction cap is reached', () => {
    expect(revealUpTo(5000, 20, 16, TX_CAP_MS)).toBe(5000);
  });
  test('zoom x16, smaller for big sprites', () => {
    expect(zoomFor({ width: 32, height: 32 })).toBe(16);
    expect(zoomFor({ width: 256, height: 100 })).toBe(4);
  });
});

describe('animation', () => {
  test('frameAt follows durations and wraps around', () => {
    const d = [100, 50, 200];
    expect([0, 99, 100, 149, 150, 349, 350, 450].map((t) => frameAt(d, t))).toEqual([0, 0, 1, 1, 2, 2, 0, 1]);
    expect(frameAt([100], 12345)).toBe(0);
  });
  test('onion skin neighbours', () => {
    expect(onionFrames(4, 0)).toEqual([1]);
    expect(onionFrames(4, 2)).toEqual([1, 3]);
    expect(onionFrames(4, 3)).toEqual([2]);
    expect(onionFrames(1, 0)).toEqual([]);
  });
});

test('stepZoom walks the levels and respects the 4096 px cap', () => {
  const s = { width: 32, height: 32 };
  expect(stepZoom(16, 1, s)).toBe(24);
  expect(stepZoom(16, -1, s)).toBe(12);
  expect(stepZoom(5, 1, s)).toBe(6);   // fit zoom between levels
  expect(stepZoom(1, -1, s)).toBe(1);
  expect(stepZoom(64, 1, { width: 256, height: 256 })).toBe(16); // clamped: 256 x 16 = 4096, never "in" to a smaller zoom
  expect(stepZoom(64, -1, { width: 256, height: 256 })).toBe(12);
  expect(maxZoom({ width: 256, height: 100 })).toBe(16);
});

// ---- drawing tools
const key = (ps: { x: number; y: number }[]) => ps.map((p) => `${p.x},${p.y}`).sort();
const connected8 = (ps: { x: number; y: number }[]) => {
  const left = new Set(key(ps)), todo = [ps[0]];
  left.delete(`${ps[0].x},${ps[0].y}`);
  while (todo.length) {
    const c = todo.pop()!;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const k = `${c.x + dx},${c.y + dy}`;
      if (left.delete(k)) todo.push({ x: c.x + dx, y: c.y + dy });
    }
  }
  return left.size === 0;
};

describe('stamp', () => {
  test('size 1 is the point itself; size 3 is a 3x3 square; each pixel once', () => {
    expect(stamp([{ x: 5, y: 5 }], 1)).toEqual([{ x: 5, y: 5 }]);
    const s3 = stamp([{ x: 5, y: 5 }], 3);
    expect(s3).toHaveLength(9);
    expect(key(s3)).toContain('4,4');
    expect(key(s3)).toContain('6,6');
    expect(stamp([{ x: 0, y: 0 }, { x: 1, y: 0 }], 3)).toHaveLength(12); // overlap counted once
    expect(key(stamp([{ x: 5, y: 5 }], 2))).toEqual(['5,5', '5,6', '6,5', '6,6']); // even: the point is the top-left cell
  });
});

describe('linePoints', () => {
  test('ends included, no gaps', () => {
    const l = linePoints({ x: 0, y: 0 }, { x: 5, y: 2 });
    expect(l[0]).toEqual({ x: 0, y: 0 });
    expect(l.at(-1)).toEqual({ x: 5, y: 2 });
    expect(l).toHaveLength(6);
    expect(linePoints({ x: 3, y: 3 }, { x: 3, y: 3 })).toEqual([{ x: 3, y: 3 }]);
  });
  test('snap: 30 degrees comes out at 45, a shallow drag at 0, a steep one at 90', () => {
    expect(linePoints({ x: 0, y: 0 }, { x: 10, y: 6 }, true).at(-1)).toEqual({ x: 10, y: 10 }); // 31 degrees: 45 is nearer than 0
    expect(linePoints({ x: 0, y: 0 }, { x: 10, y: 3 }, true).at(-1)).toEqual({ x: 10, y: 0 }); // 17 degrees
    expect(linePoints({ x: 0, y: 0 }, { x: 2, y: -10 }, true).at(-1)).toEqual({ x: 0, y: -10 });
    expect(linePoints({ x: 0, y: 0 }, { x: -10, y: 6 }, true).at(-1)).toEqual({ x: -10, y: 10 });
  });
});

describe('rectPoints', () => {
  const a = { x: 2, y: 2 }, b = { x: 6, y: 5 };
  test('outline has no inner pixels, filled has all', () => {
    expect(rectPoints(a, b, false)).toHaveLength(14); // 5x4 box: 20 - 2x3 inside
    expect(key(rectPoints(a, b, false))).not.toContain('4,3');
    expect(rectPoints(a, b, true)).toHaveLength(20);
    expect(rectPoints(b, a, true)).toHaveLength(20); // any drag direction
  });
  test('a 1x1 drag is one pixel; Shift gives a square', () => {
    expect(rectPoints(a, a, false)).toEqual([a]);
    expect(rectPoints(a, a, true)).toEqual([a]);
    expect(rectPoints(a, b, true, true)).toHaveLength(25); // 5x5, grows towards b
    expect(key(rectPoints(b, { x: 2, y: 4 }, true, true))).toContain('2,2'); // grows up and left from b
  });
});

describe('ellipsePoints', () => {
  const sizes: [number, number][] = [[7, 7], [10, 4], [3, 12], [9, 2], [16, 16]];
  test.each(sizes)('%i x %i box: symmetric, closed outline, filled covers it', (w, h) => {
    const a = { x: 3, y: 4 }, b = { x: 3 + w - 1, y: 4 + h - 1 };
    const out = ellipsePoints(a, b, false), fill = ellipsePoints(a, b, true);
    const mirror = (ps: { x: number; y: number }[]) => key(ps.map((p) => ({ x: 2 * 3 + w - 1 - p.x, y: p.y })));
    const flip = (ps: { x: number; y: number }[]) => key(ps.map((p) => ({ x: p.x, y: 2 * 4 + h - 1 - p.y })));
    expect(mirror(fill)).toEqual(key(fill));
    expect(flip(fill)).toEqual(key(fill));
    expect(mirror(out)).toEqual(key(out));
    expect(flip(out)).toEqual(key(out));
    expect(connected8(out)).toBe(true);
    const f = new Set(key(fill));
    expect(key(out).every((k) => f.has(k))).toBe(true);
    expect(out.length).toBeLessThanOrEqual(fill.length);
  });
  test('1- and 2-pixel boxes give 1 and 2 pixels; Shift gives a circle', () => {
    const o = { x: 0, y: 0 };
    expect(ellipsePoints(o, o, false)).toHaveLength(1);
    expect(ellipsePoints(o, { x: 1, y: 0 }, true)).toHaveLength(2);
    expect(ellipsePoints(o, { x: 1, y: 0 }, false)).toHaveLength(2);
    const c = ellipsePoints(o, { x: 8, y: 3 }, true, true);
    expect(key(c)).toEqual(key(ellipsePoints(o, { x: 8, y: 8 }, true)));
  });
});

describe('pickVisible', () => {
  const sprite = () => {
    const s = createSprite(4, 4);
    executeCmd(s, { type: 'addLayer', id: 'L2', name: 'top' });
    executeCmd(s, { type: 'setPixels', layerId: 'L1', frame: 0, points: [{ x: 1, y: 1, index: 3 }, { x: 2, y: 2, index: 4 }] });
    executeCmd(s, { type: 'setPixels', layerId: 'L2', frame: 0, points: [{ x: 1, y: 1, index: 5 }] });
    return s;
  };
  test('the top visible layer wins; hidden layers are skipped; nothing gives 0', () => {
    const s = sprite();
    expect(pickVisible(s, 0, 1, 1)).toBe(5);
    expect(pickVisible(s, 0, 2, 2)).toBe(4); // top layer is transparent there
    executeCmd(s, { type: 'setLayerProps', layerId: 'L2', visible: false });
    expect(pickVisible(s, 0, 1, 1)).toBe(3);
    expect(pickVisible(s, 0, 0, 0)).toBe(0);
    expect(pickVisible(s, 0, -1, 0)).toBe(0);
    expect(pickVisible(s, 0, 4, 0)).toBe(0);
  });
});

describe('SHORTCUTS', () => {
  test('no key used twice; every tool has a single-character key', () => {
    const keys = SHORTCUTS.map((s) => s.keys.toLowerCase());
    expect(new Set(keys).size).toBe(keys.length);
    const tools = ['pencil', 'eraser', 'line', 'rect', 'ellipse', 'fill', 'picker', 'select', 'zoom'];
    for (const t of tools) expect(SHORTCUTS.find((s) => s.tool === t)?.keys).toMatch(/^[A-Z]$/);
  });
});

describe('ShapeDrag', () => {
  const run = (tool: 'line' | 'rect' | 'ellipse', end: (d: ShapeDrag) => void) => {
    const sent: { type: string }[] = [];
    const io = { send: (m: { type: string }) => sent.push(m), submit: (_l: string, cmds: { type: string }[]) => cmds.forEach((c) => sent.push(c)) };
    const d = new ShapeDrag(io, { tool, layerId: 'L1', frame: 0, index: 2, brush: 1, filled: false, w: 8, h: 8 }, { x: 1, y: 1 });
    d.move({ x: 5, y: 4 }, false);
    end(d);
    return sent.map((m) => m.type);
  };
  test('a drag sends one command between one lock and one unlock', () => {
    for (const t of ['line', 'rect', 'ellipse'] as const) expect(run(t, (d) => d.finish())).toEqual(['lock', 'setPixels', 'unlock']);
  });
  test('a cancelled drag sends nothing but the unlock', () => {
    expect(run('rect', (d) => d.cancel())).toEqual(['lock', 'unlock']);
  });
  test('points off the canvas are dropped, each pixel once', () => {
    const d = new ShapeDrag({ send() {}, submit() {} }, { tool: 'rect', layerId: 'L1', frame: 0, index: 2, brush: 3, filled: false, w: 4, h: 4 }, { x: 0, y: 0 });
    d.move({ x: 9, y: 9 }, false);
    const pts = d.points();
    expect(pts.every((p) => p.x >= 0 && p.y >= 0 && p.x < 4 && p.y < 4)).toBe(true);
    expect(new Set(pts.map((p) => `${p.x},${p.y}`)).size).toBe(pts.length);
  });
});

describe('colour and brush input', () => {
  test('parseHex accepts 6 digits with or without #, lower-cases, refuses the rest', () => {
    expect(parseHex(' #A1b2C3 ')).toBe('#a1b2c3');
    expect(parseHex('a1b2c3')).toBe('#a1b2c3');
    for (const bad of ['', '#fff', 'gggggg', '#a1b2c3d']) expect(parseHex(bad)).toBeNull();
  });
  test('clampBrush', () => {
    expect(clampBrush('3.4')).toBe(3);
    for (const bad of ['', '0', '9', 'x']) expect(clampBrush(bad)).toBeNull();
  });
  test('addColorCmd appends the current colour; refused for transparent, off-palette and a full palette', () => {
    const cs = ['#000000', '#ff0000', '#00ff00'];
    expect(addColorCmd(cs, 1)).toEqual({ type: 'setPalette', colors: [...cs, '#ff0000'] });
    expect(addColorCmd(cs, 0)).toBeNull();
    expect(addColorCmd(cs, 3)).toBeNull();
    expect(addColorCmd(Array(256).fill('#000000'), 1)).toBeNull();
  });
});

describe('SHORTCUTS: zoom and pan', () => {
  test('Zoom is Z and Pan is Space, both tools', () => {
    expect(SHORTCUTS.find((s) => s.tool === 'zoom')?.keys).toBe('Z');
    expect(SHORTCUTS.find((s) => s.tool === 'pan')?.keys).toBe('Space');
  });
});

describe('theme choice', () => {
  const mem = (v?: string) => { const m: Record<string, string> = v ? { [THEME_KEY]: v } : {}; return { getItem: (k: string) => m[k] ?? null, setItem: (k: string, x: string) => { m[k] = x; }, m }; };
  test('a saved choice wins over the system setting', () => {
    expect(readTheme(mem('light'), false)).toBe('light');
    expect(readTheme(mem('dark'), true)).toBe('dark');
  });
  test('nothing or junk saved: follow the system', () => {
    expect(readTheme(mem(), true)).toBe('light');
    expect(readTheme(mem(), false)).toBe('dark');
    expect(readTheme(mem('blue'), true)).toBe('light');
    expect(readTheme(undefined, false)).toBe('dark');
  });
  test('storing then reading round-trips', () => {
    const st = mem();
    storeTheme(st, 'light');
    expect(st.m[THEME_KEY]).toBe('light');
    expect(readTheme(st, false)).toBe('light');
  });
  test('blocked storage does not throw', () => {
    const bad = { getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('blocked'); } };
    expect(readTheme(bad, true)).toBe('light');
    expect(() => storeTheme(bad, 'dark')).not.toThrow();
  });
});

describe('thumbnail redraw throttle', () => {
  test('due at once the first time, then not before 250 ms (4 a second)', () => {
    expect(redrawDelay(-Infinity, 1000)).toBe(0);
    expect(redrawDelay(1000, 1000)).toBe(250);
    expect(redrawDelay(1000, 1100)).toBe(150);
    expect(redrawDelay(1000, 1250)).toBe(0);
    expect(redrawDelay(1000, 5000)).toBe(0);
  });
  test('thumbDelay: a burst of updates gives at most 4 redraws a second and a trailing one', () => {
    // an update every 10 ms for 1 s, then a quiet second; mirrors how the editor drives it with one timer
    let last = -Infinity, timer: number | null = null, draws = 0, inFirstSecond = 0;
    const lastChange = 1000;
    for (let t = 0; t <= 2000; t += 10) {
      if (timer !== null && t >= timer) { timer = null; last = t; draws++; if (t < 1000) inFirstSecond++; }
      if (t <= lastChange) {
        const d = thumbDelay(last, t, timer !== null);
        if (d === 0) { last = t; draws++; if (t < 1000) inFirstSecond++; } else if (d !== null) timer = t + d;
      }
    }
    expect(inFirstSecond).toBe(4);
    expect(draws).toBe(6); // 4 in the first second, one at 1000 ms and the trailing one after the last change
    expect(timer).toBeNull(); // nothing left waiting, and the final redraw ran after the last change
    expect(last).toBeGreaterThanOrEqual(lastChange);
  });
  test('thumbDelay: null while one is waiting', () => {
    expect(thumbDelay(0, 10, true)).toBeNull();
    expect(thumbDelay(0, 10, false)).toBe(240);
    expect(thumbDelay(-Infinity, 10, false)).toBe(0);
  });
});

describe('theme cycle', () => {
  test('readChoice: saved or system', () => {
    expect(readChoice({ getItem: () => 'light' })).toBe('light');
    expect(readChoice({ getItem: () => null })).toBe('system');
    expect(readChoice(undefined)).toBe('system');
  });
  test('nextChoice cycles opposite of system, system theme, system', () => {
    expect(nextChoice('system', false)).toBe('light');
    expect(nextChoice('light', false)).toBe('dark');
    expect(nextChoice('dark', false)).toBe('system');
    expect(nextChoice('system', true)).toBe('dark');
    expect(nextChoice('dark', true)).toBe('light');
    expect(nextChoice('light', true)).toBe('system');
  });
  test('resolveTheme and storeChoice', () => {
    expect(resolveTheme('system', true)).toBe('light');
    expect(resolveTheme('dark', true)).toBe('dark');
    const m: Record<string, string> = {};
    const st = { setItem: (k: string, v: string) => { m[k] = v; }, removeItem: (k: string) => { delete m[k]; } };
    storeChoice(st, 'dark'); expect(m[THEME_KEY]).toBe('dark');
    storeChoice(st, 'system'); expect(m[THEME_KEY]).toBeUndefined();
    expect(() => storeChoice({ setItem: () => { throw new Error('x'); }, removeItem: () => { throw new Error('x'); } }, 'light')).not.toThrow();
  });
});

describe('thumbSize and pinchStep', () => {
  test('small sprites stay 1:1, big ones are cut to 32 px on the long side', () => {
    expect(thumbSize(16, 16)).toEqual({ w: 16, h: 16 });
    expect(thumbSize(256, 128)).toEqual({ w: 32, h: 16 });
    expect(thumbSize(1, 200)).toEqual({ w: 1, h: 32 });
  });
  test('pinch: a quarter wider zooms in, a fifth closer zooms out, else nothing', () => {
    expect(pinchStep(100, 130)).toBe(1);
    expect(pinchStep(100, 70)).toBe(-1);
    expect(pinchStep(100, 110)).toBe(0);
    expect(pinchStep(0, 50)).toBe(0);
  });
});

describe('icons', () => {
  test('every icon fits the 16x16 grid and has at least one solid cell', () => {
    for (const [name, rows] of Object.entries(ICONS)) {
      expect(rows.length, name).toBeLessThanOrEqual(16);
      for (const r of rows) { expect(r.length, name).toBeLessThanOrEqual(16); expect(r, name).toMatch(/^[.#o]*$/); }
      expect(iconPaths(name).solid, name).not.toBe('');
    }
  });
  test('the tool icons exist', () => {
    for (const t of SHORTCUTS.filter((s) => s.tool)) expect(ICONS[t.tool!], t.tool).toBeDefined();
  });
});
