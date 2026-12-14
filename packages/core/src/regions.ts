import type { PixelPoint } from './commands.js';

export type Shape =
  | { type: 'ellipse'; cx: number; cy: number; rx: number; ry: number }
  | { type: 'rect'; x: number; y: number; w: number; h: number }
  | { type: 'polygon'; points: [number, number][] }
  | { type: 'stroke'; points: [number, number][]; width: number };
export interface Region {
  ramp: number[];
  shapes: Shape[];
  shine?: boolean;
  flat?: boolean;
  noOutline?: boolean;
}
export type Light = 'top-left' | 'top' | 'top-right' | 'left' | 'right';
export interface RegionsSpec {
  regions: Region[];
  light?: Light;
  outline?: 'selective' | 'dark' | 'none';
  outlineIndex?: number;
  mirror?: { axis: 'vertical' | 'horizontal'; at: number };
  details?: { x: number; y: number; index: number }[];
}

// Direction towards the light.
const LIGHT: Record<Light, [number, number]> = {
  'top-left': [-1, -1], top: [0, -1], 'top-right': [1, -1], left: [-1, 0], right: [1, 0],
};
const MAX_WALK = 64, MIN_N = -512, MAX_N = 768;
// Shading constants, tuned once on the knights (decision 31); not options.
const DEEP_LIFT = 0.07; // t gained per pixel of depth (up to DEEP_CAP) inside a round form
const DEEP_CAP = 4;
const DARKEN = 0.1; // keeps the interior from reading as the lightest shade
const EDGE_CAP = 6; // only the last few pixels towards an edge shade; the interior keeps the middle shade

const num = (n: unknown, what: string, min = MIN_N, max = MAX_N): number => {
  if (typeof n !== 'number' || !Number.isFinite(n) || n < min || n > max) throw new Error(`${what} must be a number in ${min}..${max}, got ${JSON.stringify(n)}`);
  return n;
};
const int = (n: unknown, what: string, min: number, max: number): number => {
  if (!Number.isInteger(n) || (n as number) < min || (n as number) > max) throw new Error(`${what} must be an integer in ${min}..${max}, got ${JSON.stringify(n)}`);
  return n as number;
};
const points = (p: unknown, what: string, min: number): void => {
  if (!Array.isArray(p) || p.length < min || p.length > 64) throw new Error(`${what} needs ${min}..64 points`);
  for (const q of p) { if (!Array.isArray(q) || q.length !== 2) throw new Error(`${what}: a point must be [x, y]`); num(q[0], `${what} x`); num(q[1], `${what} y`); }
};

function check(target: { colors: number }, spec: RegionsSpec): void {
  const { regions } = spec;
  if (!Array.isArray(regions) || regions.length < 1 || regions.length > 32) throw new Error('regions needs 1..32 regions');
  let shapes = 0;
  for (const r of regions) {
    if (!Array.isArray(r.ramp) || r.ramp.length < 1 || r.ramp.length > 8) throw new Error('a ramp needs 1..8 palette indexes');
    for (const i of r.ramp) int(i, 'ramp index', 1, target.colors - 1);
    if (!Array.isArray(r.shapes) || r.shapes.length < 1) throw new Error('a region needs at least one shape');
    shapes += r.shapes.length;
    if (shapes > 128) throw new Error('at most 128 shapes in total');
    for (const s of r.shapes) {
      switch (s?.type) {
        case 'ellipse':
          num(s.cx, 'ellipse cx'); num(s.cy, 'ellipse cy'); num(s.rx, 'ellipse rx', 0, MAX_N); num(s.ry, 'ellipse ry', 0, MAX_N); break;
        case 'rect':
          num(s.x, 'rect x'); num(s.y, 'rect y'); num(s.w, 'rect w', 0, MAX_N); num(s.h, 'rect h', 0, MAX_N); break;
        case 'polygon': points(s.points, 'polygon', 3); break;
        case 'stroke': points(s.points, 'stroke', 2); num(s.width, 'stroke width', 1, 32); break;
        default: throw new Error(`unknown shape type ${JSON.stringify((s as { type?: unknown } | undefined)?.type)}`);
      }
    }
  }
  if (spec.light !== undefined && !(spec.light in LIGHT)) throw new Error(`light must be one of ${Object.keys(LIGHT).join(', ')}`);
  if (spec.outline !== undefined && !['selective', 'dark', 'none'].includes(spec.outline)) throw new Error('outline must be selective, dark or none');
  if (spec.outlineIndex !== undefined) int(spec.outlineIndex, 'outlineIndex', 1, target.colors - 1);
  if (spec.outline === 'dark' && spec.outlineIndex === undefined) throw new Error("outline 'dark' needs outlineIndex");
  if (spec.mirror) {
    if (spec.mirror.axis !== 'vertical' && spec.mirror.axis !== 'horizontal') throw new Error('mirror axis must be vertical or horizontal');
    const at = num(spec.mirror.at, 'mirror at');
    if (at * 2 !== Math.round(at * 2)) throw new Error('mirror at must be a whole or half pixel');
  }
  if (spec.details) {
    if (!Array.isArray(spec.details) || spec.details.length > 4096) throw new Error('details has at most 4096 entries');
    for (const d of spec.details) { int(d.x, 'detail x', MIN_N, MAX_N); int(d.y, 'detail y', MIN_N, MAX_N); int(d.index, 'detail index', 0, target.colors - 1); }
  }
}

