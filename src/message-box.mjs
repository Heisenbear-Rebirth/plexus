// What is in the message boxes of the Claude panels, and has not been sent. It
// is kept here, so that it is there again after a window was closed, and is the
// same on a phone and a Mac that look at the session.
//
// The panel's side is a small plugin (plugins/message-box) that waits here for
// something to do. It is asked to look when VS Code writes down its own state,
// which it does half a second after the last key: nobody is asked while nothing
// is typed. Whoever wrote last is right; if two wrote at the same time, both
// texts stay, one under the other.
import { watch } from 'node:fs';
import { readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { containsDirectory } from './directory-service.mjs';

const LONGEST = 100_000, KEEP_MS = 30 * 86_400_000, WAIT_MS = 4 * 60_000, GONE_MS = 30_000;
const SESSION = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EDITORS = ['Code', 'Code - Insiders', 'VSCodium', 'Cursor', 'Windsurf'];

/** Both texts, unless one of them already holds the other. */
export const together = (a, b) => a.includes(b) ? a : b.includes(a) ? b : a.replace(/\s+$/, '') + '\n\n' + b;

/** Tells in which folder an editor has just written down its state, or null if that cannot be told. */
export function watchEditors(changed, { base = process.env.APPDATA, names = EDITORS } = {}) {
  const watchers = [], folders = new Map(), soon = new Map(); let closed = false;
  const folderOf = async (root, name) => {
    if (!folders.has(name)) try { const { folder } = JSON.parse(await readFile(join(root, name, 'workspace.json'), 'utf8')); folders.set(name, folder?.startsWith('file:') ? fileURLToPath(folder.replace(/^file:\/\/\/([a-z])%3A/i, 'file:///$1:')) : null); } catch { return null; }
    return folders.get(name);
  };
  if (base) for (const name of names) {
    const root = join(base, name, 'User', 'workspaceStorage');
    void stat(root).then(() => {
      if (closed) return;
      const watcher = watch(root, { recursive: true }, (_, file) => {
        const own = /^([^\\/]+)[\\/]state\.vscdb/.exec(file ?? '')?.[1]; if (!own || soon.has(own)) return;
        soon.set(own, setTimeout(async () => { soon.delete(own); const folder = await folderOf(root, own); if (!closed) changed(folder); }, 150));
      });
      watcher.on('error', () => watcher.close()); watchers.push(watcher);
    }, () => {});
  }
  return () => { closed = true; for (const w of watchers) w.close(); for (const t of soon.values()) clearTimeout(t); };
}

export class MessageBoxes {
  // `onChange(session, draft, from)`: `from` is the device that wrote, or null for the panel.
  constructor({ store, onChange = () => {}, enabled = async () => true, watchEditors: look = watchEditors, now = Date.now }) {
    Object.assign(this, { store, onChange, enabled, look, now }); this.panels = new Map(); this.revisions = new Map(); this.count = now();
    store.sql('CREATE TABLE IF NOT EXISTS drafts (session TEXT PRIMARY KEY, cwd TEXT NOT NULL, text TEXT NOT NULL, fresh INTEGER NOT NULL, at INTEGER NOT NULL) WITHOUT ROWID').run();
    store.sql('DELETE FROM drafts WHERE at<?').run(now() - KEEP_MS);
  }
  #row(session) { return this.store.sql('SELECT * FROM drafts WHERE session=?').get(session); }
  /** What has been written in this session and not sent. */
  read(session) { return { text: this.#row(session)?.text ?? '', revision: this.#revision(session) }; }
  #revision(session) { let r = this.revisions.get(session); if (!r) this.revisions.set(session, r = ++this.count); return r; }
  #keep(session, text, from, { cwd, fresh } = {}) {
    const old = this.#row(session); if ((old?.text ?? '') === text) return;
    if (!text) this.store.sql('DELETE FROM drafts WHERE session=?').run(session);
    else this.store.sql('INSERT INTO drafts(session,cwd,text,fresh,at) VALUES(?,?,?,?,?) ON CONFLICT(session) DO UPDATE SET text=excluded.text, fresh=excluded.fresh, at=excluded.at').run(session, old?.cwd ?? cwd ?? '', text, fresh ?? old?.fresh ?? 0, this.now());
    this.revisions.set(session, ++this.count); this.onChange(session, this.read(session), from);
  }

  // ——— The panel ———
  /** Answers when there is something for the panel to do, or after a while. `gone` is called when it hangs up. */
  async attend(report, { onGone } = {}) {
    const { session, cwd, hello, fresh, box, there, filled } = report ?? {};
    if (!SESSION.test(session || '') || typeof cwd !== 'string' || (box !== undefined && typeof box !== 'string')) throw new Error('这个请求无效。');
    if (!await this.enabled()) { this.panels.get(session)?.answer?.({ do: 'wait' }); await new Promise(done => setTimeout(done, WAIT_MS).unref?.()); return { do: 'wait' }; } // Switched off: it asks again once in a while.
    let panel = this.panels.get(session);
    if (!panel || hello) { panel?.answer?.({ do: 'wait' }); panel = { session, cwd, fresh: fresh === true, base: null, look: true }; this.panels.set(session, panel); this.stop ??= this.look(folder => this.#wrote(folder)); }
    panel.seen = this.now(); panel.cwd = cwd; if (fresh !== undefined) panel.fresh = fresh === true;
    if (box !== undefined) this.#told(panel, { box, there: there === true, filled });
    const order = this.#order(panel); if (order) return order;
    return new Promise(done => {
      panel.answer?.({ do: 'wait' });
      const end = answer => { clearTimeout(timer); if (panel.answer === end) panel.answer = null; panel.seen = this.now(); done(answer); }, timer = setTimeout(() => end({ do: 'wait' }), WAIT_MS); timer.unref?.();
      panel.answer = end; onGone?.(() => { if (panel.answer !== end) return; end({ do: 'wait' }); if (this.panels.get(session) === panel) this.#leave(panel); });
    });
  }
  #leave(panel) { this.panels.delete(panel.session); if (!this.panels.size) { this.stop?.(); this.stop = null; } }
  #wake(panel) { if (!panel.answer) return; const order = this.#order(panel); if (order) panel.answer(order); }
  #wrote(folder) { for (const panel of this.panels.values()) if (!folder || containsDirectory(panel.cwd, folder, true)) { panel.look = true; this.#wake(panel); } }
  /** Somebody elsewhere looks at the session: then the newest is wanted. */
  refresh(session) { const panel = this.panels.get(session); if (panel) { panel.look = true; this.#wake(panel); } }

  // The unsent beginning of a conversation that was never started, for the next new one in the same folder.
  #orphan(panel) {
    if (!panel.fresh) return null; const held = new Set([...this.panels.values()].filter(p => p !== panel && this.now() - p.seen < GONE_MS).flatMap(p => [p.session, p.takes]));
    return this.store.sql('SELECT * FROM drafts WHERE fresh=1 AND session<>? ORDER BY at DESC').all(panel.session).find(r => !held.has(r.session) && containsDirectory(r.cwd, panel.cwd, false)) ?? null;
  }
  #order(panel) {
    if (panel.look) { panel.look = false; return { do: 'read' }; }
    if (panel.base === null) return null;
    const row = this.#row(panel.session), orphan = !row && !panel.base && !panel.asked ? this.#orphan(panel) : null, wanted = (orphan ?? row)?.text ?? ''; if (!orphan) panel.asked = true; // Only as it opens, not all of a sudden.
    if (wanted === panel.base || panel.tried === wanted) return null;
    if (orphan) panel.takes = orphan.session; panel.tried = wanted; return { do: 'fill', text: wanted, over: panel.base };
  }
  #told(panel, { box, there, filled }) {
    const kept = this.#row(panel.session)?.text ?? '', before = panel.base, own = { cwd: panel.cwd, fresh: panel.fresh ? 1 : 0 }, takes = panel.takes, tried = panel.tried; panel.tried = panel.takes = null;
    if (filled) {
      panel.base = box; panel.asked = true;
      // The beginning that this conversation has taken over is its own now.
      if (takes) { this.store.sql('DELETE FROM drafts WHERE session=?').run(takes); this.#keep(panel.session, box, null, own); }
      return;
    }
    // There was no box to put it in: it is tried again with the next sign of life.
    if (filled === false && !there && box === before) { panel.tried = tried; return; }
    if (box.length > LONGEST) return;
    panel.base = box; if (box) panel.asked = true; // Here something else has begun.
    // The first look. An empty box that had something in it has been emptied while Plexus was away.
    if (before === null) { if (box) this.#keep(panel.session, kept ? together(kept, box) : box, null, own); else if (there) this.#keep(panel.session, '', null, own); return; }
    if (box === before) return;
    if (!box && !there) { panel.base = before; return; } // The panel is gone, not what was in it.
    if (kept === before) this.#keep(panel.session, box, null, own); // Only here something was written.
    else if (box) this.#keep(panel.session, together(kept, box), null, own); // Elsewhere too.
  }

  // ——— Another device ———
  /** `revision` is what the device has last seen; if the text has changed since, both stay. */
  write(session, { text, revision }, from) {
    if (typeof text !== 'string' || text.length > LONGEST) throw new Error('文字太长，没有同步。');
    const now = this.read(session), panel = this.panels.get(session);
    this.#keep(session, now.revision === revision || !now.text ? text : text ? together(now.text, text) : now.text, from, { cwd: panel?.cwd, fresh: panel?.fresh ? 1 : 0 });
    if (panel) this.#wake(panel); return this.read(session);
  }
  /** The text went out as a message from another device. */
  sent(session, text) { if (this.read(session).text.trim() !== text.trim()) return; this.#keep(session, '', null); const panel = this.panels.get(session); if (panel) this.#wake(panel); }
  /** Switched off: nothing of it stays. */
  forget() { this.store.sql('DELETE FROM drafts').run(); }
  close() { this.stop?.(); this.stop = null; for (const panel of this.panels.values()) panel.answer?.({ do: 'wait' }); this.panels.clear(); }
}
