#!/usr/bin/env node
// node import-generated.mjs <generated.png> <base.json> <out.json> <atX,atY> [pad]
// A masked repaint of the base (drawn x8 at atX,atY on flat green) back to art pixels on the base's canvas,
// grown by pad. Aligned to the base; own palette (remap-palette.mjs next).
import { readFileSync, writeFileSync } from 'node:fs';
import { deserializeSprite, serializeSprite } from '@ahpixeleditor/core';
import { PNG } from 'pngjs';
import { importGenerated } from './kit-lib.mjs';

const [png, baseFile, out, at, pad = '0'] = process.argv.slice(2);
if (!at) { console.error('usage: import-generated.mjs <generated.png> <base.json> <out.json> <atX,atY> [pad]'); process.exit(1); }
const img = PNG.sync.read(readFileSync(png));
const r = importGenerated(img, deserializeSprite(readFileSync(baseFile, 'utf8')), { at: at.split(',').map(Number), pad: Number(pad) });
writeFileSync(out, serializeSprite(r.sprite));
console.log(`${r.sprite.width}x${r.sprite.height} px, ${r.sprite.palette.colors.length} colours, shift ${r.dx},${r.dy}`);