/** Pixels a region spec paints: shapes in paint order, mirrored, shaded by form, outlined, then details. Pure; rows top to bottom. */
export function regionPixels(target: { width: number; height: number; colors: number }, spec: RegionsSpec): PixelPoint[] {
  check(target, spec);
  const { width: W, height: H } = target, { regions } = spec;
  const lab = new Int16Array(W * H).fill(-1);

  // 1. Labels: a later region paints over an earlier one.
  const paint = (r: number, x0: number, y0: number, x1: number, y1: number, inside: (cx: number, cy: number) => boolean) => {
    for (let y = Math.max(0, Math.floor(y0)); y <= Math.min(H - 1, Math.ceil(y1)); y++)
      for (let x = Math.max(0, Math.floor(x0)); x <= Math.min(W - 1, Math.ceil(x1)); x++) if (inside(x + 0.5, y + 0.5)) lab[y * W + x] = r;
  };
  regions.forEach((reg, r) => {
    for (const s of reg.shapes) {
      if (s.type === 'ellipse') paint(r, s.cx - s.rx, s.cy - s.ry, s.cx + s.rx, s.cy + s.ry, (x, y) => ((x - s.cx) / s.rx) ** 2 + ((y - s.cy) / s.ry) ** 2 <= 1);
      else if (s.type === 'rect') paint(r, s.x, s.y, s.x + s.w, s.y + s.h, (x, y) => x >= s.x && x < s.x + s.w && y >= s.y && y < s.y + s.h);
      else if (s.type === 'polygon') {
        // Scanline even-odd fill at pixel centres: sort the edge crossings of each row, fill between pairs.
        const p = s.points, ys = p.map((q) => q[1]);
        for (let y = Math.max(0, Math.floor(Math.min(...ys))); y <= Math.min(H - 1, Math.ceil(Math.max(...ys))); y++) {
          const cy = y + 0.5, xs: number[] = [];
          for (let i = 0, j = p.length - 1; i < p.length; j = i++) {
            const [xi, yi] = p[i], [xj, yj] = p[j];
            if ((yi > cy) !== (yj > cy)) xs.push(((xj - xi) * (cy - yi)) / (yj - yi) + xi);
          }
          xs.sort((m, n) => m - n);
          for (let k = 0; k + 1 < xs.length; k += 2)
            for (let x = Math.max(0, Math.ceil(xs[k] - 0.5)); x < Math.min(W, Math.ceil(xs[k + 1] - 0.5)); x++) lab[y * W + x] = r;
        }
      } else {
        const rad = s.width / 2;
        for (let i = 0; i < s.points.length - 1; i++) {
          const [ax, ay] = s.points[i], [bx, by] = s.points[i + 1], dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
          paint(r, Math.min(ax, bx) - rad, Math.min(ay, by) - rad, Math.max(ax, bx) + rad, Math.max(ay, by) + rad, (x, y) => {
            const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len2));
            return (x - ax - t * dx) ** 2 + (y - ay - t * dy) ** 2 <= rad * rad;
          });
        }
      }
    }
  });
  const m = spec.mirror;
  if (m) {
    const src = lab.slice(), v = m.axis === 'vertical';
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      if ((v ? x : y) + 0.5 <= m.at) continue; // the source half (and a pixel on the axis) stays
      const sx = v ? 2 * m.at - x - 1 : x, sy = v ? y : 2 * m.at - y - 1;
      lab[y * W + x] = sx < 0 || sy < 0 || sx >= W || sy >= H ? -1 : src[sy * W + sx];
    }
  }
  if (!lab.some((l) => l >= 0)) throw new Error('nothing to draw: every region is off the canvas');

  const at = (x: number, y: number) => (x < 0 || y < 0 || x >= W || y >= H ? -1 : lab[y * W + x]);

  // 2. Shade by form: distance to the lit edge and to the far edge along the light, stepped into the ramp.
  const [lx, ly] = LIGHT[spec.light ?? 'top-left'];
  const walk = (x: number, y: number, r: number, dx: number, dy: number, cap = MAX_WALK) => {
    let k = 1;
    while (k < cap && at(x + dx * k, y + dy * k) === r) k++;
    return k;
  };
  const proj = (x: number, y: number) => -(lx * x + ly * y); // small = lit side
  const lo = regions.map(() => Infinity), hi = regions.map(() => -Infinity);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = lab[y * W + x];
    if (r >= 0) { lo[r] = Math.min(lo[r], proj(x, y)); hi[r] = Math.max(hi[r], proj(x, y)); }
  }
  const out = new Int16Array(W * H).fill(-1); // -1 = untouched, else palette index
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const r = lab[y * W + x];
    if (r < 0) continue;
    const { ramp, flat, shine } = regions[r], n = ramp.length;
    if (flat) { out[y * W + x] = ramp[n >> 1]; continue; }
    const toLit = walk(x, y, r, lx, ly), toFar = walk(x, y, r, -lx, -ly), cl = Math.min(toLit, EDGE_CAP), cf = Math.min(toFar, EDGE_CAP);
    let depth = DEEP_CAP;
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) depth = Math.min(depth, walk(x, y, r, dx, dy, DEEP_CAP));
    const t = cf / (cl + cf) + DEEP_LIFT * (depth - 1) - DARKEN;
    let k = Math.max(0, Math.min(n - 1, Math.floor(t * n)));
    // the rim facing away from the light is one shade darker
    if ([[-lx, 0], [0, -ly], [-lx, -ly]].some(([dx, dy]) => (dx || dy) && at(x + dx, y + dy) !== r)) k = Math.max(0, k - 1);
    if (shine && toLit === 3 && proj(x, y) - lo[r] < (hi[r] - lo[r]) / 3) k = n - 1;
    out[y * W + x] = ramp[k];
  }

  // 3. Outline on each region's own edge pixels.
  const mode = spec.outline ?? 'selective';
  if (mode !== 'none') {
    const line = out.slice();
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const r = lab[y * W + x];
      if (r < 0 || regions[r].noOutline) continue;
      const ns = [at(x + 1, y), at(x - 1, y), at(x, y + 1), at(x, y - 1)];
      const edge = ns.some((q) => q < 0), behind = ns.some((q) => q >= 0 && q < r);
      if (!edge && !behind) continue;
      line[y * W + x] = mode === 'dark' ? spec.outlineIndex! : edge ? spec.outlineIndex ?? regions[r].ramp[0] : regions[r].ramp[0];
    }
    out.set(line);
  }

  // 4. Details overwrite, 5. collect row by row.
  const det = new Map<number, number>();
  for (const d of spec.details ?? []) if (d.x >= 0 && d.y >= 0 && d.x < W && d.y < H) det.set(d.y * W + d.x, d.index);
  const pts: PixelPoint[] = [];
  for (let i = 0; i < W * H; i++) {
    const v = det.get(i) ?? out[i];
    if (v >= 0) pts.push({ x: i % W, y: (i - (i % W)) / W, index: v });
  }
  return pts;
}
