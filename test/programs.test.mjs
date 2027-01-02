import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Programs } from '../src/programs.mjs';

const window = (n, title, program = 'Code') => ({ window: String(n), process: 10 + n, started: '5' + n, program, name: program === 'Code' ? 'Visual Studio Code' : program, file: `C:\\${program}.exe`, title });
const open = (name, cwd, busy = true) => ({ id: name, name, cwd, busy });
function computer(sessions = []) {
  const settings = new Map(), asked = [], windows = [window(1, '● a.ts - api - Visual Studio Code'), window(2, 'site - Visual Studio Code'), window(3, 'Let\u200bter', 'Writer'), window(4, 'Plexus', 'Plexus')];
  const tray = [{ process: 20, started: '9', program: 'Guard', name: '安全软件托盘程序', file: 'C:\\Guard.exe', open: false }, { process: 21, started: '8', program: 'Sync', name: 'Sync', file: 'C:\\Sync.exe', open: true }];
  let now = 0, states = {};
  const programs = new Programs({ root: '', now: () => now, sessions: () => sessions, store: { getSetting: k => settings.get(k) ?? null, setSetting: (k, v) => settings.set(k, v) },
    run: async args => { asked.push(args); return args.includes('-Close') || args.includes('-Quit') ? states : { windows, tray, icons: args.includes('-Icons') ? { 'C:\\Code.exe': 'Y29kZQ==', 'C:\\Writer.exe': 'dw==' } : {} }; } });
  return { programs, asked, settings, later: ms => { now += ms; }, answer: s => { states = s; } };
}

test('the windows and the tray are listed, Plexus itself is not, and a picture travels once', async () => {
  const c = computer([open('登录', 'E:\\x\\api'), open('闲着', 'E:\\x\\api', false), open('别处', 'E:\\x\\other')]), all = await c.programs.list({ icons: true });
  assert.deepEqual(all.windows.map(w => [w.name, w.title, w.sessions.map(s => s.name + (s.busy ? '…' : ''))]), [['Visual Studio Code', '● a.ts - api - Visual Studio Code', ['登录…', '闲着']], ['Visual Studio Code', 'site - Visual Studio Code', []], ['Writer', 'Letter', []]]);
  assert.deepEqual(all.tray.map(t => [t.name, t.first, t.open]), [['安全软件托盘程序', false, false], ['Sync', false, true]], 'one with a window open is in the tray all the same'); assert.equal(Object.keys(all.icons).length, 2);
  assert.ok(!JSON.stringify(all.windows).includes('C:\\'), 'no path leaves the computer');
  const again = await c.programs.list({ icons: true, known: Object.keys(all.icons) }); assert.deepEqual(again.icons, {}); assert.deepEqual(again.windows.map(w => w.id), all.windows.map(w => w.id), 'the same window keeps its number');
});

test('only what was listed can be closed, and a window with work in it only on purpose', async () => {
  const c = computer([open('登录', 'E:\\x\\api'), open('闲着', 'E:\\x\\site', false)]), { windows: [api, , letter], tray: [guard] } = await c.programs.list();
  await assert.rejects(c.programs.close({ ids: ['1:11:51'] }), /已经过时/); await assert.rejects(c.programs.close({ ids: [] }), /没有选择/); await assert.rejects(c.programs.close({}), /没有选择/);
  await assert.rejects(c.programs.close({ ids: [api.id, letter.id] }), /登录/); assert.equal(c.asked.length, 1, 'nothing was touched');
  c.answer({ '1:11:51': 'closed', '3:13:53': 'open', '20:9': 'open' });
  assert.deepEqual((await c.programs.close({ ids: [api.id, letter.id, guard.id], despite: true })).results.map(r => [r.name, r.state]), [['● a.ts - api - Visual Studio Code', 'closed'], ['Let\u200bter', 'open'], ['安全软件托盘程序', 'open']]);
  assert.deepEqual(c.asked.at(-1), ['-Close', '1:11:51|3:13:53', '-Quit', '20:9']);
  c.later(11 * 60_000); await assert.rejects(c.programs.close({ ids: [letter.id] }), /已经过时/);
});

test('the tray is left to Windows, except for what the user picks', async () => {
  const c = computer(), { tray: [guard, sync], windows: [api] } = await c.programs.list();
  assert.deepEqual(c.programs.first(), []); assert.deepEqual(c.programs.choose({ id: sync.id, on: true }), { first: true }); assert.deepEqual(c.programs.first(), ['C:\\Sync.exe']);
  assert.deepEqual((await c.programs.list()).tray.map(t => t.first), [false, true]); c.programs.choose({ id: sync.id, on: false }); assert.deepEqual(c.programs.first(), []);
  assert.throws(() => c.programs.choose({ id: api.id, on: true }), /过时/); assert.throws(() => c.programs.choose({ id: guard.id, on: 'yes' }), /过时/); assert.throws(() => c.programs.choose({ id: 'C:\\x.exe', on: true }), /过时/);
});

test('the scripts close as the close button does, and never by force', async () => {
  const [windows, close, list] = await Promise.all(['windows.cs', 'close-apps.ps1', 'programs.ps1'].map(f => readFile(new URL('../scripts/' + f, import.meta.url), 'utf8')));
  assert.match(windows, /0x0112, new IntPtr\(0xF060\)/); assert.match(windows, /RmShutdown\(session, 0,/);
  assert.doesNotMatch(windows + close + list, /Stop-Process|taskkill|TerminateProcess|\.Kill\(|CloseMainWindow/i);
});
