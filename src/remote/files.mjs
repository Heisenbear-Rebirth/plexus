// The files of this computer, for a paired device. It can look into folders,
// fetch files and bring new ones, as the user of this computer could, with
// these limits:
//   - Nothing that is there is ever replaced, changed or deleted.
//   - Plexus's own data stays closed: with its keys, a device that is removed
//     later could still pass for a paired one.
//   - Only the drives of this computer. An address of a network share would make
//     Windows sign in to whatever computer the device names.
//   - Nothing can be put where Windows starts programs by itself.
// What arrives is checked as a whole before it gets its name.
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, mkdir, open, readdir, realpath, rename, stat, statfs, unlink, utimes } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename, dirname, join, parse, resolve } from 'node:path';

/** As much as fits one encrypted frame next to its number. */
export const PART = 64000;
const PAGE = 500, TREE = 20_000, KEEP_MS = 15 * 60_000, IDLE_MS = 15_000, UPLOADS = 8, UNFINISHED = /\.plexus-part$/i;
const SAY = { ENOENT: '找不到这个文件或文件夹。', EACCES: 'Windows 不允许访问这里。', EPERM: 'Windows 不允许访问这里。', EBUSY: '文件正被其他程序占用。', ENOSPC: '电脑上的空间不够。', ENOTDIR: '这不是文件夹。', EROFS: '这个磁盘不能写入。' };
const said = async work => { try { return await work(); } catch (error) { throw SAY[error?.code] ? new Error(SAY[error.code]) : error; } };
const count = (value, most = Number.MAX_SAFE_INTEGER) => { if (!Number.isSafeInteger(value) || value < 0 || value > most) throw new Error('这个操作无效。'); return value; };
const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' });

