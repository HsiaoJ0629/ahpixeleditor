import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Tests use core's source, so they need no build first.
  resolve: { alias: { '@ah-pixel-editor/core': fileURLToPath(new URL('packages/core/src/index.ts', import.meta.url)) } },
});
