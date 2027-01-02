import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { MessageBoxes, together, watchEditors } from '../src/message-box.mjs';
import { ManagementStore } from '../src/management-store.mjs';
import { knowsMessageBox } from '../src/claude-wrapper-state.mjs';
import { PhoneApi } from '../src/remote/phone-api.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..'), id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`, tick = (ms = 5) => new Promise(done => setTimeout(done, ms)), work = 'E:\\work\\app';
async function setup(t, options = {}) {
  await mkdir(join(root, '.plexus', 'test-tmp'), { recursive: true }); const directory = await realpath(await mkdtemp(join(root, '.plexus', 'test-tmp', 'box-'))), store = await new ManagementStore(directory).init();
  const told = []; let wrote = null, watching = 0; const make = () => new MessageBoxes({ store, onChange: (...c) => told.push(c), watchEditors: changed => { watching++; wrote = changed; return () => { watching--; }; }, ...options });
  const s = { directory, store, told, boxes: make(), wrote: folder => wrote?.(folder), watching: () => watching, again() { s.boxes.close(); s.boxes = make(); } };
  t.after(async () => { s.boxes.close(); store.close(); await rm(directory, { recursive: true, force: true }); }); return s;
}
// A panel as the plugin plays it: `text` is what its box holds, null if it has none.
class Panel {
  constructor(s, session, { text = '', fresh = false, cwd = work } = {}) { Object.assign(this, { s, session, text, fresh, cwd, held: '', orders: [] }); this.run = this.loop(); }
  async loop() {
    for (let report = { hello: true }; !this.closed;) {
      const order = await this.s.boxes.attend({ session: this.session, cwd: this.cwd, hello: false, fresh: this.fresh, ...report }, { onGone: gone => { this.hangUp = gone; } }); if (this.closed) return; this.orders.push(order.do);
      if (order.do === 'read') { const there = this.text !== null && (this.text !== '' || this.held !== ''); if (this.text !== null) this.held = this.text; report = { box: this.text ?? '', there }; }
      else if (order.do === 'fill') { if (this.text === null) report = { box: order.over, there: false, filled: false }; else if (this.text !== order.over) report = { box: this.held = this.text, there: this.text !== '', filled: false }; else report = { box: this.held = this.text = order.text, there: true, filled: true }; }
      else report = {};
    }
  }
  async type(text) { this.text = text; this.s.wrote(this.cwd); await tick(); }
  async close() { this.closed = true; this.hangUp?.(); await tick(); }
}

test('what was written and not sent is there again when the conversation is opened again', async t => {
  const s = await setup(t), panel = new Panel(s, id(1)); await tick(); assert.equal(s.watching(), 1);
  await panel.type('一段很长的提示词'); assert.equal(s.boxes.read(id(1)).text, '一段很长的提示词'); await panel.close(); assert.equal(s.watching(), 0, 'nobody is watched without a panel'); s.again();
  const back = new Panel(s, id(1)); await tick(); assert.equal(back.text, '一段很长的提示词');
  await back.type(''); assert.equal(s.boxes.read(id(1)).text, '', 'sent, or cleared by the user'); await back.close(); const third = new Panel(s, id(1)); await tick(); assert.equal(third.text, '');
  assert.deepEqual(third.orders, ['read'], 'and then it is left alone'); await third.close();
});

test('a panel that closes does not take its text along, and a slow one gets it once it is there', async t => {
  const s = await setup(t), panel = new Panel(s, id(1)); await tick(); await panel.type('稿'); panel.text = null; s.wrote(work); await tick(); assert.equal(s.boxes.read(id(1)).text, '稿', 'no box is not an empty box'); await panel.close();
  const slow = new Panel(s, id(1), { text: null }); await tick(); assert.deepEqual(slow.orders, ['read', 'fill']); slow.text = ''; s.wrote('E:\\elsewhere'); await tick(); assert.equal(slow.text, '', 'not its folder'); s.wrote(null); await tick(); assert.equal(slow.text, '稿'); await slow.close();
  // Emptied while Plexus was away: it does not come back.
  const held = new Panel(s, id(1)); await tick(); assert.equal(held.text, '稿'); await held.close(); const same = new Panel(s, id(1)); same.held = '稿'; same.text = ''; await tick(); assert.deepEqual([same.text, s.boxes.read(id(1)).text], ['', '']); await same.close();
});

test('the beginning of a conversation that was never started goes to the next new one in that folder, once', async t => {
  const s = await setup(t), first = new Panel(s, id(1), { fresh: true }); await tick(); await first.type('新任务');
  const beside = new Panel(s, id(2), { fresh: true }); await tick(); assert.equal(beside.text, '', 'not while it is still open'); await beside.close(); await first.close();
  for (const other of [{ cwd: 'E:\\work\\other', fresh: true }, { fresh: false }]) { const p = new Panel(s, id(3), other); await tick(); assert.equal(p.text, ''); await p.close(); }
  const brief = new Panel(s, id(4), { text: null, fresh: true }); await tick(); await brief.close(); // Claude also starts for a moment without any panel.
  const next = new Panel(s, id(5), { fresh: true }), after = new Panel(s, id(6), { fresh: true }); await tick(); assert.deepEqual([next.text, after.text], ['新任务', '']); assert.equal(s.boxes.read(id(1)).text, ''); assert.equal(s.boxes.read(id(5)).text, '新任务');
  next.fresh = false; await next.type(''); await next.type('第二句'); await next.close(); await after.close(); const last = new Panel(s, id(7), { fresh: true }); await tick(); assert.equal(last.text, '', 'that conversation has begun, and can be opened itself'); await last.close();
});

test('a phone and the panel write in the same box, and nothing is lost when both do at once', async t => {
  const s = await setup(t), panel = new Panel(s, id(1)); await tick(); const write = (text, revision) => s.boxes.write(id(1), { text, revision }, 'phone');
  let now = write('从手机', s.boxes.read(id(1)).revision); await tick(); assert.equal(panel.text, '从手机'); assert.deepEqual(s.told.at(-1), [id(1), now, 'phone']);
  await panel.type('从手机，接着在电脑上写'); assert.equal(s.told.at(-1)[2], null); now = s.boxes.read(id(1)); assert.equal(now.text, '从手机，接着在电脑上写');
  now = write('改', now.revision); await tick(); assert.equal(panel.text, '改', 'the last one is right, also if it is shorter'); const count = panel.orders.length; await tick(30); assert.equal(panel.orders.length, count, 'nobody is asked while nothing happens');
  panel.text = '电脑上的字'; const both = write('手机上的字', now.revision); await tick(); assert.equal(s.boxes.read(id(1)).text, '手机上的字\n\n电脑上的字'); assert.equal(panel.text, '手机上的字\n\n电脑上的字');
  assert.equal(write('又一处', both.revision).text, '手机上的字\n\n电脑上的字\n\n又一处', 'the phone had not seen the newest'); await tick(); assert.equal(write('', 1).text, panel.text, 'an old phone cannot empty it');
  s.boxes.sent(id(1), '别的'); assert.ok(s.boxes.read(id(1)).text); s.boxes.sent(id(1), panel.text + '\n'); await tick(); assert.equal(panel.text, '', 'sent from the phone'); assert.throws(() => write('x'.repeat(100_001)), /太长/); await panel.close();
  write('没有打开时写的', s.boxes.read(id(1)).revision); const later = new Panel(s, id(1)); await tick(); assert.equal(later.text, '没有打开时写的'); await later.close();
});

test('texts are joined only if neither holds the other', () => { assert.equal(together('ab', 'abc'), 'abc'); assert.equal(together('abc', 'b'), 'abc'); assert.equal(together('a \n', 'c'), 'a\n\nc'); });

test('switched off, or after a month, nothing is kept; what is not a panel is refused', async t => {
  let now = Date.now(), on = true; const s = await setup(t, { now: () => now, enabled: async () => on }); s.boxes.write(id(1), { text: 'x' }, 'p'); now += 31 * 86_400_000; s.again(); assert.equal(s.boxes.read(id(1)).text, '');
  for (const bad of [undefined, {}, { session: 'x', cwd: work }, { session: id(1) }, { session: id(1), cwd: work, box: 3 }]) await assert.rejects(s.boxes.attend(bad), /无效/);
  s.boxes.write(id(1), { text: 'y' }, 'p'); s.boxes.forget(); assert.equal(s.boxes.read(id(1)).text, ''); on = false; const panel = new Panel(s, id(1), { text: '不该被读' }); await tick(20); assert.deepEqual([panel.orders, s.boxes.read(id(1)).text], [[], '']); panel.closed = true;
});

test('an editor that writes down its state is noticed, with its folder', async t => {
  const s = await setup(t), heard = [], storage = join(s.directory, 'Code', 'User', 'workspaceStorage'); await mkdir(join(storage, 'aa'), { recursive: true }); await mkdir(join(storage, 'bb')); await writeFile(join(storage, 'aa', 'workspace.json'), JSON.stringify({ folder: pathToFileURL('E:\\work\\我的 app').href.replace('E:', 'e%3A') }));
  const stop = watchEditors(folder => heard.push(folder), { base: s.directory, names: ['Code', 'None'] }); await tick(100); await writeFile(join(storage, 'aa', 'state.vscdb'), '1'); await writeFile(join(storage, 'aa', 'state.vscdb'), '2'); await writeFile(join(storage, 'aa', 'other'), ''); await tick(400); assert.deepEqual(heard.map(f => f?.toLowerCase()), ['e:\\work\\我的 app']);
  await writeFile(join(storage, 'bb', 'state.vscdb'), '1'); await tick(300); assert.deepEqual(heard[1], null); stop(); await writeFile(join(storage, 'aa', 'state.vscdb'), '3'); await tick(300); assert.equal(heard.length, 2);
});

test('only a Claude that has the message box is started with the plugin', async () => {
  for (const [path, knows] of [['c:\\x\\anthropic.claude-code-2.1.355-win32-x64\\claude.exe', true], ['/claude-code-2.2.0/claude', true], ['claude-code-3.0.1', true], ['anthropic.claude-code-2.1.354-x', false], ['claude-code-1.9.999', false], ['C:\\claude.exe', false], [undefined, false]]) assert.equal(knowsMessageBox(path), knows, path);
  const plugin = await readFile(join(root, 'plugins/message-box/hooks/register.ts'), 'utf8'); assert.deepEqual([...plugin.matchAll(/on\('([^']+)'/g)].map(m => m[1]), ['session.start'], 'it hears and changes no prompt, no tool and no answer'); assert.doesNotMatch(plugin, /\$\.(process|tool|model|agent|settings|config|command)\b/);
});

test('a phone gets what is written with the page, and hears of changes by others', async t => {
  const s = await setup(t), inbox = { a: [], b: [] }; const api = new PhoneApi({ sessions: async () => [{ id: id(1) }], open: () => ({ transcript: async () => null, statImpl: async () => 0, connect: async () => ({ state: 'offline' }), extra: () => ({}) }), boxes: s.boxes }); s.boxes.onChange = (...c) => api.draft(...c); t.after(() => api.close());
  const phone = name => { let n = 0; const c = api.connect({ device: { id: name, name }, send: m => inbox[name].push(m), close() {} }); return async (op, input) => { const mine = ++n; c.receive({ id: mine, op, ...input }); for (let i = 0; i < 200; i++) { const m = inbox[name].find(x => x.id === mine); if (m) return m; await tick(); } }; }, a = phone('a'), b = phone('b');
  assert.match((await a('draft', { session: id(1), text: 'x' })).error, /先打开/); const page = (await a('open', { session: id(1) })).result; assert.equal(page.draft.text, ''); await b('open', { session: id(1) });
  const { result } = await a('draft', { session: id(1), text: '你好', revision: page.draft.revision }); assert.equal(result.text, '你好'); assert.deepEqual(inbox.b.at(-1), { ev: 'draft', session: id(1), draft: result }); assert.ok(!inbox.a.some(m => m.ev === 'draft'), 'not to the one who wrote it');
});
