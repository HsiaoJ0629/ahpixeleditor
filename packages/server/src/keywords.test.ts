
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createSprite, deserializeSprite, serializeSprite } from '@ahpixeleditor/core';
import { describe, expect, test } from 'vitest';
import { builtinKeywordsDir, KeywordLibrary, matchLinks, normalizeKeyword } from './keywords.js';

const tmp = () => mkdtemp(join(tmpdir(), 'ahpe-kw-'));
const lib = async () => { const dir = await tmp(); return { dir, kw: new KeywordLibrary(dir) }; };
const file = (links: unknown[], version = 1) => JSON.stringify({ format: 'ahpixeleditor-keywords', version, links });

describe('normalizeKeyword and matchLinks', () => {
  const links = ['bali outfit (traditional)', 'bali outfit (resort)', 'hair'].map((keyword) => ({ keyword, description: 'x' }));
  const find = (q?: string) => matchLinks(links, q).map((l) => l.keyword);

  test('normalizeKeyword trims, collapses whitespace, lower-cases', () => {
    expect(normalizeKeyword('  Bali   OUTFIT \t(Resort) ')).toBe('bali outfit (resort)');
  });

  test('matches', () => {
    expect(find('bali')).toEqual(['bali outfit (resort)', 'bali outfit (traditional)']);
    expect(find('girl in a Bali outfit')).toEqual(['bali outfit (resort)', 'bali outfit (traditional)']);
    expect(find('resort')).toEqual(['bali outfit (resort)']);
    expect(find('castle')).toEqual([]);
    expect(find(undefined)).toEqual(['bali outfit (resort)', 'bali outfit (traditional)', 'hair']);
    expect(find('  ')).toEqual(find(undefined));
  });

  test('plurals match singulars both ways', () => {
    const more = ['3 head chibi (a)', 'summer dress', 'sunglasses', 'boxes'].map((keyword) => ({ keyword, description: 'x' }));
    const f = (q: string) => matchLinks(more, q).map((l) => l.keyword);
    expect(f('3 heads tall chibi')).toEqual(['3 head chibi (a)']);
    expect(f('two summer dresses')).toEqual(['summer dress']);
    expect(f('round sunglass')).toEqual(['sunglasses']);
    expect(f('box')).toEqual(['boxes']);
    expect(f('dress')).toEqual(['summer dress']);
  });
});