/** A name that Windows can keep, as close to the given one as possible. */
export function safeName(name) {
  if (typeof name !== 'string') throw new Error('文件名无效。');
  let text = name.normalize('NFC').replace(/[\u0000-\u001f\u007f<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '').trimStart();
  if (/^(con|prn|aux|nul|conin\$|conout\$|com[\d¹²³]|lpt[\d¹²³])(\.|$)/i.test(text)) text = '_' + text;
  if (!text) text = '未命名';
  const { name: stem, ext } = parse(text); return text.length > 200 ? stem.slice(0, 200 - Math.min(ext.length, 20)) + ext.slice(0, 20) : text;
}
/** A full path on a drive of this computer. */
export function localPath(path) {
  if (typeof path !== 'string' || path.length > 4000 || /[\u0000-\u001f<>"|?*]/.test(path) || !/^[a-z]:[\\/]/i.test(path) || path.indexOf(':', 2) !== -1) throw new Error('路径无效。');
  return resolve(path);
}
const within = (path, folder) => { const a = path.toLowerCase(), b = folder.toLowerCase().replace(/\\+$/, ''); return a === b || a.startsWith(b + '\\'); };

// Where the user keeps things; they may have been moved, for example to OneDrive.
const FOLDERS = [['桌面', 'Desktop'], ['下载', '{374DE290-123F-4565-9164-39C4925E467B}'], ['文档', 'Personal'], ['图片', 'My Pictures'], ['视频', 'My Video'], ['音乐', 'My Music']];
function readFolders() {
  return new Promise(done => execFile(join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'reg.exe'), ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\User Shell Folders'], { windowsHide: true, encoding: 'buffer', timeout: 5000 }, (error, out) => {
    // In the language of the system; only a path with other letters than ASCII needs it.
    let text = ''; if (!error) { text = out.toString('utf8'); if (text.includes('\ufffd')) try { text = new TextDecoder('gbk').decode(out); } catch { /* then without them */ } }
    const value = key => { const line = text.split(/\r?\n/).find(l => l.trim().toLowerCase().startsWith(key.toLowerCase() + ' ')), found = line && /REG_(?:EXPAND_)?SZ\s+(.+)$/.exec(line)?.[1].trim(); return found?.replace(/%([^%]+)%/g, (all, name) => process.env[name] ?? all); };
    done(FOLDERS.map(([name, key]) => ({ name, path: value(key) ?? (key === '{374DE290-123F-4565-9164-39C4925E467B}' ? join(homedir(), 'Downloads') : null) })).filter(f => f.path && /^[a-z]:\\/i.test(f.path)));
  }));
}
async function readDrives() {
  const soon = work => Promise.race([work.catch(() => null), new Promise(done => setTimeout(done, 1500, null).unref())]); // A share that is out of reach keeps one waiting.
  const found = await Promise.all(Array.from({ length: 26 }, (_, i) => String.fromCharCode(65 + i)).map(async letter => { const s = await soon(statfs(letter + ':\\')); return s && { name: letter + ':', path: letter + ':\\', free: s.bavail * s.bsize, size: s.blocks * s.bsize }; }));
  return found.filter(Boolean);
}

export class Files {
  // `closed` are folders that no device gets to see; `projects()` the folders of the sessions;
  // `parts` keeps the names of unfinished files, so that none stays behind after a crash.
  constructor({ closed = [], projects = () => [], parts = { get: () => [], set() {} }, onFile = () => {}, folders = readFolders, drives = readDrives, starts = [process.env.APPDATA, process.env.ProgramData].filter(Boolean).map(p => join(p, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')), now = Date.now }) {
    Object.assign(this, { closed, projects, parts, onFile, folders, drives, starts, now }); this.uploads = new Map(); this.reading = new Map();
    const behind = parts.get().filter(f => typeof f === 'string' && UNFINISHED.test(f)); if (behind.length) void Promise.all(behind.map(f => unlink(f).catch(() => {}))).then(() => this.#note());
  }
  #note() { this.parts.set([...this.uploads.values()].map(u => u.file)); }
  // Short names, links and other spellings of a closed folder end here too.
  async #real(path) {
    const wanted = localPath(path), closed = await Promise.all(this.closed.map(f => realpath(f).catch(() => resolve(f)))), check = at => { if (closed.some(own => within(at, own))) throw new Error('这里是 Plexus 自己的数据，不开放。'); return at; };
    check(wanted); return check(await said(() => realpath(wanted)));
  }
  async #file(path) { const real = await this.#real(path), s = await said(() => stat(real)); if (!s.isFile()) throw new Error('这不是普通文件。'); return { real, s }; }
  async #target(folder) {
    const real = await this.#real(folder); if (!(await said(() => stat(real))).isDirectory()) throw new Error(SAY.ENOTDIR);
    for (const start of this.starts) if (within(real, await realpath(start).catch(() => start))) throw new Error('这个文件夹里的程序会自动启动，不能从别的设备放东西进去。');
    return real;
  }

  async places() {
    this.known ??= await this.folders(); const seen = new Set(), there = [];
    for (const f of this.known) if (await stat(f.path).then(s => s.isDirectory(), () => false)) there.push(f);
    const projects = this.projects().filter(p => /^[a-z]:[\\/]/i.test(p) && !seen.has(resolve(p).toLowerCase()) && seen.add(resolve(p).toLowerCase())).slice(0, 12).map(p => ({ name: basename(resolve(p)) || resolve(p), path: resolve(p) }));
    return { places: there, projects, drives: await this.drives() };
  }
  /** One page of a folder: folders first, each by name. */
  async list({ path, from = 0, hidden = false }) {
    const real = await this.#real(path); count(from);
    const entries = (await said(() => readdir(real, { withFileTypes: true }))).filter(e => !UNFINISHED.test(e.name) && (hidden === true || !/^(\$|\.|~\$|desktop\.ini$|thumbs\.db$|ntuser\.)|^(System Volume Information|Recovery|PerfLogs|DumpStack\.log\.tmp|pagefile\.sys|hiberfil\.sys|swapfile\.sys)$/i.test(e.name)));
    const rows = await Promise.all(entries.map(async e => ({ name: e.name, dir: e.isDirectory() || (e.isSymbolicLink() && await stat(join(real, e.name)).then(s => s.isDirectory(), () => false)) })));
    rows.sort((a, b) => b.dir - a.dir || order.compare(a.name, b.name));
    const page = rows.slice(from, from + PAGE); await Promise.all(page.map(async r => { const s = await stat(join(real, r.name)).catch(() => null); if (s) { r.at = Math.round(s.mtimeMs); if (!r.dir) r.size = s.size; } else r.shut = true; }));
    const wanted = localPath(path), up = dirname(wanted); return { path: wanted, parent: up === wanted ? null : up, entries: page, total: rows.length };
  }
  /** Everything below a folder, to fetch it as a whole. Links are left out: they may lead anywhere, or in a circle. */
  async tree({ path }) {
    const root = await this.#real(path), files = [], folders = []; let size = 0; if (!(await said(() => stat(root))).isDirectory()) throw new Error(SAY.ENOTDIR);
    const closed = await Promise.all(this.closed.map(f => realpath(f).catch(() => resolve(f))));
    for (const queue = ['']; queue.length;) {
      const at = queue.shift(), here = join(root, at); if (closed.some(c => within(here, c))) continue;
      for (const e of await readdir(here, { withFileTypes: true }).catch(() => [])) {
        const name = at ? at + '/' + e.name : e.name; if (UNFINISHED.test(e.name)) continue;
        if (e.isDirectory()) { folders.push(name); queue.push(name); } else if (e.isFile()) { const s = await stat(join(root, name)).catch(() => null); if (s) { files.push({ name, size: s.size, at: Math.round(s.mtimeMs) }); size += s.size; } }
        if (files.length + folders.length > TREE) throw new Error(`这个文件夹里的东西太多（超过 ${TREE} 个），请分开传。`);
      }
    }
    return { files, folders, size };
  }
  async info({ path }) { const { real, s } = await this.#file(path); return { name: basename(real), size: s.size, at: Math.round(s.mtimeMs) }; }

  // ——— Fetching ———
  /** A part of a file, as it was when the device learned its size and time. */
  async read({ path, offset, size, at }, owner) {
    count(offset); const key = owner.id + '|' + path; let entry = this.reading.get(key);
    if (!entry) {
      const { real, s } = await this.#file(path); if (this.reading.size >= 64) throw new Error('同时传的文件太多，请稍后再试。');
      entry = this.reading.get(key) ?? { handle: said(() => open(real, 'r')), size: s.size, at: Math.round(s.mtimeMs), owner: owner.id, busy: 0 }; if (!this.reading.has(key)) { this.reading.set(key, entry); entry.handle.catch(() => this.reading.delete(key)); this.onFile('file-fetched', owner.id, real, s.size); }
    }
    clearTimeout(entry.timer); entry.busy++;
    try {
      if (size !== entry.size || at !== entry.at) throw new Error('文件刚刚有了变化，请重新传。');
      if (offset > entry.size) throw new Error('这个操作无效。');
      const handle = await entry.handle, data = Buffer.allocUnsafe(Math.min(PART, entry.size - offset)), { bytesRead } = await said(() => handle.read(data, 0, data.length, offset));
      if (bytesRead !== data.length) throw new Error('文件刚刚有了变化，请重新传。');
      return data;
    } finally { if (!--entry.busy) { entry.timer = setTimeout(() => this.#shut(key), IDLE_MS); entry.timer.unref?.(); } }
  }
  #shut(key) { const entry = this.reading.get(key); if (!entry) return; clearTimeout(entry.timer); this.reading.delete(key); entry.handle.then(h => h.close()).catch(() => {}); }
  /** What the whole file has to add up to. It also tells whether it changed meanwhile. */
  async sum({ path, size, at }, owner) {
    this.#shut(owner.id + '|' + path); const { real, s } = await this.#file(path); if (s.size !== size || Math.round(s.mtimeMs) !== at) throw new Error('文件在传的时候有了变化，请重新传。');
    const hash = createHash('sha256'); await said(async () => { for await (const part of createReadStream(real, { highWaterMark: 1024 * 1024 })) hash.update(part); }); return { sha256: hash.digest('hex') };
  }

  // ——— Bringing ———
  /** A folder of this name; another number in its name if there is one already, unless it may be `shared`. */
  async folder({ path, name, shared = false }) {
    const target = await this.#target(path), wanted = safeName(name);
    for (let n = 1; n < 1000; n++) {
      const own = n === 1 ? wanted : `${wanted} (${n})`;
      try { await mkdir(join(target, own)); return { path: join(target, own), name: own }; }
      catch (error) { if (error.code !== 'EEXIST') return said(() => { throw error; }); if (shared === true && (await lstat(join(target, own))).isDirectory()) return { path: join(target, own), name: own }; }
    }
    throw new Error('同名的文件夹太多。');
  }
  async begin({ path, name, size, at }, owner) {
    count(size); this.#tidy(); if ([...this.uploads.values()].filter(u => u.owner === owner.id).length >= UPLOADS) throw new Error('同时传的文件太多，请稍后再试。');
    const folder = await this.#target(path), s = await statfs(folder).catch(() => null); if (s && s.bavail * s.bsize < size + 50 * 1024 * 1024) throw new Error(SAY.ENOSPC);
    const upload = randomUUID(), file = join(folder, upload + '.plexus-part');
    this.uploads.set(upload, { owner: owner.id, folder, file, name: safeName(name), size, at: Number.isSafeInteger(at) && at > 0 ? at : null, done: 0, hash: createHash('sha256'), handle: await said(() => open(file, 'wx')), seen: this.now(), last: Promise.resolve() });
    this.#note(); return { upload };
  }
  #own(upload, owner) { const u = this.uploads.get(upload); if (!u || u.owner !== owner.id) throw new Error('这次传送已经结束，请重新传。'); u.seen = this.now(); return u; }
  /** Parts arrive in order; after a lost connection the device asks how far it got. */
  async write({ upload, offset, data }, owner) {
    const u = this.#own(upload, owner); if (!Buffer.isBuffer(data) || !data.length) throw new Error('这个操作无效。');
    const work = u.last.catch(() => {}).then(async () => {
      if (offset !== u.done || u.done + data.length > u.size) throw new Error('传送的顺序不对，请重新传。');
      const { bytesWritten } = await said(() => u.handle.write(data, 0, data.length, offset)); if (bytesWritten !== data.length) throw new Error(SAY.ENOSPC);
      u.hash.update(data); u.done += data.length; return { done: u.done };
    });
    u.last = work; return work;
  }
  async state({ upload }, owner) { const u = this.#own(upload, owner); await u.last.catch(() => {}); return { done: u.done }; }
  /** The file gets its name only if it is whole. A name that is taken stays with the file that has it. */
  async finish({ upload, sha256 }, owner) {
    const u = this.#own(upload, owner); await u.last.catch(() => {});
    try {
      if (u.done !== u.size || u.hash.digest('hex') !== sha256) throw new Error('传来的文件不完整，没有保存。请重新传。');
      await said(() => u.handle.sync()); await u.handle.close(); u.handle = null; if (u.at) await utimes(u.file, new Date(u.at), new Date(u.at)).catch(() => {});
      const { name: stem, ext } = parse(u.name);
      for (let n = 1; n < 1000; n++) {
        const name = n === 1 ? u.name : `${stem} (${n})${ext}`, path = join(u.folder, name);
        let mark; try { mark = await open(path, 'wx'); } catch (error) { if (error.code === 'EEXIST' || (error.code === 'EPERM' && await lstat(path).catch(() => null))) continue; await said(() => { throw error; }); }
        await mark.close(); // The name is ours now; renaming puts the whole file there in one step.
        for (let again = 0; ; again++) try { await rename(u.file, path); break; } catch (error) { if (again < 20 && ['EPERM', 'EACCES', 'EBUSY'].includes(error.code)) { await new Promise(done => setTimeout(done, 100)); continue; } await unlink(path).catch(() => {}); await said(() => { throw error; }); }
        this.uploads.delete(upload); this.#note(); this.onFile('file-brought', owner.id, path, u.size); return { name, path, size: u.size };
      }
      throw new Error('同名的文件太多。');
    } catch (error) { await this.#drop(upload); throw error; }
  }
  async #drop(upload) { const u = this.uploads.get(upload); if (!u) return; this.uploads.delete(upload); this.#note(); await u.last.catch(() => {}); await u.handle?.close().catch(() => {}); await unlink(u.file).catch(() => {}); }
  async cancel({ upload }, owner) { this.#own(upload, owner); await this.#drop(upload); return {}; }
  #tidy() { for (const [id, u] of this.uploads) if (this.now() - u.seen > KEEP_MS) void this.#drop(id); }

  /** The device's connection is over. What it was bringing waits a while, for it to come back. */
  left(owner) { for (const [key, entry] of this.reading) if (entry.owner === owner.id) this.#shut(key); this.clock ??= setInterval(() => { this.#tidy(); if (!this.uploads.size) { clearInterval(this.clock); this.clock = null; } }, 60_000); this.clock.unref?.(); }
  /** The device is no longer paired. */
  async removed(owner) { for (const [key, entry] of this.reading) if (entry.owner === owner) this.#shut(key); await Promise.all([...this.uploads].filter(([, u]) => u.owner === owner).map(([id]) => this.#drop(id))); }
  async close() { clearInterval(this.clock); for (const key of [...this.reading.keys()]) this.#shut(key); await Promise.all([...this.uploads.keys()].map(id => this.#drop(id))); }
}
