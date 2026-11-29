// Save file: `{ format, version, sprite }` with the sprite in its SpriteJson shape (design.md decision 5).
import { checkColors, checkInt, type Sprite } from './model.js';
import { spriteFromJson, spriteToJson, type SpriteJson } from './protocol.js';

export const FILE_FORMAT = 'ahpixeleditor';
export const FILE_VERSION = 1;

export function serializeSprite(sprite: Sprite): string {
  return JSON.stringify({ format: FILE_FORMAT, version: FILE_VERSION, sprite: spriteToJson(sprite) });
}

/** Parses and fully checks a save file; throws a clear error rather than return a broken sprite. */
export function deserializeSprite(text: string): Sprite {
  let doc: { format?: unknown; version?: unknown; sprite?: unknown };
  try { doc = JSON.parse(text); } catch { throw new Error('not a save file: invalid JSON (truncated?)'); }
  if (!doc || typeof doc !== 'object' || doc.format !== FILE_FORMAT) throw new Error(`not a save file: format is not "${FILE_FORMAT}"`);
  if (doc.version !== FILE_VERSION) {
    throw new Error(typeof doc.version === 'number' && doc.version > FILE_VERSION
      ? `save file version ${doc.version} is newer than this editor supports (${FILE_VERSION}); update ahpixeleditor`
      : `unknown save file version ${JSON.stringify(doc.version)}`);
  }
  const j = doc.sprite as SpriteJson;
  if (!j || typeof j !== 'object') throw new Error('save file has no sprite');
  const width = checkInt(j.width, 'width', 1, 256), height = checkInt(j.height, 'height', 1, 256);
  if (j.colorMode !== 'indexed') throw new Error('colorMode must be "indexed"');
  const colors = checkColors(j.palette?.colors);

  // Caps keep a crafted file from costing unbounded memory/time (256 layers x 1024 frames x 256² is already a lot).
  if (!Array.isArray(j.layers) || !j.layers.length || j.layers.length > 256) throw new Error('save file needs 1..256 layers');
  const ids = new Set<string>();
  const layers = j.layers.map((l) => {
    if (typeof l?.id !== 'string' || !l.id || ids.has(l.id)) throw new Error(`layer ids must be unique non-empty strings, got ${JSON.stringify(l?.id)}`);
    if (typeof l.name !== 'string' || typeof l.visible !== 'boolean' || typeof l.locked !== 'boolean') throw new Error(`layer ${l.id}: bad name/visible/locked`);
    ids.add(l.id);
    return { id: l.id, name: l.name, visible: l.visible, locked: l.locked };
  });
  if (!Array.isArray(j.frames) || !j.frames.length || j.frames.length > 1024) throw new Error('save file needs 1..1024 frames');
  const frames = j.frames.map((f) => ({ duration: checkInt(f?.duration, 'frame duration', 1, 65535) }));

  if (!Array.isArray(j.cels) || j.cels.length !== layers.length * frames.length) throw new Error('save file needs exactly one cel per layer and frame');
  const seen = new Set<string>();
  const cels = j.cels.map((c) => {
    const key = `${c?.layerId}/${c?.frame}`;
    if (!ids.has(c?.layerId) || !Number.isInteger(c.frame) || c.frame < 0 || c.frame >= frames.length || seen.has(key)) {
      throw new Error(`bad or duplicate cel ${key}`);
    }
    seen.add(key);
    if (typeof c.pixels !== 'string') throw new Error(`cel ${key}: pixels must be base64`);
    return { layerId: c.layerId, frame: c.frame, pixels: c.pixels };
  });

  let sprite: Sprite;
  try {
    sprite = spriteFromJson({ width, height, colorMode: 'indexed', palette: { colors }, layers, frames, cels });
  } catch { throw new Error('save file has invalid base64 pixel data'); }
  for (const cel of sprite.cels) {
    if (cel.image.pixels.length !== width * height) throw new Error(`cel ${cel.layerId}/${cel.frame}: expected ${width * height} pixels, got ${cel.image.pixels.length}`);
    for (const v of cel.image.pixels) if (v >= colors.length) throw new Error(`cel ${cel.layerId}/${cel.frame}: palette index ${v} is outside the ${colors.length}-colour palette`);
  }
  return sprite;
}
