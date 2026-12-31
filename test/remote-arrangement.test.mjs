import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ManagementStore } from '../src/management-store.mjs';
import { ProjectGroups } from '../src/project-groups.mjs';
import { Arrangement } from '../src/remote/arrangement.mjs';
import { PhoneApi } from '../src/remote/phone-api.mjs';
import { createRemote } from '../src/remote/index.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`, now = () => new Date().toISOString(), days = n => new Date(Date.now() - n * 86400e3).toISOString();
const session = (client, n, cwd, extra = {}) => ({ client, id: client === 'opencode' ? 'ses_' + 'x'.repeat(10) + n : id(n), name: `${client} ${n}`, cwd, updatedAt: now(), ...extra });

async function setup(t) {
  await mkdir(join(root, '.plexus', 'test-tmp'), { recursive: true });
  const directory = await mkdtemp(join(root, '.plexus', 'test-tmp', 'arrange-')), store = await new ManagementStore(directory).init(); await store.acquireManager();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const known = [session('claude', 1, 'E:\\work\\app'), session('claude', 2, 'E:\\work\\app\\sub'), session('codex', 3, 'E:\\work\\site'), session('claude', 4, 'E:\\else', { updatedAt: days(90) })];
  const save = (s, runtime = {}) => store.saveSnapshot(s, { session: s, runtime, observedAt: now() });
  known.forEach(s => save(s)); store.saveDirectory({ path: 'E:\\work\\app', normalized: 'e:/work/app', label: 'E:\\work\\app' }); store.saveDirectory({ path: 'E:\\work', normalized: 'e:/work', label: 'Everything', recursive: true });
  return { directory, store, known, save, service: { publicCycle: c => c ?? null, sessions: async () => ({ sessions: known }), adapters: { claude: { find: async () => null } }, mailbox: { drain: async () => {} } } };
}
function phoneOf(api) {
  const inbox = []; let n = 0; const connection = api.connect({ device: { id: 'd', name: 'Pixel' }, send: m => inbox.push(m), close() {} });
  return { inbox, connection, ask: async (op, input = {}) => { const mine = ++n; connection.receive({ id: mine, op, ...input }); for (let i = 0; i < 400; i++) { const m = inbox.find(x => x.id === mine); if (m) return m; await new Promise(done => setTimeout(done, 5)); } throw new Error('no answer to ' + op); } };
}

test('a phone gets the directories and groups of the management page, without any path', async t => {
  const { store, known, save } = await setup(t), groups = new ProjectGroups(store), changes = [];
  const a = new Arrangement({ store, groups, claudeState: s => s.runtime?.connected ? 'idle' : 'offline', thresholds: () => ({ soft: 50, hard: 80 }), discover: async () => ({ sessions: known }), onChange: async (...c) => changes.push(c.slice(0, 1)) });
  const layout = a.layout(); assert.deepEqual(layout.directories.map(d => [d.name, d.members.length]), [['app', 1], ['Everything', 3]]); assert.ok(!JSON.stringify(layout).includes('E:'), 'no path leaves the computer');
  assert.deepEqual((await a.sessions()).map(s => s.name).sort(), ['claude 1', 'claude 2'], 'what an app without groups asks for: recent Claude sessions'); assert.equal((await a.sessions())[0].client, undefined);
  save(known[2], { connected: true, activity: 'running' }); save(known[0], { connected: true, activity: 'idle' });
  const all = await a.sessions({ all: true }), codex = all.find(s => s.client === 'codex'); assert.deepEqual([codex.id, codex.state, all.length], [`codex:${id(3)}`, 'working', 3]);
  await a.save({ name: ' 发布 ', members: [`claude:${id(4)}`, `codex:${id(3)}`] }, {}); const [group] = a.layout().groups;
  assert.deepEqual([group.name, group.revision, group.members.map(m => [m.name, m.client, m.folder])], ['发布', 1, [['claude 4', 'claude', 'else'], ['codex 3', 'codex', 'site']]]);
  assert.equal((await a.sessions({ all: true })).length, 4, 'an old session in a group is listed');
  await assert.rejects(a.save({ id: group.id, revision: 0, name: 'x', members: [] }, {}), /已在其他窗口更新/); await assert.rejects(a.save({ name: 'x', members: [`claude:${id(9)}`] }, {}), /不在目录列表/);
  await a.save({ name: '二', members: [] }, {}); const two = a.layout().groups.map(g => g.id); await a.reorder({ ids: [...two].reverse() }, {}); assert.deepEqual(a.layout().groups.map(g => g.name), ['二', '发布']);
  await assert.rejects(a.reorder({ ids: [two[0]] }, {}), /已在其他窗口更新/); await a.remove({ id: group.id, revision: 1 }, {}); assert.deepEqual(a.layout().groups.map(g => g.name), ['二']);
  assert.deepEqual(changes.flat(), ['group-saved', 'group-saved', 'groups-reordered', 'group-removed']);
});

