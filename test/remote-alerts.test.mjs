import test from 'node:test';
import assert from 'node:assert/strict';
import { Alerts } from '../src/remote/alerts.mjs';
import { PhoneApi } from '../src/remote/phone-api.mjs';
import { RemoteHost } from '../src/remote/remote-host.mjs';

const at = Date.parse('2026-12-30T12:00:00Z');
const sample = (id, activity, { client = 'claude', backgroundTasks = 0, ...extra } = {}) => ({ observedAt: new Date(at).toISOString(), session: { client, id, name: 'S-' + id, address: `${client}:${id}`, live: true, updatedAt: new Date(at).toISOString() }, runtime: { connected: true, activity, backgroundTasks }, usage: {}, ...extra });
const message = (id, extra = {}) => ({ id, status: 'delivered', createdAt: new Date(at).toISOString(), from: { client: 'claude', name: 'A', address: 'claude:a' }, to: { client: 'codex', name: 'B', address: 'codex:b' }, ...extra });
function setup({ wanted = true } = {}) {
  const state = { samples: [], wanted, raised: [], closed: [], island: [], now: at, counted: true };
  const alerts = new Alerts({ samples: () => state.samples, wanted: () => state.wanted, backgroundWorking: async () => state.counted, onAlert: a => state.raised.push(a), onClosed: a => state.closed.push(a.address), onIsland: rows => state.island.push(rows.map(r => `${r.name} ${r.state} ${r.percent}`)), now: () => state.now });
  state.kinds = () => state.raised.splice(0).map(a => `${a.kind} ${a.name}`);
  return { state, alerts, show: async (...samples) => { state.samples = samples; await alerts.check(); return state.kinds(); } };
}

test('phones are told exactly when the island opens up', async () => {
  const { state, alerts, show } = setup();
  assert.deepEqual(await show(sample('a', 'running'), sample('b', 'idle')), [], 'the first look is where it starts from');
  assert.deepEqual(await show(sample('a', 'running'), sample('b', 'running')), [], 'starting to work opens nothing');
  assert.deepEqual(await show(sample('a', 'idle'), sample('b', 'waiting_permission')), ['attention S-b', 'done S-a']);
  assert.deepEqual(await show(sample('a', 'idle'), sample('b', 'waiting_permission')), [], 'once');
  assert.deepEqual(state.closed, []);
  assert.deepEqual(await show(sample('a', 'idle', { cycle: { state: 'handoff' } }), sample('b', 'running')), ['maintaining S-a']);
  assert.deepEqual(state.closed, ['claude:b'], 'an answered request takes its notification back');
  assert.deepEqual(await show(sample('a', 'idle'), sample('b', 'idle')), ['done S-a', 'done S-b']);
  assert.deepEqual(await show(sample('a', 'running'), sample('c', 'running', { client: 'codex' })), []);
  assert.deepEqual(await show(sample('a', 'idle', { backgroundTasks: 1 }), sample('c', 'idle', { client: 'codex' })), ['done S-c'], 'a background task is still work; other clients count too');
  state.counted = false; assert.deepEqual(await show(sample('a', 'idle', { backgroundTasks: 1 }), sample('c', 'idle', { client: 'codex' })), ['done S-a'], 'unless the user switched that off');
  alerts.message(message('m1')); alerts.message(message('m1', { status: 'read' })); alerts.message(message('m2', { status: 'failed' })); alerts.message(message('m3', { createdAt: new Date(at - 61000).toISOString() }));
  assert.deepEqual(state.raised.map(a => [a.kind, a.name, a.to.name]), [['message', 'A', 'B']]);
});

test('a phone that was away gets the newest of each session, and nothing that is over', async () => {
  const { state, alerts, show } = setup(), first = alerts.since(undefined);
  assert.deepEqual(first.missed, []);
  await show(sample('a', 'running'), sample('b', 'running'), sample('c', 'running'));
  await show(sample('a', 'idle'), sample('b', 'waiting_input'), sample('c', 'waiting_input'));
  await show(sample('a', 'running'), sample('b', 'waiting_input'), sample('c', 'running'));
  await show(sample('a', 'idle'), sample('b', 'waiting_input'), sample('c', 'running'));
  const back = alerts.since(first.mark);
  assert.deepEqual(back.missed.map(a => `${a.kind} ${a.name}`), ['attention S-b', 'done S-a']);
  assert.deepEqual(alerts.since(back.mark).missed, []); assert.deepEqual(alerts.since('other:0').missed, [], 'another run of Plexus');
  state.now += 13 * 3600e3; assert.deepEqual(alerts.since(first.mark).missed, [], 'old news');
});

