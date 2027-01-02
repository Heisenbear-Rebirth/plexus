import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { readFile, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Shutdown, unfinished } from '../src/shutdown.mjs';
import { createShutdown } from '../desktop/shutdown.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
function setup({ saved = null, bootedAt = 1000 } = {}) {
  const kept = { shutdown: saved }, clock = { now: 1e9 }, samples = [], pending = []; let changes = 0;
  const make = (boot = bootedAt) => new Shutdown({ store: { getSetting: key => kept[key], setSetting: (key, value) => { kept[key] = structuredClone(value); } }, samples: () => samples, pending: () => pending, onChange: () => changes++, now: () => clock.now, bootedAt: boot });
  const at = (activity, n = 1, more = {}) => ({ session: { client: 'claude', id: 's' + n, name: '会话 ' + n }, runtime: { connected: true, activity }, observedAt: new Date(clock.now).toISOString(), ...more });
  const s = make(); return { s, make, kept, clock, samples, pending, at, set: (...next) => { samples.length = 0; samples.push(...next); }, changes: () => changes,
    async pass(ms) { for (let left = ms; left > 0; left -= 5000) { clock.now += Math.min(5000, left); for (const x of samples) x.observedAt = new Date(clock.now).toISOString(); await s.desktop({}); s.look(); } } };
}

test('what is not finished: work, questions, maintenance, quota and what waits after a restart', () => {
  const { at, clock } = setup(), names = (samples, pending) => unfinished(samples, pending, clock.now).map(x => x.state);
  assert.deepEqual(names([at('running'), at('waiting_permission'), at('quota_limited'), at('idle', 1, { cycle: { state: 'compacting' } }), at('idle')]), ['running', 'attention', 'quota', 'maintaining']);
  assert.deepEqual(names([at('idle', 1, { runtime: { connected: true, activity: 'idle', backgroundTasks: 1, capabilities: {} } })]), ['running'], 'a background task is work');
  assert.deepEqual(names([at('idle', 1, { cycle: { state: 'user_intervened' } })]), [], 'maintenance that was interrupted is no work');
  assert.deepEqual(names([at('idle')], [{ status: 'pending', connected: true, session: { client: 'claude', id: 's1' } }]), ['attention']); assert.deepEqual(names([at('idle')], [{ status: 'pending', connected: false, session: { client: 'claude', id: 's1' } }]), []);
  assert.deepEqual(names([at('running', 1, { observedAt: new Date(clock.now - 5 * 60e3).toISOString() })]), ['unknown'], 'not heard of lately: better wait'); assert.deepEqual(names([at('running', 1, { observedAt: new Date(clock.now - 20 * 60e3).toISOString() })]), [], 'but not forever');
});

test('the switch waits for all work, counts down on the computer, and is used once', async () => {
  const x = setup(), { s } = x; assert.throws(() => s.perform({ action: 'after-work', enabled: true }), /桌面应用没有运行/);
  await s.desktop({}); x.set(x.at('running'), x.at('waiting_input', 2)); s.perform({ action: 'after-work', enabled: true });
  assert.deepEqual([s.status().busy.map(b => b.why), s.status().view.detail, x.kept.shutdown.afterWork], [['工作中', '等你处理'], '“会话 1”工作中，“会话 2”等你处理。', true]);
  await x.pass(600e3); assert.equal(s.phase, 'off'); x.set(x.at('idle'), x.at('idle', 2)); await x.pass(60e3); assert.match(s.status().view.detail, /没有任务在执行/); x.set(x.at('running')); await x.pass(60e3); x.set(x.at('idle')); await x.pass(115e3); assert.equal(s.phase, 'off', 'two quiet minutes in a row');
  await x.pass(15e3); assert.deepEqual([s.phase, s.source], ['opening', 'work']); await s.desktop({ shown: true }); assert.deepEqual([s.phase, s.status().left], ['asking', 60e3]);
  x.set(x.at('running')); await x.pass(5e3); assert.deepEqual([s.phase, s.afterWork], ['off', true], 'work has begun again: it waits on');
  x.set(x.at('idle')); await x.pass(130e3); await s.desktop({ shown: true }); await x.pass(55e3); assert.equal(s.phase, 'asking'); await x.pass(5e3); assert.equal(s.phase, 'closing');
  await s.desktop({ apps: [{ app: 'Code', state: 'closing' }, { app: 'notepad', name: '记事本', state: 'closing' }, { state: 'x' }] }); assert.deepEqual(s.status().apps, [{ name: 'VS Code', state: 'closing' }, { name: '记事本', state: 'closing' }]);
  assert.equal((await s.desktop({ closed: true })).go, true); assert.deepEqual([s.phase, s.afterWork, x.kept.shutdown.afterWork], ['leaving', false, false]); assert.throws(() => s.perform({ action: 'cancel' }), /来不及/);
});