test('groups changed on the phone or on the computer reach the other side', async t => {
  const { directory, store, known, service } = await setup(t), groups = new ProjectGroups(store), published = [];
  const remote = await createRemote({ root: directory, version: '1', store, service, monitor: {}, controller: {}, groups, publish: (event, data) => { published.push(event); if (event === 'groups') remote.changed(); } }), phone = phoneOf(remote.api);
  t.after(() => remote.close());
  assert.equal((await phone.ask('sessions', { differences: true, all: true })).result.sessions.length, 3); assert.deepEqual((await phone.ask('layout')).result.groups, []);
  const saved = (await phone.ask('group-save', { name: '手机建的', members: [`claude:${id(1)}`] })).result; assert.equal(saved.groups[0].name, '手机建的'); assert.deepEqual(published, ['groups']); published.length = 0;
  const changed = (await phone.ask('group-save', { group: saved.groups[0].id, revision: 1, name: '改了名', members: [] })).result; assert.deepEqual(changed.groups.map(g => [g.name, g.revision, g.members]), [['改了名', 2, []]]);
  await phone.connection.pushList(); assert.deepEqual(phone.inbox.filter(m => m.ev === 'layout'), [], 'the answer already said it');
  groups.save({ name: '电脑建的', members: [], expectedRevision: 0 }, known); await phone.connection.pushList(); assert.deepEqual(phone.inbox.filter(m => m.ev === 'layout').map(m => m.layout.groups.length), [2]);
  assert.deepEqual((await phone.ask('group-order', { ids: [...phone.inbox.at(-1).layout.groups].reverse().map(g => g.id) })).result.groups.map(g => g.name), ['电脑建的', '改了名']);
  assert.deepEqual((await phone.ask('group-remove', { group: saved.groups[0].id, revision: 2 })).result.groups.map(g => g.name), ['电脑建的']); assert.match((await phone.ask('group-save', { name: '', members: [] })).error, /1—80/); assert.match((await phone.ask('directory-add', { path: 'C:\\' })).error, /先更新/, 'a phone cannot add a directory');
  clearTimeout(remote.api.timer); remote.api.timer = null; await phone.ask('rest'); remote.changed(); assert.equal(remote.api.timer ?? null, null);
});

test('a phone can decide about a maintenance that stopped, only the one it was shown', async t => {
  const { directory, store, service, known } = await setup(t), done = [], cycle = { id: 'c1', state: 'needs_attention', previousState: 'restoring', reason: '目标轮次已结束，但系统未收到阶段回执' }; let active = cycle;
  store.activeCycle = s => s?.id === known[0].id ? active : null; store.getSnapshot({ client: 'claude', id: known[0].id });
  const controller = { act: async (...a) => { done.push(a); active = null; } }, remote = await createRemote({ root: directory, version: '1', store, service, monitor: {}, controller, publish() {}, options: { openLive: async () => ({ state: 'offline' }) } }), phone = phoneOf(remote.api);
  t.after(() => remote.close());
  const { status } = (await phone.ask('open', { session: known[0].id })).result; assert.deepEqual([status.cycle.waits, status.cycle.title, status.cycle.primary, status.cycle.more.map(c => c.action), status.cycle.index], [true, '维护需要确认', { action: 'retry', label: '继续恢复任务' }, ['cancel-release', 'cancel-hold'], 2]);
  assert.match((await phone.ask('maintenance', { session: known[0].id, cycle: 'c1', action: 'rm' })).error, /无效/); assert.match((await phone.ask('maintenance', { session: known[0].id, cycle: 'old', action: 'retry' })).error, /已经有了变化/);
  assert.match((await phone.ask('maintenance', { session: known[1].id, cycle: 'c1', action: 'retry' })).error, /先打开/); assert.deepEqual(done, []);
  assert.deepEqual((await phone.ask('maintenance', { session: known[0].id, cycle: 'c1', action: 'retry' })).result, {}); assert.deepEqual(done, [['c1', 'retry']]);
  remote.changed(); const next = (await phone.ask('open', { session: known[0].id })).result; assert.equal(next.status.cycle, null, 'worked out again after the change');
  assert.match((await phone.ask('held', { session: known[0].id, action: 'send', count: 1 })).error ?? '', /^$/); assert.match((await phone.ask('held', { session: known[0].id, action: 'discard', count: 2 })).error, /数量变了/);
  assert.match((await phone.ask('restart', { bootId: 'x', items: [], action: 'approve' })).error, /已过期/);
});
