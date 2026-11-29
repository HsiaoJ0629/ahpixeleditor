// Removes the copies prepack.mjs made, so the repo's server keeps serving the live editor build.
import { rmSync } from 'node:fs';

for (const f of ['editor', 'LICENSE', 'README.md', 'THIRD_PARTY_NOTICES.md']) {
  rmSync(new URL(f, import.meta.url), { recursive: true, force: true });
}