test('refusing ends it, an app that stays open ends it, and so does a missing desktop app', async () => {
  const x = setup(), { s } = x; await s.desktop({}); const begin = async () => { s.perform({ action: 'now' }, 'phone'); await s.desktop({ shown: true }); };
  await begin(); assert.match(s.status().view.detail, /配对过的设备/); assert.throws(() => s.perform({ action: 'now' }), /已经在准备/); s.perform({ action: 'cancel' }); assert.deepEqual([s.phase, s.result], ['off', null]); await x.pass(120e3); assert.equal(s.phase, 'off');
  await begin(); s.perform({ action: 'go-now' }); assert.equal(s.phase, 'closing'); s.perform({ action: 'cancel' }); assert.equal((await s.desktop({ closed: true })).go, false, 'stopped at the last moment');
  s.perform({ action: 'after-work', enabled: true }); await begin(); s.perform({ action: 'go-now' }); await s.desktop({ blocked: ['Code', 'Cursor'] }); assert.deepEqual([s.phase, s.afterWork, s.status().view.title, s.result.text], ['off', false, '电脑没有关机', 'VS Code、Grok Build 没有退出，可能在等你保存文件或确认，所以没有关机。']);
  s.perform({ action: 'dismiss' }); assert.equal(s.result, null);
  s.perform({ action: 'now' }); x.clock.now += 30e3; s.look(); assert.match(s.result.text, /没能显示/, 'without the countdown on the screen nothing happens');
  await begin(); s.perform({ action: 'go-now' }); x.clock.now += 50e3; s.look(); assert.match(s.result.text, /没有回应/); await s.desktop({}); await begin(); s.perform({ action: 'go-now' }); await s.desktop({ closed: true }); for (let i = 0; i < 4; i++) { x.clock.now += 20e3; await s.desktop({}); s.look(); } assert.match(s.result.text, /没能退出/); x.clock.now += 50e3; assert.throws(() => s.perform({ action: 'now' }), /没有运行/); assert.throws(() => s.perform({ action: 'format' }), /不支持/);
});

test('the switch survives a restart of Plexus, but not one of the computer', async () => {
  const x = setup(); await x.s.desktop({}); x.s.perform({ action: 'after-work', enabled: true });
  assert.equal(x.make().afterWork, true); assert.equal(x.make(1000 + 30e3).afterWork, true, 'the clock may be set a little'); assert.equal(x.make(9e6).afterWork, false); assert.equal(x.kept.shutdown.afterWork, false);
});

test('the desktop app shows the countdown first, closes, and leaves only when told to go', async t => {
  const x = setup(), { s } = x, seen = []; let lines = null, finish = null, stopped = 0, go = true;
  const app = createShutdown({ call: async input => { const answer = await s.desktop(input, 50); if (input.closed) await new Promise(done => setTimeout(done, 40)); return answer; }, // The loop hears of 'leaving' first.
     popup: { show: async () => seen.push('show'), hide: () => seen.push('hide') }, leave: async () => { seen.push('leave'); if (!go) throw new Error('no'); },
    closeApps: onLine => { lines = onLine; return { done: new Promise(done => { finish = done; }), stop: () => { stopped++; finish(false); } }; } });
  t.after(() => { app.stop(); s.close(); });
  const until = async ok => { for (let i = 0; i < 400 && !ok(); i++) await new Promise(done => setTimeout(done, 5)); assert.ok(ok(), seen.join()); };
  app.start(); await until(() => s.available); s.perform({ action: 'now' }); await until(() => s.phase === 'asking'); assert.deepEqual(seen, ['show']);
  s.perform({ action: 'cancel' }); await until(() => seen.at(-1) === 'hide'); assert.equal(lines, null, 'nothing was closed');
  s.perform({ action: 'now' }); await until(() => s.phase === 'asking'); s.perform({ action: 'go-now' }); await until(() => lines); lines({ app: 'Code', state: 'closing' }); await until(() => s.apps.length); s.perform({ action: 'cancel' }); await until(() => stopped === 1); assert.ok(!seen.includes('leave'));
  lines = null; s.perform({ action: 'now' }); await until(() => s.phase === 'asking'); s.perform({ action: 'go-now' }); await until(() => lines); lines({ app: 'Code', state: 'open' }); finish(true); await until(() => s.result); assert.match(s.result.text, /VS Code 没有退出/); assert.equal(seen.at(-1), 'show', 'the reason stays on the screen'); s.perform({ action: 'dismiss' }); await until(() => seen.at(-1) === 'hide');
  lines = null; go = false; s.perform({ action: 'now' }); await until(() => s.phase === 'asking'); s.perform({ action: 'go-now' }); await until(() => lines); finish(true); await until(() => s.result); assert.match(s.result.text, /没有关机/, 'the last step could not start');
  lines = null; go = true; s.perform({ action: 'now' }); await until(() => s.phase === 'asking'); s.perform({ action: 'go-now' }); await until(() => lines); lines({ app: 'Code', state: 'closed' }); lines({ app: 'ChatGPT', state: 'background' }); finish(true); await until(() => seen.at(-1) === 'leave'); assert.equal(s.phase, 'leaving');
});

test('the last step waits for Plexus to go, outlives it, and turns the computer off without force', { skip: process.platform !== 'win32' }, async t => {
  const file = join(root, '.plexus', 'test-tmp', 'off-' + process.pid + '.txt'), script = join(root, 'scripts', 'finish-shutdown.mjs'); t.after(() => rm(file, { force: true }));
  // As the desktop app starts it: detached, by a process that ends right after.
  const starter = `const c = require('node:child_process').spawn(process.execPath, [${JSON.stringify(script)}, String(process.pid), ${JSON.stringify(file)}], { detached: true, stdio: 'ignore', windowsHide: true }); c.unref(); setTimeout(() => {}, 800);`;
  await new Promise(done => execFile(process.execPath, ['-e', starter], done)); let said = null;
  for (let i = 0; i < 100 && !said; i++) { await new Promise(done => setTimeout(done, 100)); said = await readFile(file, 'utf8').catch(() => null); }
  assert.equal(said, 'left 0, shutdown.exe answers 1116');
  const text = await readFile(script, 'utf8'); assert.match(text, /system\(\['\/s', '\/t', '0'\]\)/); assert.doesNotMatch(text + await readFile(join(root, 'scripts', 'close-apps.ps1'), 'utf8'), /'\/f'|Stop-Process|taskkill|TerminateProcess|\.Kill\(\)/i);
});