describe('KeywordLibrary storage', () => {
  test('a missing folder is an empty library and nothing is created', async () => {
    const dir = join(await tmp(), 'nope');
    const kw = new KeywordLibrary(dir);
    expect(await kw.list()).toMatchObject({ links: [], more: 0 });
    expect(await kw.unlink('x')).toEqual({ removed: false, builtin: false });
    expect(existsSync(dir)).toBe(false);
  });

  test('a corrupt file is moved aside, the library starts empty, the next link writes a valid file', async () => {
    const { dir, kw } = await lib();
    await writeFile(join(dir, 'keywords.json'), '{ not json');
    const r = await kw.list();
    expect(r.links).toEqual([]);
    expect(r.note).toMatch(/keywords\.corrupt-/);
    const moved = (await readdir(dir)).filter((f) => /^keywords\.corrupt-\d+\.json$/.test(f));
    expect(moved).toHaveLength(1);
    expect(await readFile(join(dir, moved[0]), 'utf8')).toBe('{ not json');
    await kw.link('hair', 'short');
    expect(JSON.parse(await readFile(join(dir, 'keywords.json'), 'utf8'))).toMatchObject({ format: 'ahpixeleditor-keywords', version: 1, links: [{ keyword: 'hair' }] });
  });

  test('a newer version is refused and left alone', async () => {
    const { dir, kw } = await lib();
    const text = file([{ keyword: 'a', description: 'b' }], 2);
    await writeFile(join(dir, 'keywords.json'), text);
    await expect(kw.list()).rejects.toThrow(/newer/);
    await expect(kw.link('hair', 'short')).rejects.toThrow(/newer/);
    await expect(kw.unlink('a')).rejects.toThrow(/newer/);
    expect(await readFile(join(dir, 'keywords.json'), 'utf8')).toBe(text);
    expect(await readdir(dir)).toEqual(['keywords.json']);
  });

  test('an image entry that escapes images/ makes the file invalid', async () => {
    const { dir, kw } = await lib();
    const outside = join(dir, 'x.png');
    await writeFile(outside, 'keep');
    await writeFile(join(dir, 'keywords.json'), file([{ keyword: 'a', description: 'b', image: '../x.png' }]));
    const r = await kw.list();
    expect(r.links).toEqual([]);
    expect(r.note).toBeDefined();
    expect(await kw.unlink('a')).toEqual({ removed: false, builtin: false });
    expect(await readFile(outside, 'utf8')).toBe('keep');
  });

  test('parallel links all persist and no .tmp file is left', async () => {
    const { dir, kw } = await lib();
    await Promise.all(['a', 'b', 'c', 'd'].map((k) => kw.link(k, `desc ${k}`)));
    expect((await kw.list()).links.map((l) => l.keyword)).toEqual(['a', 'b', 'c', 'd']);
    expect((await readdir(dir)).sort()).toEqual(['keywords.json']);
  });

  test('a failed call does not block the queue', async () => {
    const { kw } = await lib();
    await expect(kw.link('', 'x')).rejects.toThrow();
    await expect(kw.link('ok', 'x')).resolves.toMatchObject({ created: true });
  });
});

