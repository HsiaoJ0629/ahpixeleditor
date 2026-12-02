#!/usr/bin/env node
// Entry point. stdout carries MCP, so every log goes to stderr.
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { builtinKeywordsDir, defaultKeywordsDir, KeywordLibrary } from './keywords.js';
import { Session } from './session.js';
import { createMcpServer } from './tools.js';
import { startWeb } from './web.js';

const port = Number(process.env.AHPIXELEDITOR_PORT ?? 7777);
// Published package: editor/ sits next to dist/. In the repo: the editor package's build output.
const packaged = fileURLToPath(new URL('../editor/', import.meta.url));
const editorDir = existsSync(packaged) ? packaged : fileURLToPath(new URL('../../editor/dist/', import.meta.url));

const session = new Session();
const keywords = new KeywordLibrary(defaultKeywordsDir(), builtinKeywordsDir); // one library: the tools and the Library tab share its write queue
try {
  await startWeb(session, { port, editorDir, keywords });
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
await createMcpServer(session, editorDir, keywords).connect(new StdioServerTransport());
// The MCP client closing stdin means the session is over. Without this the HTTP server keeps the
// process (and port 7777) alive, e.g. when Windows kills a `cmd /c npx` wrapper but not its child.
for (const ev of ['end', 'close']) process.stdin.on(ev, () => process.exit(0));
console.error(`ahpixeleditor: MCP on stdio, editor at http://localhost:${port}`);
