#!/usr/bin/env node
// node remap-palette.mjs <in.json> <map.json> <out.json>
// map.json: { "map": { "<old index>": <slot>, ... }, "ramp": [slots dark to light] }  (both optional)
// Output uses the library palette (library-palette.json next to this file). Prints the full map used.
import { readFileSync, writeFileSync } from 'node:fs';
import { deserializeSprite, serializeSprite } from '@ahpixeleditor/core';
import { remapPalette } from './kit-lib.mjs';

const [inp, mapFile, out] = process.argv.slice(2);
if (!out) { console.error('usage: remap-palette.mjs <in.json> <map.json> <out.json>'); process.exit(1); }
const palette = JSON.parse(readFileSync(new URL('./library-palette.json', import.meta.url), 'utf8')).colors;
const opts = JSON.parse(readFileSync(mapFile, 'utf8'));
const r = remapPalette(deserializeSprite(readFileSync(inp, 'utf8')), palette, opts);
writeFileSync(out, serializeSprite(r.sprite));
console.log(JSON.stringify(r.map));