test('phones see what the island shows, without being woken for every percent', async () => {
  const { state, alerts, show } = setup(), seen = () => state.island.splice(0), with_ = (s, usedPercent) => ({ ...s, observedAt: new Date(state.now).toISOString(), usage: { usedPercent } });
  await show(with_(sample('a', 'running'), 40.4), with_(sample('b', 'idle'), 10)); assert.deepEqual(seen(), [['S-a running 40', 'S-b idle 10']]);
  await show(with_(sample('a', 'running'), 44), with_(sample('b', 'idle'), 10)); assert.deepEqual(seen(), [], 'four percent more');
  await show(with_(sample('a', 'running'), 46), with_(sample('b', 'idle'), 10)); assert.deepEqual(seen(), [['S-a running 46', 'S-b idle 10']]);
  await show(with_(sample('a', 'running'), 47), with_(sample('b', 'waiting_input'), 10)); assert.deepEqual(seen(), [['S-a running 47', 'S-b attention 10']], 'in the order of the island');
  await show(with_(sample('a', 'running'), 48), with_(sample('b', 'waiting_input'), 10)); assert.deepEqual(seen(), []);
  state.now += 5 * 60e3; await show(with_(sample('a', 'running'), 48), with_(sample('b', 'waiting_input'), 10)); assert.deepEqual(seen(), [['S-a running 48', 'S-b attention 10']], 'now and then');
  state.now += 5 * 60e3; await show(with_(sample('a', 'running'), 48), with_(sample('b', 'waiting_input'), 10)); assert.deepEqual(seen(), [], 'never without a change');
  assert.deepEqual(alerts.since(null).island.map(r => r.address), ['claude:a', 'claude:b']);
  assert.deepEqual(alerts.since(null).island.map(r => r.detail), [undefined, '等待你的答复'], 'and in its words');
  await show(with_(sample('a', 'idle'), 47), with_(sample('b', 'running'), 10)); assert.deepEqual(alerts.since(null).island.map(r => Boolean(r.at)), [true, false], 'since when it is idle; the phone says how long that is');
});

test('a phone is told the colour of a ring, by the thresholds of its session', async () => {
  const { state, alerts, show } = setup(), rows = () => alerts.island.map(r => [r.percent, r.level]); alerts.thresholds = s => s.id === 'a' ? { soft: 30, hard: 94 } : { soft: 50, hard: 80 };
  const at_ = (id, activity, usedPercent) => sample(id, activity, { usage: { usedPercent } });
  await show(at_('a', 'running', 29.4), at_('b', 'running', 49)); assert.deepEqual(rows(), [[29, 'normal'], [49, 'normal']]);
  await show(at_('a', 'running', 30), at_('b', 'running', 50)); assert.deepEqual(rows(), [[30, 'warm'], [50, 'warm']], 'one percent more, but another colour');
  await show(at_('a', 'idle', 81), sample('b', 'running')); assert.deepEqual(rows(), [[81, 'warm'], [null, 'unknown']]);
  assert.deepEqual(alerts.recent.map(a => [a.kind, a.percent, a.level, a.text]), [['done', 81, 'warm', 'Claude · 这一轮已完成']]);
  alerts.message(message('m9', { from: { client: 'claude', name: 'S-a', address: 'claude:a' } })); assert.deepEqual([state.raised.at(-1).percent, state.raised.at(-1).level, state.raised.at(-1).text], [81, 'warm', '发给 B · Codex']);
});

test('nothing is worked out while no phone wants alerts', async () => {
  const { state, alerts } = setup({ wanted: false }); let read = 0; alerts.samples = () => { read++; return []; };
  alerts.changed(); alerts.message(message('m1')); await new Promise(done => setTimeout(done, 700)); assert.equal(read, 0); assert.deepEqual(state.raised, []);
  state.wanted = true; alerts.changed(); alerts.changed(); await new Promise(done => setTimeout(done, 700)); assert.equal(read, 1); alerts.close();
});

