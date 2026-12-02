import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { ClientMsg, ServerMsg } from '@ahpixeleditor/core';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { KeywordLibrary } from './keywords.js';
import { handleLibrary, handleMessage, isLibraryMsg } from './messages.js';
import type { Session } from './session.js';

// MCP App (design.md section 10). Written by hand so the published package needs no ext-apps dependency.
const URI = 'ui://ahpixeleditor/editor';
const MIME = 'text/html;profile=mcp-app';

/** The built editor as one HTML file: scripts and stylesheets inlined, app mode switched on. */
export async function editorHtml(editorDir: string): Promise<string> {
  const file = (name: string) => readFile(join(editorDir, name), 'utf8');
  let html = await file('index.html');
  html = html.replace(/<noscript>[\s\S]*?<\/noscript>/g, '');
  for (const m of html.matchAll(/<link\b[^>]*\brel="stylesheet"[^>]*>/g)) {
    const css = await file(/\bhref="([^"]+)"/.exec(m[0])![1]);
    html = html.replace(m[0], () => `<style>${css}</style>`);
  }
  for (const m of html.matchAll(/<script\b([^>]*)\ssrc="([^"]+)"([^>]*)><\/script>/g)) {
    const js = (await file(m[2])).replace(/<\/script/gi, '<\\/script');
    html = html.replace(m[0], () => `<script${m[1]}${m[3]}>${js}</script>`);
  }
  return html.replace('<head>', '<head><script>window.ahpixeleditorApp = true</script>');
}

/**
 * Registers the app tools and resource switched off; call the returned function once the client has
 * declared MCP Apps support. Capabilities cannot be added after connect, so they are enabled, not added.
 * Disabled tools are neither listed nor callable, so clients without MCP Apps never see editor_sync. With
 * MCP Apps on, the server cannot tell an app call from a model call: it relies on the host hiding
 * app-only tools (visibility ['app']) from the model.
 */
export function addApp(server: McpServer, session: Session, editorDir: string, keywords: KeywordLibrary): () => void {
  const open = server.registerTool('open_editor', {
    description: 'Show the pixel editor in the conversation (Claude Desktop). It changes nothing; the editor is also at http://localhost:7777.',
    _meta: { ui: { resourceUri: URI }, 'ui/resourceUri': URI },
  }, () => ({ content: [{ type: 'text', text: 'The editor is shown in the conversation; it is also at http://localhost:7777' }] }));

  const sync = server.registerTool('editor_sync', {
    description: 'Used by the embedded editor only.',
    inputSchema: { since: z.number().int().min(-1), msgs: z.array(z.record(z.string(), z.unknown())).max(100) },
    _meta: { ui: { visibility: ['app'] } },
  }, async ({ since, msgs }) => {
    const out: ServerMsg[] = [];
    const holder = {}; // polls are not connections, so no user lock (design.md section 10)
    for (const m of msgs as unknown as ClientMsg[]) {
      try {
        if (m?.type === 'lock' || m?.type === 'unlock') throw new Error('the embedded editor does not use the lock');
        if (isLibraryMsg(m)) out.push(await handleLibrary(keywords, m));
        else handleMessage(session, holder, m, (r) => out.push(r));
      } catch (e) {
        out.push({ type: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    }
    out.push(...(session.messagesSince(since) ?? [{ type: 'snapshot', state: session.state() } as ServerMsg]));
    out.push({ type: 'selection', rect: session.selection });
    return { content: [{ type: 'text', text: 'ok' }], structuredContent: { msgs: out } };
  });

  const res = server.registerResource('editor', URI, { mimeType: MIME }, async (uri) => (
    { contents: [{ uri: uri.href, mimeType: MIME, text: await editorHtml(editorDir) }] }));

  for (const r of [open, sync, res]) r.disable();
  return () => { for (const r of [open, sync, res]) r.enable(); };
}
