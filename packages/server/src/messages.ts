import { deserializeSprite, type ClientMsg, type Cmd, type ServerMsg } from '@ahpixeleditor/core';
import { handleImport } from './import.js';
import type { Session } from './session.js';

/** Runs one editor request (WebSocket or editor_sync). Throws on bad input; `holder` owns the user lock. */
export function handleMessage(session: Session, holder: unknown, msg: ClientMsg, reply: (m: ServerMsg) => void): void {
  switch (msg?.type) {
    case 'tx.submit': {
      if (typeof msg.label !== 'string' || !Array.isArray(msg.cmds)) throw new Error('tx.submit needs label and cmds');
      // The server picks layer ids; never trust the editor's. Later commands in the same
      // transaction that name the client's id are pointed at the server's.
      const ids = new Map<string, string>();
      const cmds = msg.cmds.map((c: Cmd) => {
        if (c?.type === 'addLayer') {
          const id = session.newLayerId();
          ids.set(c.id, id);
          return { ...c, id };
        }
        return c && 'layerId' in c && ids.has(c.layerId) ? { ...c, layerId: ids.get(c.layerId)! } : c;
      });
      session.apply(msg.label, 'user', cmds);
      break;
    }
    case 'undo': session.undo(); break;
    case 'redo': session.redo(); break;
    case 'revert.lastAi': session.revertLastAi(); break;
    case 'lock': if (!session.lock(holder)) reply({ type: 'lock.denied' }); break;
    case 'unlock': session.unlock(holder); break;
    case 'select': session.setSelection(msg.rect ?? null); break;
    case 'load':
      if (typeof msg.text !== 'string') throw new Error('load needs the file text');
      session.replace(deserializeSprite(msg.text));
      break;
    case 'import': handleImport(session, msg); break;
    default: throw new Error(`unknown message type ${JSON.stringify((msg as { type?: unknown })?.type)}`);
  }
}