describe('sprites and the built-in library', () => {
  const spriteFile = async (dir: string, name = 's.json') => { const p = join(dir, name); await writeFile(p, serializeSprite(createSprite(4, 4))); return p; };
  const stored = (dir: string, sub: string) => readdirSync(join(dir, sub));

  test('every built-in link description fits the 1000-character limit', () => {
    const kw = JSON.parse(readFileSync(join(builtinKeywordsDir, 'keywords.json'), 'utf8')) as { links: { keyword: string; description: string }[] };
    for (const l of kw.links) expect(l.description.length, l.keyword).toBeLessThanOrEqual(1000);
  });

  test('a sprite is validated, copied unchanged under a generated name, kept on update, replaced and removed', async () => {
    const { dir, kw } = await lib();
    const src = await spriteFile(dir);
    const r = await kw.link('slime', 'green blob', undefined, src);
    expect(r.spritePath).toMatch(/sprites[\\/][0-9a-f-]{36}\.json$/);
    expect(await readFile(r.spritePath!, 'utf8')).toBe(await readFile(src, 'utf8'));
    expect((await kw.link('slime', 'green blob 2')).spritePath).toBe(r.spritePath); // kept
    const second = await kw.link('slime', 'x', undefined, await spriteFile(dir, 't.json'));
    expect(second.spritePath).not.toBe(r.spritePath);
    expect(existsSync(r.spritePath!)).toBe(false);
    expect((await kw.list('slime')).links[0].spritePath).toBe(second.spritePath);
    expect(await kw.unlink('slime')).toEqual({ removed: true, builtin: false });
    expect(stored(dir, 'sprites')).toEqual([]);
  });

  test('bad sprites are refused and nothing is written', async () => {
    const { dir, kw } = await lib();
    const txt = join(dir, 'a.txt'), bad = join(dir, 'bad.json'), big = join(dir, 'big.json');
    await writeFile(txt, 'x');
    await writeFile(bad, '{ nope');
    await writeFile(big, Buffer.alloc(10 * 1024 * 1024 + 1));
    const cases: [string, RegExp][] = [
      ['s.json', /sprite path must be absolute/], [txt, /sprite must be a \.json file written by save/],
      [join(dir, 'gone.json'), /is not a file/], [big, /sprite is larger than 10 MB/], [bad, /bad\.json: not a save file/],
    ];
    for (const [p, re] of cases) await expect(kw.link('a', 'd', undefined, p)).rejects.toThrow(re);
    expect(existsSync(join(dir, 'keywords.json'))).toBe(false);
    expect(existsSync(join(dir, 'sprites'))).toBe(false);
  });

  test('image and sprite together; a failed write removes both new copies', async () => {
    const { dir, kw } = await lib();
    const png = join(dir, 'p.png');
    await writeFile(png, Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(8)]));
    const r = await kw.link('both', 'd', png, await spriteFile(dir));
    expect(r.imagePath && r.spritePath).toBeTruthy();
    // a directory where keywords.json should be makes the write fail after the copies were made
    await rm(join(dir, 'keywords.json'));
    await mkdir(join(dir, 'keywords.json'));
    await expect(kw.link('c', 'd', png, await spriteFile(dir, 'u.json'))).rejects.toThrow();
    expect(stored(dir, 'images')).toHaveLength(1);
    expect(stored(dir, 'sprites')).toHaveLength(1);
  });

  test('a stored sprite name that escapes sprites/ makes the file invalid', async () => {
    const { dir, kw } = await lib();
    await writeFile(join(dir, 'keywords.json'), file([{ keyword: 'a', description: 'b', sprite: '../x.json' }]));
    expect((await kw.list()).note).toBeDefined();
  });

  const withSprite = async (b: string, keyword: string) => {
    const name = `00000000-0000-0000-0000-00000000000${keyword.length}.json`;
    await mkdir(join(b, 'sprites'), { recursive: true });
    await writeFile(join(b, 'sprites', name), serializeSprite(createSprite(2, 2)));
    return { keyword, description: `built-in ${keyword}`, sprite: name };
  };

  test('built-in links are listed with their own paths and marked; the user wins on the same keyword', async () => {
    const b = await tmp();
    const slime = await withSprite(b, 'slime'), hair = await withSprite(b, 'hair');
    await writeFile(join(b, 'keywords.json'), file([slime, hair]));
    const kw = new KeywordLibrary(await tmp(), b);
    let r = await kw.list();
    expect(r.total).toBe(2);
    expect(r.links[1]).toMatchObject({ keyword: 'slime', builtin: true, spritePath: join(b, 'sprites', slime.sprite) });
    await kw.link('hair', 'mine');
    r = await kw.list();
    expect(r.total).toBe(2);
    expect(r.links[0]).toEqual({ keyword: 'hair', description: 'mine' });
    expect(await kw.unlink('hair')).toEqual({ removed: true, builtin: true });
    expect((await kw.list('hair')).links[0].builtin).toBe(true);
    expect(await kw.unlink('slime')).toEqual({ removed: false, builtin: true });
    expect(readdirSync(b).sort()).toEqual(['keywords.json', 'sprites']); // never written to
  });

  test('built-in links do not count toward the 500 limit; a missing built-in folder is empty', async () => {
    const b = await tmp();
    await writeFile(join(b, 'keywords.json'), file(Array.from({ length: 500 }, (_, i) => ({ keyword: `b${i}`, description: 'd' }))));
    const dir = await tmp();
    await expect(new KeywordLibrary(dir, b).link('mine', 'd')).resolves.toMatchObject({ created: true });
    expect((await new KeywordLibrary(dir, join(dir, 'nope')).list()).total).toBe(1);
  });

  test('a corrupt built-in file is an error and is never renamed', async () => {
    const b = await tmp();
    await writeFile(join(b, 'keywords.json'), '{ not json');
    const kw = new KeywordLibrary(await tmp(), b);
    await expect(kw.list()).rejects.toThrow('built-in keyword library is invalid');
    await expect(kw.unlink('a')).rejects.toThrow('built-in keyword library is invalid');
    expect(readdirSync(b)).toEqual(['keywords.json']);
  });

  test('the shipped library is valid: sprites only, every sprite loads, none unreferenced', async () => {
    const { links } = await new KeywordLibrary(await tmp(), builtinKeywordsDir).list(undefined, { max: Infinity });
    for (const l of links) {
      expect(l.imagePath, l.keyword).toBeUndefined();
      if (/\((kit|ramps)\)$/.test(l.keyword)) continue; // text-only links
      expect(l.spritePath, l.keyword).toBeDefined();
      const s = deserializeSprite(await readFile(l.spritePath!, 'utf8'));
      if (/\b(Anchors|Pin):/.test(l.description)) continue; // kit sprites: own rules below
      // usable as a base: fits the editor, one layer and frame, a transparent background
      expect(Math.max(s.width, s.height), l.keyword).toBeLessThanOrEqual(256);
      expect([s.layers.length, s.frames.length], l.keyword).toEqual([1, 1]);
      expect(s.cels[0].image.pixels.includes(0), l.keyword).toBe(true);
      // the size the description promises is the real one
      expect(l.description.match(/(\d+)x(\d+) px/)?.slice(1).map(Number), l.keyword).toEqual([s.width, s.height]);
      // a single-figure base body has a solid torso: background removal once took a white tank top with it
      if (l.keyword.includes('(base)') && !/back view/.test(l.description)) {
        const cx = Math.floor(s.width / 2), px = s.cels[0].image.pixels;
        for (let y = Math.round(s.height * 0.45); y <= Math.round(s.height * 0.58); y++) expect(px[y * s.width + cx], `${l.keyword} torso at y ${y}`).not.toBe(0);
      }
    }
    const dir = join(builtinKeywordsDir, 'sprites');
    const used = new Set(links.map((l) => l.spritePath));
    for (const f of existsSync(dir) ? readdirSync(dir) : []) expect(used.has(join(dir, f)), f).toBe(true);
  });

  test('the shipped library keeps the size budget and the kit rules (design.md §12)', async () => {
    // size: everything under library/ at most 1 MiB, each sprite at most 32 KB
    let total = 0;
    for (const e of readdirSync(builtinKeywordsDir, { recursive: true, withFileTypes: true })) {
      if (!e.isFile()) continue;
      const size = (await readFile(join(e.parentPath, e.name))).length;
      total += size;
      if (e.parentPath.endsWith('sprites')) expect(size, e.name).toBeLessThanOrEqual(32 * 1024);
    }
    expect(total).toBeLessThanOrEqual(1024 * 1024);

    const { links } = await new KeywordLibrary(await tmp(), builtinKeywordsDir).list(undefined, { max: Infinity });
    const point = (s: string) => s.split(',').map(Number) as [number, number];
    // "chibi elf (ears)": family first; "elf (normal ears)": family in the brackets (requests never say "normal")
    const familyOf = (kw: string) => /\((normal) /.exec(kw)?.[1] ?? kw.split(' ')[0];
    const kits = await Promise.all(links.filter((l) => l.spritePath && /\b(Anchors|Pin):/.test(l.description)).map(async (l) => {
      const s = deserializeSprite(await readFile(l.spritePath!, 'utf8'));
      const anchors = Object.fromEntries([...(l.description.match(/Anchors:([^.]*)\./)?.[1] ?? '').matchAll(/([\w-]+) (-?\d+,-?\d+)/g)].map((m) => [m[1], point(m[2])]));
      const pin = l.description.match(/Pin: ([\w-]+) (-?\d+,-?\d+)\./);
      return { l, s, family: familyOf(l.keyword), base: /\((normal )?base\)$/.test(l.keyword), anchors, pin: pin && { anchor: pin[1], at: point(pin[2]) } };
    }));
    // so a description that stops parsing cannot make this test check nothing
    expect(kits.length).toBeGreaterThanOrEqual(45);
    expect(kits.map((k) => k.l.keyword)).toEqual(expect.arrayContaining(['chibi girl (base)', 'chibi boy (base)', 'chibi muscular (base)', 'chibi heavy (base)', 'chibi long (hair)',
      'chibi short (hair)', 'chibi elf (ears)', 'chibi cat (ears)', 'chibi glasses (round)',
      'woman (normal base)', 'man (normal base)', 'tall (normal base)', 'muscular (normal base)', 'heavy (normal base)', 'long hair (normal hair)', 'elf (normal ears)', 'sword (normal held)']));
    expect(new Set(kits.map((k) => k.family))).toEqual(new Set(['chibi', 'normal']));
    for (const k of kits) {
      if (k.base) expect(k.s.layers.map((x) => x.name), k.l.keyword).toEqual(['body']); // paste_sprite's below target
      if (k.base) { // front-view bases are mirror-symmetric about the canvas centre, and hand-l mirrors hand-r
        const p = k.s.cels[0].image.pixels, W = k.s.width;
        const off = [...p.keys()].filter((i) => p[i] !== p[i - (i % W) + W - 1 - (i % W)]).length;
        expect(off, `${k.l.keyword} is not symmetric`).toBe(0);
        expect(k.anchors['hand-l'], k.l.keyword).toEqual([W - 1 - k.anchors['hand-r'][0], k.anchors['hand-r'][1]]);
      }
      expect(k.s.palette.colors, k.l.keyword).toEqual(kits[0].s.palette.colors); // one library palette
      expect(k.s.palette.colors, k.l.keyword).toHaveLength(32);
      expect(k.s.layers.length, k.l.keyword).toBeLessThanOrEqual(2);
      if (k.s.layers.length === 2) expect(k.s.layers.map((x) => x.name), k.l.keyword).toEqual(['back', 'front']);
      expect(k.l.description, k.l.keyword).toMatch(new RegExp(`\\b${k.s.width}x${k.s.height} px`));
    }
    for (const family of new Set(kits.map((k) => k.family))) {
      const bases = kits.filter((k) => k.family === family && k.base);
      expect(bases.length, family).toBeGreaterThanOrEqual(4);
      expect(links.filter((l) => familyOf(l.keyword) === family).length, family).toBeLessThanOrEqual(50);
      for (const b of bases) {
        expect([b.s.width, b.s.height, b.anchors.head], b.l.keyword).toEqual([bases[0].s.width, bases[0].s.height, bases[0].anchors.head]);
      }
      for (const p of kits.filter((k) => k.family === family && !k.base)) {
        expect(p.l.description.length, p.l.keyword).toBeLessThanOrEqual(300);
        expect(p.pin, `${p.l.keyword} needs "Pin: <anchor> X,Y."`).toBeTruthy();
        for (const b of bases) {
          const a = b.anchors[p.pin!.anchor];
          expect(a, `${p.l.keyword}: ${b.l.keyword} has no ${p.pin!.anchor} anchor`).toBeDefined();
          const x = a[0] - p.pin!.at[0], y = a[1] - p.pin!.at[1];
          expect(x < b.s.width && y < b.s.height && x + p.s.width > 0 && y + p.s.height > 0, `${p.l.keyword} on ${b.l.keyword}`).toBe(true);
        }
      }
    }
  });

  test('typical requests find the right shipped sprite', async () => {
    const find = async (q: string) => (await new KeywordLibrary(await tmp(), builtinKeywordsDir).list(q)).links.map((l) => l.keyword);
    const girl = await find('chibi girl');
    expect(girl).toEqual(expect.arrayContaining(['chibi (turnaround)', 'chibi girl (base)']));
    expect(girl.filter((k) => k.endsWith('(chibi girl hairstyle)')).length).toBeGreaterThanOrEqual(10);
    expect(girl.some((k) => k.includes('boy'))).toBe(false);
    expect((await find('chibi boy hairstyle')).length).toBeGreaterThanOrEqual(10);
    expect(await find('a chibi nurse girl')).toEqual(['chibi (kit)', 'chibi (turnaround)', 'chibi girl (base)']);
    expect(await find('chibi girl with twin tails and a red dress')).toEqual(['chibi (kit)', 'chibi (turnaround)', 'chibi girl (base)', 'chibi twin tails (hair)', 'twin tails (chibi girl hairstyle)']);
    expect(await find('chibi boy with an afro')).toEqual(['afro (chibi boy hairstyle)', 'chibi (kit)', 'chibi (turnaround)', 'chibi afro (hair)', 'chibi boy (base)']);
    // the kit requests of ROADMAP Phase 3
    expect(await find('chibi muscular demon boy with ram horns, a tail and a sword, green skin')).toEqual(expect.arrayContaining(
      ['chibi (kit)', 'chibi muscular (base)', 'chibi boy (base)', 'chibi demon (horns)', 'chibi ram (horns)', 'chibi demon (tail)', 'chibi sword (held)']));
    expect(await find('chibi heavy cat girl with a witch hat and a shoulder bag')).toEqual(expect.arrayContaining(
      ['chibi heavy (base)', 'chibi cat (ears)', 'chibi cat (tail)', 'chibi witch hat (hat)', 'chibi shoulder bag (bag)']));
    // the kit request of ROADMAP Phase 2: base, kit, the parts it names
    expect(await find('chibi elf girl with long silver hair, round glasses, dark skin, in a school uniform')).toEqual(expect.arrayContaining(
      ['chibi (kit)', 'chibi girl (base)', 'chibi long (hair)', 'chibi elf (ears)', 'chibi glasses (round)']));
    expect(await find('skin')).toEqual(['skin (ramps)']);
    expect(await find('chibi knight boy')).toContain('chibi boy (base)');
    expect(await find('chibi')).toEqual(expect.arrayContaining(['chibi (turnaround)', 'chibi boy (base)', 'chibi girl (base)']));
    expect(await find('humanoid turnaround')).toEqual(['humanoid (turnaround)']);
    // the normal family (ROADMAP Phase 4): found without the word "normal"; list_keywords("normal") is its catalogue
    expect(await find('a tall elf ranger woman with a bow')).toEqual(expect.arrayContaining(['tall (normal base)', 'woman (normal base)', 'elf (normal ears)']));
    expect(await find('a muscular demon man with a sword')).toEqual(expect.arrayContaining(['muscular (normal base)', 'man (normal base)', 'demon (normal horns)', 'sword (normal held)']));
    expect(await find('chibi elf girl')).not.toContain('woman (normal base)');
    expect((await find('normal')).length).toBeGreaterThanOrEqual(16);
    expect(await find('skeleton enemy')).toContain('skeleton');
    expect(await find('a goblin archer')).toContain('goblin');
    expect(await find('green slime')).toContain('slime');
    expect(await find('bat')).toEqual(['bat', 'chibi bat (wings)']);
    expect(await find('human')).toEqual([]); // whole words only
  });
});

