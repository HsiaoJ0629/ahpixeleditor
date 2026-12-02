import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize, sep } from 'node:path';
import type { ClientMsg, ServerMsg } from '@ahpixeleditor/core';
import { WebSocketServer, type WebSocket } from 'ws';
import type { KeywordLibrary } from './keywords.js';
import { handleLibrary, handleMessage, isLibraryMsg } from './messages.js';
import type { Session } from './session.js';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
};

export interface WebOptions { port: number; host?: string; editorDir: string; keywords?: KeywordLibrary }

/**
 * HTTP (built editor) + WebSocket on one port, 127.0.0.1 only.
 * Rejects with "another session is already running" if the port is taken.
 */
export function startWeb(session: Session, { port, host = '127.0.0.1', editorDir, keywords }: WebOptions): Promise<Server> {
  const allowedOrigins = new Set([`http://localhost:${port}`, `http://127.0.0.1:${port}`]);
  const root = normalize(editorDir);

  // Any web page can send GETs here, so a bad request must never throw out of the handler.
  const http = createServer((req, res) => {
    serve(req.method, req.url).then(
      ({ status, type, body }) => res.writeHead(status, type ? { 'content-type': type } : {}).end(body),
      (e) => { console.error('http error:', e); res.writeHead(500).end(); },
    );
  });
  http.on('clientError', (_e, socket) => socket.destroy());

  async function serve(method = 'GET', url = '/'): Promise<{ status: number; type?: string; body?: Buffer | string }> {
    if (method !== 'GET' && method !== 'HEAD') return { status: 405 };
    let urlPath: string;
    try { urlPath = decodeURIComponent(new URL(url, 'http://x').pathname); } catch { return { status: 400 }; }
    let file = normalize(join(root, urlPath === '/' ? 'index.html' : urlPath));
    if (file !== root && !file.startsWith(root.endsWith(sep) ? root : root + sep)) return { status: 403 };
    let body: Buffer;
    try {
      body = await readFile(file);
    } catch {
      // Unknown paths without an extension fall back to index.html (client-side routes).
      const index = join(root, 'index.html');
      if (extname(file) && file !== index) return { status: 404, body: 'not found' };
      file = index;
      try { body = await readFile(file); } catch { return { status: 404, body: 'editor not built: run npm run build' }; }
    }
    return { status: 200, type: TYPES[extname(file)] ?? 'application/octet-stream', body };
  }

  const wss = new WebSocketServer({ noServer: true });
  const sockets = new Set<WebSocket>();
  const send = (ws: WebSocket, msg: ServerMsg) => ws.send(JSON.stringify(msg));

  http.on('upgrade', (req, socket, head) => {
    if (!allowedOrigins.has(req.headers.origin ?? '')) {
      socket.end('HTTP/1.1 403 Forbidden\r\n\r\n');
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws));
  });

  session.onMessage((msg) => { for (const ws of sockets) send(ws, msg); });

  wss.on('connection', (ws: WebSocket) => {
    sockets.add(ws);
    send(ws, { type: 'snapshot', state: session.state() });
    ws.on('close', () => { sockets.delete(ws); session.unlock(ws); });
    // Protocol errors (bad frames, oversize) would otherwise crash the process.
    ws.on('error', (e) => { console.error('ws error:', e.message); ws.terminate(); });
    const fail = (e: unknown) => send(ws, { type: 'error', message: e instanceof Error ? e.message : String(e) });
    ws.on('message', (data) => {
      try {
        const msg = JSON.parse(String(data)) as ClientMsg;
        if (isLibraryMsg(msg)) {
          if (!keywords) throw new Error('no keyword library');
          handleLibrary(keywords, msg).then((m) => send(ws, m)).catch(fail);
        } else handleMessage(session, ws, msg, (m) => send(ws, m));
      } catch (e) {
        fail(e);
      }
    });
  });

  return new Promise((resolve, reject) => {
    http.once('error', (e: NodeJS.ErrnoException) => {
      reject(e.code === 'EADDRINUSE'
        ? new Error(`port ${port} is in use: another session is already running`)
        : e);
    });
    http.listen(port, host, () => resolve(http));
  });
}
