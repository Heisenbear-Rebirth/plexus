import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ManagementStore } from '../src/management-store.mjs';
import { createRemote } from '../src/remote/index.mjs';
import { Traffic, wire } from '../src/remote/traffic.mjs';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
async function database(t) {
  await mkdir(join(root, '.plexus', 'test-tmp'), { recursive: true });
  const directory = await mkdtemp(join(root, '.plexus', 'test-tmp', 'traffic-')), store = await new ManagementStore(directory).init();
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  return { directory, store };
}

test('traffic adds up by day, week and month for each kind of device', async t => {
  const { store } = await database(t); let now = new Date(2026, 11, 30, 9, 30).getTime(); // A Wednesday.
  const kinds = { p: 'android', m: 'mac' }, traffic = new Traffic({ store, kindOf: id => kinds[id], now: () => now });
  assert.deepEqual([traffic.report({ period: 'week' }).first, traffic.report({ period: 'week' }).days], [null, 0], 'nothing yet');
  traffic.count('p', 1000, 0); traffic.count(null, 0, 1004); now += 3600000; traffic.count('p', 0, 50);
  now = new Date(2027, 0, 1, 23, 10).getTime(); traffic.count('m', 5000, 10); traffic.count(null, 14, 5004);
  const day = traffic.report({ period: 'day', at: '2026-12-30' });
  assert.deepEqual([day.from, day.to, day.today, day.first, day.days, day.bars.length], ['2026-12-30', '2026-12-30', '2027-01-01', '2026-12-30', 1, 24]);
  assert.deepEqual([day.bars[9], day.bars[10], day.bars[11]], [[wire(1004), 0, wire(1000)], [0, 0, wire(50)], [0, 0, 0]]);
  assert.deepEqual(day.totals, { windows: { received: 0, sent: wire(1004) }, mac: { received: 0, sent: 0 }, android: { received: wire(1000), sent: wire(50) } });
  // The week goes from Monday to Sunday and over the new year; the average is over the days with records.
  const week = traffic.report({ period: 'week' }); assert.deepEqual([week.from, week.to, week.days, week.bars.length], ['2026-12-28', '2027-01-03', 3, 7]);
  assert.deepEqual([week.bars[2][2], week.bars[3], week.bars[4][1]], [wire(1000) + wire(50), [0, 0, 0], wire(5000) + wire(10)]);
  const month = traffic.report({ period: 'month', at: '2026-12-02' }); assert.deepEqual([month.from, month.to, month.bars.length, month.days, month.bars[29][2]], ['2026-12-01', '2026-12-31', 31, 2, wire(1000) + wire(50)]);
  assert.equal(traffic.report({ period: 'month' }).bars[0][1], wire(5000) + wire(10));
  assert.equal(traffic.report({ period: 'day', at: '2030-01-01' }).from, '2027-01-01', 'not into the future');
  for (const input of [{}, { period: 'year' }, { period: 'day', at: '2027-02-30' }, { period: 'day', at: 'x' }, { period: 'day', at: 5 }]) assert.throws(() => traffic.report(input), /无效/);
  // It is all in the database, and what comes later adds to it.
  const again = new Traffic({ store, kindOf: id => kinds[id], now: () => now }); again.count('m', 5000, 10); assert.equal(again.report({ period: 'day' }).bars[23][1], 2 * (wire(5000) + wire(10)));
});

