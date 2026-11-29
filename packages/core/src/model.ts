export type Hex = string;
export interface Palette { colors: Hex[] }
export interface Image { width: number; height: number; pixels: Uint8Array }
export interface Layer { id: string; name: string; visible: boolean; locked: boolean }
export interface Frame { duration: number }
export interface Cel { layerId: string; frame: number; image: Image }
export interface Sprite {
  width: number;
  height: number;
  colorMode: 'indexed';
  palette: Palette;
  layers: Layer[];
  frames: Frame[];
  cels: Cel[];
}

// Our own 16-colour default; slot 0 is transparent.
export const DEFAULT_PALETTE: Hex[] = [
  '#000000', '#1a1c2c', '#f4f4f4', '#94a3b8', '#475569', '#b91c1c', '#f97316', '#facc15',
  '#84cc16', '#15803d', '#22d3ee', '#2563eb', '#1e3a8a', '#a855f7', '#ec4899', '#92400e',
];

const HEX = /^#[0-9a-f]{6}$/i;

export function checkHex(c: unknown): Hex {
  if (typeof c !== 'string' || !HEX.test(c)) throw new Error(`invalid colour ${JSON.stringify(c)}, expected #rrggbb`);
  return c.toLowerCase();
}

export function checkColors(colors: unknown): Hex[] {
  if (!Array.isArray(colors) || colors.length < 1 || colors.length > 256) {
    throw new Error('palette must have 1..256 colours');
  }
  return colors.map(checkHex);
}

export function checkInt(n: unknown, what: string, min = -Infinity, max = Infinity): number {
  if (!Number.isInteger(n) || (n as number) < min || (n as number) > max) {
    throw new Error(`${what} must be an integer in ${min}..${max}, got ${JSON.stringify(n)}`);
  }
  return n as number;
}

export function checkIndex(sprite: Sprite, index: unknown): number {
  return checkInt(index, 'palette index', 0, sprite.palette.colors.length - 1);
}

export function createImage(width: number, height: number): Image {
  return { width, height, pixels: new Uint8Array(width * height) };
}

export function createSprite(width: number, height: number, palette: Hex[] = DEFAULT_PALETTE): Sprite {
  checkInt(width, 'width', 1, 256);
  checkInt(height, 'height', 1, 256);
  return {
    width,
    height,
    colorMode: 'indexed',
    palette: { colors: checkColors(palette) },
    layers: [{ id: 'L1', name: 'Layer 1', visible: true, locked: false }],
    frames: [{ duration: 100 }],
    cels: [{ layerId: 'L1', frame: 0, image: createImage(width, height) }],
  };
}

export function getLayer(sprite: Sprite, layerId: string): Layer {
  const layer = sprite.layers.find((l) => l.id === layerId);
  if (!layer) throw new Error(`no layer ${JSON.stringify(layerId)}`);
  return layer;
}

export function getCel(sprite: Sprite, layerId: string, frame: number): Cel {
  const cel = sprite.cels.find((c) => c.layerId === layerId && c.frame === frame);
  if (!cel) throw new Error(`no cel for layer ${JSON.stringify(layerId)} frame ${frame}`);
  return cel;
}

export function inBounds(img: Image, x: number, y: number): boolean {
  return x >= 0 && y >= 0 && x < img.width && y < img.height;
}
