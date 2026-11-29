// Angular splits shared code into chunk-*.js. The MCP App inlines one script into one HTML file,
// where relative imports cannot load, so fold the chunks back into the main bundle.
import { readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const dist = new URL('./dist/', import.meta.url);
const main = /<script src="([^"]+)"/.exec(readFileSync(new URL('index.html', dist), 'utf8'))[1];
const { outputFiles } = await build({ entryPoints: [fileURLToPath(new URL(main, dist))], bundle: true, format: 'esm', write: false, outfile: 'out.js', legalComments: 'none', minify: true });
writeFileSync(new URL(main, dist), outputFiles[0].contents);
for (const f of readdirSync(dist)) if (/^chunk-.*\.js$/.test(f)) rmSync(new URL(f, dist));
const index = new URL('index.html', dist);
writeFileSync(index, readFileSync(index, 'utf8').replace(/<link rel="modulepreload"[^>]*>/g, ''));
