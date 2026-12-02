import { deserializeSprite, type ClientMsg, type Cmd, type LibraryMsg, type ServerMsg } from '@ahpixeleditor/core';
import { normalizeKeyword, type KeywordLibrary } from './keywords.js';
import type { Session } from './session.js';

export const isLibraryMsg = (m: ClientMsg): m is LibraryMsg => typeof m?.type === 'string' && m.type.startsWith('library.');

/** Runs one Library tab request (design.md decision 27): the keyword library on disk, never the session. Throws on bad input. */
export async function handleLibrary(keywords: KeywordLibrary, msg: LibraryMsg): Promise<ServerMsg> {
  const str = (v: unknown, name: string) => { if (typeof v !== 'string') throw new Error(`${msg.type} needs ${name}`); return v; };
  switch (msg.type) {
    case 'library.list': break;
    case 'library.get': {
      const f = await keywords.files(str(msg.keyword, 'keyword'));
      return { type: 'library.item', keyword: f.keyword, sprite: f.sprite, image: f.image && `data:image/${f.imageType};base64,${f.image.toString('base64')}` };
    }
    case 'library.link':
      await keywords.link(str(msg.keyword, 'keyword'), str(msg.description, 'description'), undefined, msg.sprite === undefined ? undefined : { text: str(msg.sprite, 'sprite') });
      break;
    case 'library.rename': await keywords.rename(str(msg.keyword, 'keyword'), str(msg.to, 'to')); break;
    case 'library.unlink': {
      const r = await keywords.unlink(str(msg.keyword, 'keyword')), kw = normalizeKeyword(msg.keyword);
      if (!r.removed) throw new Error(r.builtin ? `"${kw}" is built in and cannot be removed` : `no saved keyword "${kw}"`);
      break;
    }
    case 'library.enable':
      if (typeof msg.enabled !== 'boolean') throw new Error('library.enable needs enabled');
      await keywords.setEnabled(str(msg.keyword, 'keyword'), msg.enabled);
      break;
    default: throw new Error(`unknown message type ${JSON.stringify((msg as { type?: unknown }).type)}`);
  }
  const { links } = await keywords.list(undefined, { max: Infinity, withDisabled: true });
  return {
    type: 'library',
    entries: links.map((l) => ({ keyword: l.keyword, description: l.description, sprite: !!l.spritePath, image: !!l.imagePath,
      ...(l.builtin && { builtin: true as const }), ...(l.disabled && { disabled: true as const }) })),
  };
}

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
    default: throw new Error(`unknown message type ${JSON.stringify((msg as { type?: unknown })?.type)}`);
  }
}
