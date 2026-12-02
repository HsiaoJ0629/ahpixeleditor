// The user's keyword library: keyword -> concrete description (+ optional reference image and sprite file), kept on disk
// between sessions, plus a read-only built-in library shipped with the package. Not the document: no core command,
// no history (design.md decisions 24 and 25, section 11).
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { extname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deserializeSprite, normalizeKeyword } from '@ahpixeleditor/core';

export interface KeywordLink { keyword: string; description: string; image?: string /* file name in images/ */; sprite?: string /* file name in sprites/ */ }
export interface ListedLink { keyword: string; description: string; imagePath?: string; spritePath?: string; builtin?: true; disabled?: true }
type Stored = { links: KeywordLink[]; disabled: string[]; note?: string };

const FORMAT = 'ahpixeleditor-keywords';
const MAX_LINKS = 500, MAX_KEYWORD = 80, MAX_DESCRIPTION = 1000, MAX_FILE = 10 * 1024 * 1024, MAX_LISTED = 50;
const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const IMAGE_NAME = /^[0-9a-f-]{36}\.(png|jpg)$/;
const SPRITE_NAME = /^[0-9a-f-]{36}\.json$/;

export const defaultKeywordsDir = () => process.env.AHPIXELEDITOR_KEYWORDS_DIR || join(homedir(), '.ahpixeleditor', 'keywords');

/** The read-only library shipped in the package: packages/server/library/ from both src/ and dist/. */
export const builtinKeywordsDir = fileURLToPath(new URL('../library/', import.meta.url));

export { normalizeKeyword };

// Plural to singular so "3 heads" finds "3 head"; crude on purpose since both sides go through it.
const stem = (w: string) => (w.length <= 3 || !w.endsWith('s') || w.endsWith('ss') ? w
  : /(ss|x|ch|sh)es$/.test(w) ? w.slice(0, -2) : w.slice(0, -1));
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).map(stem);
const byKeyword = (a: { keyword: string }, b: { keyword: string }) => (a.keyword < b.keyword ? -1 : a.keyword > b.keyword ? 1 : 0);

/** Links whose keyword contains every query word, or whose keyword (outside brackets) is made of query words. Sorted. */
export function matchLinks<T extends { keyword: string }>(links: T[], query?: string): T[] {
  const q = words(query ?? '');
  const sorted = [...links].sort(byKeyword);
  if (!q.length) return sorted;
  const qset = new Set(q);
  return sorted.filter((l) => {
    const kw = new Set(words(l.keyword));
    if (q.every((w) => kw.has(w))) return true;
    const base = words(l.keyword.replace(/\(.*?\)/g, ''));
    return base.length > 0 && base.every((w) => qset.has(w));
  });
}

/** The normalised keyword, or an error saying what is wrong with it. */
function checkKeyword(keyword: string): string {
  const kw = normalizeKeyword(keyword);
  if (!kw || kw.length > MAX_KEYWORD) throw new Error(`keyword must be 1..${MAX_KEYWORD} characters`);
  if (/\p{Cc}/u.test(kw)) throw new Error('keyword must not contain control characters');
  return kw;
}

const isLink = (l: unknown): l is KeywordLink => {
  const o = l as Record<string, unknown> | null;
  return !!o && typeof o === 'object' && typeof o.keyword === 'string' && o.keyword !== '' && typeof o.description === 'string'
    && (o.image === undefined || (typeof o.image === 'string' && IMAGE_NAME.test(o.image)))
    && (o.sprite === undefined || (typeof o.sprite === 'string' && SPRITE_NAME.test(o.sprite)));
};

export class KeywordLibrary {
  private queue: Promise<unknown> = Promise.resolve();
  private readonly file: string;
  private readonly images: string;
  private readonly sprites: string;

  /** Does no IO: nothing is created until the first link. builtinDir is only ever read. */
  constructor(private readonly dir: string, private readonly builtinDir?: string) {
    this.file = join(dir, 'keywords.json');
    this.images = join(dir, 'images');
    this.sprites = join(dir, 'sprites');
  }

  /** One change at a time, even if a caller's step fails. */
  private run<T>(fn: () => Promise<T>): Promise<T> {
    const p = this.queue.then(fn, fn);
    this.queue = p.catch(() => undefined);
    return p;
  }