describe('Library tab methods (decision 27)', () => {
  const sprite = serializeSprite(createSprite(4, 4));
  const builtin = async () => {
    const b = await tmp(), name = '00000000-0000-0000-0000-000000000001.json';
    await mkdir(join(b, 'sprites'));
    await writeFile(join(b, 'sprites', name), sprite);
    await writeFile(join(b, 'keywords.json'), file([{ keyword: 'slime', description: 'built in', sprite: name }]));
    return b;
  };

  test('link takes sprite text, checked like a file; files returns it', async () => {
    const { kw } = await lib();
    const r = await kw.link('cat', 'grey cat', undefined, { text: sprite });
    expect(await readFile(r.spritePath!, 'utf8')).toBe(sprite);
    expect(await kw.files('CAT')).toMatchObject({ keyword: 'cat', sprite });
    await expect(kw.link('bad', 'd', undefined, { text: '{}' })).rejects.toThrow(/^sprite: /);
    await expect(kw.files('nope')).rejects.toThrow('no saved keyword "nope"');
    expect((await kw.list()).links.map((l) => l.keyword)).toEqual(['cat']);
  });

  test('setEnabled hides a link (user or built-in) from list unless withDisabled; rename and unlink keep it tidy', async () => {
    const kw = new KeywordLibrary(await tmp(), await builtin());
    await kw.link('cat', 'grey cat');
    await kw.setEnabled('slime', false);
    await kw.setEnabled('CAT', false);
    expect((await kw.list()).links).toEqual([]);
    expect((await kw.list(undefined, { withDisabled: true })).links.map((l) => [l.keyword, l.disabled])).toEqual([['cat', true], ['slime', true]]);
    await kw.rename('cat', 'kitten');
    expect((await kw.list(undefined, { withDisabled: true })).links.find((l) => l.keyword === 'kitten')?.disabled).toBe(true);
    await kw.setEnabled('kitten', true);
    expect((await kw.list()).links.map((l) => l.keyword)).toEqual(['kitten']);
    await kw.setEnabled('kitten', false);
    await kw.unlink('kitten');
    await kw.link('kitten', 'again');
    expect((await kw.list()).links.map((l) => l.keyword)).toEqual(['kitten']); // a re-add starts on
    await expect(kw.setEnabled('nope', false)).rejects.toThrow('no saved keyword "nope"');
    // a new link over a disabled built-in starts on
    await kw.link('slime', 'my slime');
    expect((await kw.list('slime')).links.map((l) => [l.keyword, l.builtin])).toEqual([['slime', undefined]]);
  });

  test('a malformed disabled list is ignored, never a reason to set the library aside', async () => {
    const { dir, kw } = await lib();
    await writeFile(join(dir, 'keywords.json'), JSON.stringify({ format: 'ahpixeleditor-keywords', version: 1, links: [{ keyword: 'a', description: 'b' }, { keyword: 'c', description: 'd' }], disabled: [1, 'c'] }));
    const r = await kw.list();
    expect(r.note).toBeUndefined();
    expect(r.links.map((l) => l.keyword)).toEqual(['a']);
  });

  test('list: mine leaves out built-in links; max lifts the 50 cap', async () => {
    const dir = await tmp(), kw = new KeywordLibrary(dir, await builtin());
    for (let i = 0; i < 55; i++) await kw.link(`k${i}`, 'd');
    expect((await kw.list()).links).toHaveLength(50);
    expect((await kw.list(undefined, { max: Infinity })).links).toHaveLength(56);
    const mine = await kw.list(undefined, { mine: true, max: Infinity });
    expect(mine.total).toBe(55);
    expect(mine.links.some((l) => l.builtin)).toBe(false);
  });

  test('rename keeps the files; built-in, unknown and taken keywords are refused', async () => {
    const dir = await tmp(), kw = new KeywordLibrary(dir, await builtin());
    const { spritePath } = await kw.link('cat', 'grey cat', undefined, { text: sprite });
    await kw.link('dog', 'brown dog');
    expect(await kw.rename('cat', '  Kitty ')).toEqual({ keyword: 'kitty' });
    const l = (await kw.list('kitty')).links[0];
    expect(l).toMatchObject({ keyword: 'kitty', description: 'grey cat', spritePath });
    await expect(kw.rename('slime', 'x')).rejects.toThrow('"slime" is built in and cannot be renamed');
    await expect(kw.rename('nope', 'x')).rejects.toThrow('no saved keyword "nope"');
    await expect(kw.rename('kitty', 'dog')).rejects.toThrow('"dog" is already saved');
    await expect(kw.rename('kitty', ' ')).rejects.toThrow(/keyword must be/);
    expect(await kw.files('slime')).toMatchObject({ sprite }); // built-in files are readable
    await kw.rename('dog', 'slime'); // hides the built-in one, like link
    expect((await kw.list('slime')).links).toEqual([{ keyword: 'slime', description: 'brown dog' }]);
  });
});
