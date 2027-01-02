// The programs in front of the user and in the tray, for a paired phone and for
// the settings: what runs, closing windows the normal way, and which tray
// programs are to end before the computer goes off. Nothing is forced, nothing
// is started. A phone answers with the numbers that it was given here, so it
// cannot name anything else.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { basename, join } from 'node:path';
import { windowsOf } from './session-waker.mjs';

const KEY = 'shutdown-tray', KEEP_MS = 10 * 60_000;
const own = entry => /^(plexus|electron)$/i.test(entry.program);
const powershell = (script, args) => new Promise((done, failed) => execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
  ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script, ...args], { windowsHide: true, encoding: 'utf8', timeout: 60_000, maxBuffer: 32 * 1024 * 1024 }, (error, out) => {
    try { if (error) throw error; done(JSON.parse(out)); } catch { failed(new Error('没能读取电脑上的程序。')); }
  }));

export class Programs {
  // `sessions()` lists what is open in VS Code: { id, name, cwd, busy }.
  constructor({ root, store, sessions = () => [], run = args => powershell(join(root, 'scripts', 'programs.ps1'), args), now = Date.now }) { Object.assign(this, { store, sessions, run, now }); this.given = new Map(); }
  #give(entry) {
    for (const [id, old] of this.given) if (this.now() - old.at > KEEP_MS) this.given.delete(id);
    const same = [...this.given].find(([, old]) => old.window === entry.window && old.process === entry.process && old.started === entry.started), id = same?.[0] ?? randomUUID();
    this.given.set(id, { ...entry, at: this.now() }); return id;
  }
  /** Files of the tray programs that end before the computer goes off. */
  first() { const saved = this.store.getSetting(KEY); return Array.isArray(saved?.files) ? saved.files : []; }
  // The sessions in this window, which end with it.
  #inside(w, sessions) {
    if (!/^code( - insiders)?$/i.test(w.program)) return [];
    return sessions.filter(s => windowsOf({ windows: [{ id: 0, title: w.title }], folders: sessions.map(b => basename(b.cwd)) }, s.cwd).length);
  }
  /** `known`: the keys of pictures that the phone already has. */
  async list({ icons = false, known = [] } = {}) {
    const found = await this.run(icons ? ['-Icons'] : []), sessions = this.sessions(), first = new Set(this.first().map(f => f.toLowerCase())), pictures = {}, have = new Set(Array.isArray(known) ? known.slice(0, 500) : []);
    const icon = file => { const data = found.icons?.[file]; if (!data) return null; const key = createHash('sha256').update(data).digest('base64url').slice(0, 16); if (!have.has(key)) pictures[key] = data; return key; };
    return {
      windows: found.windows.filter(w => !own(w)).map(w => ({ id: this.#give(w), program: w.program, name: w.name, title: w.title.replace(/[\u200b-\u200f\u2060]/g, ''), icon: icon(w.file), sessions: this.#inside(w, sessions).map(({ id, name, busy }) => ({ id, name, busy })) })),
      tray: found.tray.filter(t => !own(t)).map(t => ({ id: this.#give(t), name: t.name, icon: icon(t.file), first: first.has(t.file.toLowerCase()), open: t.open === true })), icons: pictures,
    };
  }
  /** Closes windows and ends tray programs; what becomes of each: closed, open or system. */
  async close({ ids, despite = false }) {
    if (!Array.isArray(ids) || !ids.length || ids.length > 100) throw new Error('没有选择要关闭的程序。');
    const chosen = ids.map(id => { const entry = this.given.get(id); if (!entry || this.now() - entry.at > KEEP_MS) throw new Error('列表已经过时，请刷新后再选。'); return [id, entry]; }), sessions = this.sessions();
    const working = [...new Set(chosen.flatMap(([, e]) => e.window ? this.#inside(e, sessions).filter(s => s.busy).map(s => s.name) : []))];
    if (working.length && despite !== true) throw new Error(`这些会话还没有结束：${working.join('、')}。`);
    const key = e => (e.window ? e.window + ':' : '') + e.process + ':' + e.started, list = window => chosen.filter(([, e]) => Boolean(e.window) === window).map(([, e]) => key(e)).join('|');
    const states = await this.run([...(list(true) ? ['-Close', list(true)] : []), ...(list(false) ? ['-Quit', list(false)] : [])]);
    return { results: chosen.map(([id, e]) => ({ id, name: e.title || e.name, state: states[key(e)] ?? 'open' })) };
  }
  /** Whether a tray program ends before the computer goes off; otherwise Windows does it. */
  choose({ id, on }) {
    const entry = this.given.get(id); if (!entry || entry.window || !entry.file || typeof on !== 'boolean') throw new Error('列表已经过时，请刷新后再选。');
    const files = this.first().filter(f => f.toLowerCase() !== entry.file.toLowerCase()); if (on) files.push(entry.file);
    this.store.setSetting(KEY, { files: files.slice(-50) }); return { first: on };
  }
}
