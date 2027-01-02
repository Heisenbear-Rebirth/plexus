import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { createWaker, userEnvironment, windowsIn, windowsOf } from '../src/session-waker.mjs';

const id = '11111111-1111-4111-8111-111111111111';
const status = (windows, folders) => ['CPU %\tMem MB\t   PID\tProcess', ...windows.map(([n, title]) => `    0\t   276\t  59${n}\twindow [${n}] (${title})`), '    0\t   125\t  4512\tfile-watcher [1]', 'Workspace Stats: ',
  ...windows.map(([, title]) => `|  Window (${title})`), ...folders.map(f => `|    Folder (${f}): 12 files`)].join('\r\n');
// A computer with these projects, and a VS Code that answers with one report after the other.
async function computer(t, projects, recorded, reports) {
  const root = await mkdtemp(join(tmpdir(), 'waker-')); t.after(() => rm(root, { recursive: true, force: true }));
  for (const p of projects) await mkdir(join(root, p), { recursive: true });
  const stateFile = join(root, 'storage.json'), started = []; let at = 0;
  await writeFile(stateFile, JSON.stringify({ windowsState: { openedWindows: recorded.map(p => ({ folder: pathToFileURL(join(root, p)).href })) } }));
  const waker = createWaker({ code: async () => 'Code.exe', env: {}, stateFile, pollMs: 1, windowMs: 60, settleMs: 1, report: async () => reports[Math.min(at++, reports.length - 1)], start: (file, more) => started.push(more) });
  return { waker, started, root, session: p => ({ client: 'claude', id, cwd: join(root, p) }) };
}
const link = n => ['--open-url', '--', `vscode://anthropic.claude-code/open?session=${id}&windowId=${n}`];

test('a window is known by its project, not by a tab of the same name', () => {
  const seen = windowsIn(status([[1, 'Website - Cooperation - Visual Studio Code'], [2, '● main.ts - Website - Visual Studio Code'], [3, 'my - app - Visual Studio Code'], [4, 'a - Website - Work - Visual Studio Code'], [5, 'x - group (Workspace) - Visual Studio Code'], [6, 'Welcome - Visual Studio Code']], ['Cooperation', 'Website', 'my - app', 'inner']));
  assert.deepEqual([seen.windows.length, seen.folders.length], [6, 4]);
  const of = target => windowsOf(seen, target).map(w => w.id);
  assert.deepEqual([of('E:\\x\\Website'), of('E:\\x\\cooperation'), of('E:\\x\\my - app'), of('E:\\x\\group.code-workspace'), of('E:\\x\\group'), of('E:\\x\\Welcome')], [[2, 4], [1], [3], [5], [], [6]]);
});

test('a session is opened in the window of its project, whichever was last in front', async t => {
  const c = await computer(t, ['one', 'two'], ['one', 'two'], [status([[1, 'two - one - Visual Studio Code'], [7, 'two - Visual Studio Code']], ['one', 'two'])]);
  assert.deepEqual(await c.waker.wake(c.session('two')), { window: 7 }); assert.deepEqual(c.started, [link(7)]);
});

test('a project that is not open is opened first, also if another has its name or the titles are different', async t => {
  const c = await computer(t, ['one', 'two'], ['one'], [status([[1, 'one - Visual Studio Code']], ['one']), status([[1, 'one - Visual Studio Code'], [2, 'two - Visual Studio Code']], ['one', 'two'])]);
  await c.waker.wake(c.session('two')); assert.deepEqual(c.started, [[join(c.root, 'two')], link(2)]);
  const same = await computer(t, ['a/api', 'b/api'], ['a/api'], [status([[1, 'api - Visual Studio Code']], ['api']), status([[1, 'api - Visual Studio Code'], [4, 'api - Visual Studio Code']], ['api', 'api'])]);
  await same.waker.wake(same.session('b/api')); assert.deepEqual(same.started, [[join(same.root, 'b/api')], link(4)]);
  const own = await computer(t, ['one'], [], ['', status([[3, 'my title']], [])]);
  await own.waker.wake(own.session('one')); assert.deepEqual(own.started.at(-1), link(3));
});

test('nothing is opened in a window that may be the wrong one', async t => {
  const twice = await computer(t, ['a/api', 'b/api'], ['a/api', 'b/api'], [status([[1, 'api - Visual Studio Code'], [4, 'api - Visual Studio Code']], ['api', 'api'])]);
  await assert.rejects(twice.waker.wake(twice.session('b/api')), /同名项目/); assert.deepEqual(twice.started, []);
  const never = await computer(t, ['one', 'two'], ['one'], [status([[1, 'one - Visual Studio Code']], ['one'])]);
  await assert.rejects(never.waker.wake(never.session('two')), /没有打开这个项目/); assert.deepEqual(never.started, [[join(never.root, 'two')]]);
  await assert.rejects(never.waker.wake({ client: 'claude', id, cwd: join(never.root, 'gone') }), /项目文件夹/); await assert.rejects(never.waker.wake({ client: 'codex', id, cwd: never.root }), /只能打开 Claude/);
  await assert.rejects(never.waker.wake({ client: 'claude', id: id + '&x=1', cwd: never.root }), /只能打开 Claude/);
});

test('VS Code starts as if the user had opened it', () => {
  const env = userEnvironment({ Path: 'x', ELECTRON_RUN_AS_NODE: '1', VSCODE_PID: '2', CLAUDECODE: '1', PLEXUS_ROOT: 'y', NODE_OPTIONS: '--import=z', TEMP: 'service', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local' });
  assert.deepEqual(env, { Path: 'x', LOCALAPPDATA: 'C:\\Users\\a\\AppData\\Local', TEMP: join('C:\\Users\\a\\AppData\\Local', 'Temp'), TMP: join('C:\\Users\\a\\AppData\\Local', 'Temp') });
});
