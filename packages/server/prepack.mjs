// Copies what the published package needs from the rest of the repo (run by npm pack/publish).
import { cpSync, existsSync, rmSync } from 'node:fs';

const editor = new URL('../editor/dist/', import.meta.url);
if (!existsSync(new URL('index.html', editor))) throw new Error('build the editor first: npm run build');
rmSync(new URL('editor/', import.meta.url), { recursive: true, force: true });
cpSync(editor, new URL('editor/', import.meta.url), { recursive: true });
for (const f of ['LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md']) {
  cpSync(new URL(`../../${f}`, import.meta.url), new URL(f, import.meta.url));
}