  /** The shipped links: a missing file is empty; anything unreadable is an error and the file is never touched. */
  private async readBuiltin(): Promise<KeywordLink[]> {
    if (!this.builtinDir) return [];
    let raw: string;
    try {
      raw = await readFile(join(this.builtinDir, 'keywords.json'), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw new Error('built-in keyword library is invalid');
    }
    try {
      const data = JSON.parse(raw);
      if (data?.format === FORMAT && data.version === 1 && Array.isArray(data.links) && data.links.every(isLink)) return data.links;
    } catch { /* invalid below */ }
    throw new Error('built-in keyword library is invalid');
  }

  /** disabled: keywords (the user's or built-in) switched off in the Library tab; search and Claude skip them. */
  private async read(): Promise<Stored> {
    let raw: string;
    try {
      raw = await readFile(this.file, 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { links: [], disabled: [] };
      throw e;
    }
    let data: { format?: unknown; version?: unknown; links?: unknown; disabled?: unknown } | null = null;
    try { data = JSON.parse(raw); } catch { /* handled as corrupt below */ }
    if (data && data.format === FORMAT && typeof data.version === 'number' && data.version > 1) {
      throw new Error('keywords.json was made by a newer ahpixeleditor; update to use it');
    }
    if (data && data.format === FORMAT && data.version === 1 && Array.isArray(data.links) && data.links.every(isLink)) {
      // a bad optional on/off list must not cost the user their links: keep the strings, drop the rest
      const disabled = Array.isArray(data.disabled) ? data.disabled.filter((k): k is string => typeof k === 'string') : [];
      return { links: data.links, disabled };
    }
    const moved = join(this.dir, `keywords.corrupt-${Date.now()}.json`);
    await rename(this.file, moved);
    const note = `keywords.json could not be read; it was kept as ${moved} and the library starts empty`;
    console.error(`ahpixeleditor: ${note}`);
    return { links: [], disabled: [], note };
  }

  private async write(links: KeywordLink[], disabled: string[]): Promise<void> {
    await mkdir(this.dir, { recursive: true });
    // shortcut: one writer at a time is assumed; two servers sharing a library can lose an update (read-modify-write), add a file lock if that happens
    const tmp = `${this.file}.${randomUUID()}.tmp`;  // unique, so two server processes never write the same temp file
    const off = [...new Set(disabled)].sort();
    await writeFile(tmp, JSON.stringify({ format: FORMAT, version: 1, links: [...links].sort(byKeyword), ...(off.length && { disabled: off }) }, null, 2));
    try {
      await rename(tmp, this.file);
    } catch (e) {
      await rm(tmp, { force: true }).catch(() => undefined);
      throw e;
    }
  }

  /** After keywords.json is written the change is done; a stored file that cannot be removed (open in a viewer) only becomes an orphan. */
  private async removeFile(folder: string, name: string): Promise<void> {
    await rm(join(folder, name), { force: true }).catch((e) => console.error(`ahpixeleditor: could not remove ${name}: ${(e as Error).message}`));
  }

  /** Paths of the files a link names that still exist, resolved against the library the link came from. */
  private async withPath(l: KeywordLink, root: string, builtin: boolean, disabled = false): Promise<ListedLink> {
    const there = async (folder: string, name?: string) => {
      const p = name ? join(root, folder, name) : undefined;
      return p && (await stat(p).then((s) => s.isFile(), () => false)) ? p : undefined;
    };
    const [imagePath, spritePath] = await Promise.all([there('images', l.image), there('sprites', l.sprite)]);
    const out: ListedLink = { keyword: l.keyword, description: l.description };
    if (imagePath) out.imagePath = imagePath;
    if (spritePath) out.spritePath = spritePath;
    if (builtin) out.builtin = true;
    if (disabled) out.disabled = true;
    return out;
  }

  /** Both libraries (only the user's with mine); on the same keyword the user's link wins. Disabled links are left out
   *  unless withDisabled (the Library tab). total is the size of what was searched. */
  list(query?: string, { mine = false, max = MAX_LISTED, withDisabled = false }: { mine?: boolean; max?: number; withDisabled?: boolean } = {}): Promise<{ links: ListedLink[]; more: number; total: number; note?: string }> {
    return this.run(async () => {
      const { links: all, disabled, note } = await this.read();
      const off = new Set(disabled), on = (l: KeywordLink) => withDisabled || !off.has(l.keyword);
      const own = new Set(all.map((l) => l.keyword));
      const links = all.filter(on);
      const shipped = mine ? [] : (await this.readBuiltin()).filter((l) => !own.has(l.keyword) && on(l));
      const shippedSet = new Set(shipped);
      const hits = matchLinks([...links, ...shipped], query);
      const listed = await Promise.all(hits.slice(0, max).map((l) => (shippedSet.has(l)
        ? this.withPath(l, this.builtinDir!, true, off.has(l.keyword)) : this.withPath(l, this.dir, false, off.has(l.keyword)))));
      return { links: listed, more: Math.max(0, hits.length - max), total: links.length + shipped.length, note };
    });
  }

  /** Switches a link (the user's or built-in) on or off; off hides it from search and from Claude, keeping its files. */
  setEnabled(keyword: string, enabled: boolean): Promise<{ keyword: string; enabled: boolean }> {
    return this.run(async () => {
      const kw = normalizeKeyword(keyword);
      const { links, disabled } = await this.read();
      if (!links.some((l) => l.keyword === kw) && !(await this.readBuiltin()).some((l) => l.keyword === kw)) throw new Error(`no saved keyword "${kw}"`);
      await this.write(links, enabled ? disabled.filter((k) => k !== kw) : [...disabled, kw]);
      return { keyword: kw, enabled };
    });
  }

  /** The sprite text and image bytes of one link (the user's, else the built-in one); a file that is gone is left out. */
  files(keyword: string): Promise<{ keyword: string; sprite?: string; image?: Buffer; imageType?: 'png' | 'jpeg' }> {
    return this.run(async () => {
      const kw = normalizeKeyword(keyword);
      let l = (await this.read()).links.find((x) => x.keyword === kw), root = this.dir;
      if (!l && this.builtinDir) { l = (await this.readBuiltin()).find((x) => x.keyword === kw); root = this.builtinDir; }
      if (!l) throw new Error(`no saved keyword "${kw}"`);
      const get = (folder: string, name?: string) => (name ? readFile(join(root, folder, name)).catch(() => undefined) : undefined);
      const [sprite, image] = await Promise.all([get('sprites', l.sprite), get('images', l.image)]);
      return { keyword: kw, sprite: sprite?.toString('utf8'), image, imageType: image ? (l.image!.endsWith('.png') ? 'png' : 'jpeg') : undefined };
    });
  }

  /** Gives one of the user's links a new keyword, keeping its files. Onto a built-in keyword it hides that one, like link. */
  rename(keyword: string, to: string): Promise<{ keyword: string }> {
    return this.run(async () => {
      const kw = normalizeKeyword(keyword), next = checkKeyword(to);
      const { links, disabled } = await this.read();
      const old = links.find((l) => l.keyword === kw);
      if (!old) {
        if ((await this.readBuiltin()).some((l) => l.keyword === kw)) throw new Error(`"${kw}" is built in and cannot be renamed`);
        throw new Error(`no saved keyword "${kw}"`);
      }
      if (next !== kw && links.some((l) => l.keyword === next)) throw new Error(`"${next}" is already saved`);
      // the on/off state moves with the link; a built-in under the old keyword keeps its own state (as in unlink)
      const builtinOld = (await this.readBuiltin()).some((l) => l.keyword === kw);
      const off = disabled.includes(kw)
        ? [...disabled.filter((k) => k !== kw || builtinOld), next]
        : disabled.filter((k) => k !== next);
      await this.write(links.map((l) => (l === old ? { ...l, keyword: next } : l)), off);
      return { keyword: next };
    });
  }

  /** Checks a file the caller names (absolute, right extension, a file, at most 10 MB before and after reading) and returns its bytes. */
  private async readSource(kind: 'image' | 'sprite', path: string): Promise<Buffer> {
    if (!isAbsolute(path)) throw new Error(`${kind} path must be absolute`);
    if (kind === 'image' ? !/^\.(png|jpe?g)$/i.test(extname(path)) : extname(path).toLowerCase() !== '.json') {
      throw new Error(kind === 'image' ? 'image must be a .png or .jpg file' : 'sprite must be a .json file written by save');
    }
    const info = await stat(path).catch(() => null);
    if (!info?.isFile()) throw new Error(`${path} is not a file`);
    if (info.size > MAX_FILE) throw new Error(`${kind} is larger than 10 MB`);
    const bytes = await readFile(path);
    if (bytes.length > MAX_FILE) throw new Error(`${kind} is larger than 10 MB`);  // the file may have grown since stat
    return bytes;
  }

  /** sprite: a path to a save file, or its text (the Library tab sends the text). */
  link(keyword: string, description: string, image?: string, sprite?: string | { text: string }): Promise<{ keyword: string; created: boolean; imagePath?: string; spritePath?: string; note?: string }> {
    return this.run(async () => {
      const kw = checkKeyword(keyword), desc = description.trim();
      if (!desc || desc.length > MAX_DESCRIPTION) throw new Error(`description must be 1..${MAX_DESCRIPTION} characters`);
      let copy: { name: string; bytes: Buffer } | undefined;
      let spriteCopy: { name: string; bytes: Buffer } | undefined;
      if (image !== undefined) {
        const bytes = await this.readSource('image', image);
        const isPng = bytes.subarray(0, 8).equals(PNG_SIGNATURE);
        if (!isPng && !(bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)) throw new Error(`${image} is not a PNG or JPEG file`);
        copy = { name: `${randomUUID()}.${isPng ? 'png' : 'jpg'}`, bytes };
      }
      if (sprite !== undefined) {
        const bytes = typeof sprite === 'string' ? await this.readSource('sprite', sprite) : Buffer.from(sprite.text, 'utf8');
        if (bytes.length > MAX_FILE) throw new Error('sprite is larger than 10 MB');
        try { deserializeSprite(bytes.toString('utf8')); } catch (e) { throw new Error(`${typeof sprite === 'string' ? sprite : 'sprite'}: ${(e as Error).message}`); }
        spriteCopy = { name: `${randomUUID()}.json`, bytes };
      }
      const { links, disabled, note } = await this.read();
      const old = links.find((l) => l.keyword === kw);
      if (!old && links.length >= MAX_LINKS) throw new Error(`the keyword library is full (${MAX_LINKS} links)`);
      const entry: KeywordLink = { keyword: kw, description: desc, image: copy?.name ?? old?.image, sprite: spriteCopy?.name ?? old?.sprite };
      if (!entry.image) delete entry.image;
      if (!entry.sprite) delete entry.sprite;
      const fresh: [string, string, Buffer][] = [];
      if (copy) fresh.push([this.images, copy.name, copy.bytes]);
      if (spriteCopy) fresh.push([this.sprites, spriteCopy.name, spriteCopy.bytes]);
      try {
        for (const [folder, name, bytes] of fresh) {
          await mkdir(folder, { recursive: true });
          await writeFile(join(folder, name), bytes);
        }
        // a new link starts enabled, even over a disabled built-in, so what Claude just saved is never hidden
        await this.write([...links.filter((l) => l !== old), entry], old ? disabled : disabled.filter((k) => k !== kw));
      } catch (e) {
        await Promise.all(fresh.map(([folder, name]) => rm(join(folder, name), { force: true }).catch(() => undefined)));
        throw e;
      }
      if (copy && old?.image) await this.removeFile(this.images, old.image);
      if (spriteCopy && old?.sprite) await this.removeFile(this.sprites, old.sprite);
      return {
        keyword: kw, created: !old, note,
        imagePath: entry.image && join(this.images, entry.image), spritePath: entry.sprite && join(this.sprites, entry.sprite),
      };
    });
  }

  /** removed: the user's link was deleted; builtin: a built-in link with that keyword exists. */
  unlink(keyword: string): Promise<{ removed: boolean; builtin: boolean }> {
    return this.run(async () => {
      const kw = normalizeKeyword(keyword);
      const { links, disabled } = await this.read();
      const builtin = (await this.readBuiltin()).some((l) => l.keyword === kw);
      const old = links.find((l) => l.keyword === kw);
      if (!old) return { removed: false, builtin };
      // a hidden built-in link under the same keyword keeps its off state; otherwise forget it so a re-add starts on
      await this.write(links.filter((l) => l !== old), builtin ? disabled : disabled.filter((k) => k !== kw));
      if (old.image) await this.removeFile(this.images, old.image);
      if (old.sprite) await this.removeFile(this.sprites, old.sprite);
      return { removed: true, builtin };
    });
  }
}
