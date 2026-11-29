#!/usr/bin/env node
// Entry point. stdout carries MCP, so every log goes to stderr.
import { fileURLToPath } from 'node:url';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { Session } from './session.js';
import { createMcpServer } from './tools.js';
import { startWeb } from './web.js';

const port = Number(process.env.AH_PIXEL_PORT ?? 7777);
const editorDir = fileURLToPath(new URL('../../editor/dist/', import.meta.url));

const session = new Session();
try {
  await startWeb(session, { port, editorDir });
} catch (e) {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
}
await createMcpServer(session).connect(new StdioServerTransport());
console.error(`ah-pixel-editor: MCP on stdio, editor at http://localhost:${port}`);
