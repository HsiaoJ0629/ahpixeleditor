#!/usr/bin/env node
// node extract-part.mjs <base.json> <edited.json> <out.json> [anchor X,Y]
// The pixels of edited that differ from base become a part ("back" where the base is transparent, else
// "front"), cropped. With an anchor of the base (e.g. "head 36,6") it prints the Pin phrase for the description.
import { readFileSync, writeFileSync } from 'node:fs';
import { deserializeSprite, serializeSprite } from '@ahpixeleditor/core';
import { extractPart } from './kit-lib.mjs';

const [baseFile, editedFile, out, anchor, at] = process.argv.slice(2);
if (!out) { console.error('usage: extract-part.mjs <base.json> <edited.json> <out.json> [anchor X,Y]'); process.exit(1); }
const read = (f) => deserializeSprite(readFileSync(f, 'utf8'));
const r = extractPart(read(baseFile), read(editedFile));
writeFileSync(out, serializeSprite(r.sprite));
console.log(`${r.sprite.width}x${r.sprite.height} px, layers ${r.sprite.layers.map((l) => l.name).join('/')}, top-left on the base ${r.x},${r.y}`);
if (anchor && at) { const [ax, ay] = at.split(',').map(Number); console.log(`Pin: ${anchor} ${ax - r.x},${ay - r.y}.`); }