test('only phones that asked are told, and a resting phone gets no list', async () => {
  const wants = [], api = new PhoneApi({ sessions: async () => [{ id: String(Math.random()) }], open: () => ({}), about: () => ({}), alerts: { since: mark => ({ mark: 'r:3', missed: [mark ?? null] }), mark: n => 'r:' + n, want: async (device, on) => { wants.push([device.id, on]); } } });
  const phone = id => { const inbox = [], connection = api.connect({ device: { id }, send: m => inbox.push(m), close() {} }); let n = 0; return { inbox, ask: async (op, input = {}) => { const mine = ++n; connection.receive({ id: mine, op, ...input }); while (!inbox.some(m => m.id === mine)) await new Promise(done => setTimeout(done, 1)); return inbox.find(m => m.id === mine); } }; };
  const one = phone('one'), two = phone('two');
  assert.deepEqual((await one.ask('alerts', { on: true, mark: 'r:1' })).result, { mark: 'r:3', missed: ['r:1'] }); assert.ok((await two.ask('alerts', { on: 'yes' })).error); assert.deepEqual(wants, [['one', true]]);
  api.alert({ n: 4, kind: 'done' }); api.alertClosed({ n: 4, address: 'claude:a' });
  assert.deepEqual(one.inbox.filter(m => m.ev), [{ ev: 'alert', mark: 'r:4', alert: { n: 4, kind: 'done' } }, { ev: 'alert-closed', address: 'claude:a', n: 4 }]); assert.deepEqual(two.inbox.filter(m => m.ev), []);
  await one.ask('sessions'); await one.ask('rest'); api.changed(); assert.equal(api.timer ?? null, null, 'nobody looks at the list'); api.close();
});

test('a phone gets only the rows of the list that changed', async () => {
  let list = [{ id: 'a', name: 'A', state: 'working', updatedAt: '2026-12-30T12:00:00Z' }, { id: 'b', name: 'B', state: 'idle', updatedAt: null }];
  const api = new PhoneApi({ sessions: async () => list, open: () => ({}), about: () => ({}), alerts: {} }), inbox = [], phone = api.connect({ device: { id: 'x' }, send: m => inbox.push(m), close() {} });
  phone.receive({ id: 1, op: 'sessions', differences: true }); await new Promise(done => setTimeout(done, 5)); assert.equal(inbox.shift().result.sessions.length, 2);
  const next = async rows => { list = rows; await phone.pushList(); return inbox.splice(0); }, [a, b] = list;
  assert.deepEqual(await next([{ ...a, updatedAt: '2026-12-30T12:00:30Z' }, b]), [], 'still writing');
  assert.deepEqual(await next([{ ...a, state: 'waiting' }, b]), [{ ev: 'sessions', set: [{ ...a, state: 'waiting' }] }]);
  assert.deepEqual(await next([b, { ...a, state: 'waiting' }]), [{ ev: 'sessions', order: ['b', 'a'] }]);
  const c = { id: 'c', name: 'C', state: 'idle', updatedAt: null }; assert.deepEqual(await next([c, b]), [{ ev: 'sessions', set: [c], order: ['c', 'b'] }]);
  assert.deepEqual(await next([c, b]), []); api.close();
});

test('changing the password sends it to the relay once and stores nothing', async () => {
  const calls = [], store = { enabled: false, relay: { url: 'https://relay.example.com', username: 'alice', token: 'tok' }, publicDevices: () => [], save: async () => {} };
  let answer = new Response('{"ok":true}'); const host = new RemoteHost({ store, connect() {}, fetchImpl: async (url, options) => { calls.push([url, options.headers.Authorization, JSON.parse(options.body)]); return answer; } });
  await host.changePassword({ current: 'old secret', next: 'new secret', signOutOthers: 'yes' });
  assert.deepEqual(calls, [['https://relay.example.com/api/password', 'Bearer tok', { current: 'old secret', next: 'new secret', signOutOthers: false }]]);
  assert.ok(!JSON.stringify(store).includes('secret')); await assert.rejects(host.changePassword({ current: '', next: 'x' }), /请输入/);
  answer = new Response('{"error":"当前密码不正确。"}', { status: 403 }); await assert.rejects(host.changePassword({ current: 'a', next: 'b' }), /当前密码不正确/);
  answer = new Response('{"error":"未找到。"}', { status: 404 }); await assert.rejects(host.changePassword({ current: 'a', next: 'b' }), /版本较旧/);
});