// The app draws exactly these (remote/app/test/traffic_test.dart). To write them again: PLEXUS_FIXTURES=1.
test('the app is tested with what this computer answers', async t => {
  const { store } = await database(t), traffic = new Traffic({ store, kindOf: () => 'mac', now: () => new Date(2027, 0, 1, 15, 20).getTime() }), file = join(root, 'remote/app/test/fixtures/traffic.json');
  for (let at = new Date(2026, 11, 20, 8); at < new Date(2027, 0, 1, 16); at = new Date(at.getTime() + 3600000)) {
    const h = at.getHours(), d = at.getDate(), phone = h < 8 ? 0 : (h * d * 7919) % 2600000, mac = h < 9 || d % 7 === 6 ? 0 : (h * d * 104729) % 1900000;
    store.addTraffic([['windows', Math.round((phone + mac) * .05), Math.round((phone + mac) * 1.01)], ['mac', mac, Math.round(mac * .04)], ['android', phone, Math.round(phone * .06)]].map(([kind, ...sum]) => [Math.floor(at / 3600000), kind, ...sum]));
  }
  const reports = { day: traffic.report({ period: 'day' }), week: traffic.report({ period: 'week' }), before: traffic.report({ period: 'week', at: '2026-12-27' }), month: traffic.report({ period: 'month', at: '2026-12-01' }) };
  if (process.env.PLEXUS_FIXTURES) await writeFile(file, JSON.stringify(reports) + '\n');
  assert.deepEqual(reports, JSON.parse(await readFile(file, 'utf8')));
});

test('it is written once an hour, or when there is much of it', async t => {
  const { store } = await database(t); let now = new Date(2027, 0, 1, 8).getTime(), writes = 0; const add = store.addTraffic.bind(store); store.addTraffic = rows => { writes++; add(rows); };
  const traffic = new Traffic({ store, kindOf: () => 'android', now: () => now });
  for (let i = 0; i < 119; i++) { traffic.count(null, 15, 15); now += 30000; } assert.equal(writes, 0, 'an hour of pings');
  now += 60000; traffic.count(null, 15, 15); assert.equal(writes, 1); traffic.count('p', 5e6, 0); assert.equal(writes, 2); traffic.save(); traffic.save(); assert.equal(writes, 2, 'nothing new');
  store.addTraffic = () => { throw new Error('busy'); }; traffic.count('p', 100, 0); traffic.save(); store.addTraffic = add; assert.equal(traffic.report({ period: 'day' }).totals.android.received, wire(5e6) + wire(100), 'kept until it can be written');
});

test('a phone and a Mac say what they are, and both can read the traffic', async t => {
  const { directory, store } = await database(t), remote = await createRemote({ root: directory, version: '1', store, service: {}, monitor: {}, controller: {}, publish() {}, options: { phoneFolder: join(directory, 'phone') } }); t.after(() => remote.close());
  const settings = remote.host.store, phone = await settings.addDevice(Buffer.alloc(32, 1), 'Pixel'), mac = await settings.addDevice(Buffer.alloc(32, 2), 'MacBook'), old = await settings.addDevice(Buffer.alloc(32, 3), 'Mac 0.7.0');
  const ask = async (device, op, input = {}) => { const inbox = [], connection = remote.api.connect({ device, send: m => inbox.push(m), close() {} }); connection.receive({ id: 1, op, ...input }); for (let i = 0; i < 400 && !inbox.length; i++) await new Promise(done => setTimeout(done, 5)); connection.close(); return inbox[0]; };
  for (const device of [phone, mac, old]) remote.host.onTraffic(device.id, 1000, 0);
  await ask(phone, 'update'); await ask(mac, 'update', { platform: 'mac' }); assert.deepEqual([phone, mac, old].map(d => settings.kindOf(d.id)), ['android', 'mac', 'mac']);
  const { result } = await ask(phone, 'traffic', { period: 'day' }); assert.deepEqual([result.totals.android.received, result.totals.mac.received], [wire(1000), 2 * wire(1000)], 'also what came before they said so');
  assert.match((await ask(mac, 'traffic', { period: 'hour' })).error, /无效/); assert.deepEqual(remote.traffic({ period: 'day' }), result, 'the page shows the same');
  remote.host.onTraffic(phone.id, 1000, 0); await remote.perform({ action: 'remove-device', id: phone.id }); assert.equal(remote.traffic({ period: 'day' }).totals.android.received, 2 * wire(1000), 'a removed phone stays in the sums');
});
