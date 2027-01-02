// A made-up computer behind a real relay, to try the app without Claude: the
// same host as in Plexus, with sessions that only exist here.
// usage: demo-computer.mjs <folder> <relay url> <user> <password>
// The pairing code goes to <folder>/code.txt, what the app does to <folder>/log.txt.
// A JSON line in <folder>/do.txt makes something happen: {"alert":{…}}, {"island":[…]}, {"status":{…}}, {"ask":"command"},
// {"sessions":"idle"}. Its files are those in <folder>/computer. A file <folder>/again asks for another pairing code. A newer Mac app can lie in <folder>/phone.
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { RemoteHost } from '../../../src/remote/remote-host.mjs';
import { RemoteStore } from '../../../src/remote/remote-store.mjs';
import { PhoneRelease } from '../../../src/remote/phone-release.mjs';
import { Traffic } from '../../../src/remote/traffic.mjs';

const [folder, url, username, password] = process.argv.slice(2);
mkdirSync(folder, { recursive: true });
const log = (...words) => appendFileSync(join(folder, 'log.txt'), words.map(w => typeof w === 'string' ? w : JSON.stringify(w)).join(' ') + '\n');
const sample = JSON.parse(readFileSync(new URL('../test/fixtures/session-view.json', import.meta.url), 'utf8')), now = () => Date.now();
const id = n => `${String(n).repeat(8)}-1111-4111-8111-111111111111`;
const session = (n, name, folder, state, percent, minutes, client = 'claude') => ({ id: id(n), address: `${client}:${id(n)}`, client, name, folder, state, percent, level: percent >= 80 ? 'high' : percent >= 60 ? 'warm' : 'normal', updatedAt: new Date(now() - minutes * 60000).toISOString() });
const sessions = [session(1, '登录限速', 'api', 'working', 67, 0), session(2, '数据清洗', 'etl', 'waiting', 88, 1), session(3, '代码评审', 'api', 'idle', 23, 40, 'codex'), session(4, '论文修改', 'paper', 'idle', 12, 300), session(5, '部署脚本', 'infra', 'offline', null, 9000)];
const layout = { directories: ['api', 'etl', 'paper', 'infra'].map(name => ({ id: name, name, members: sessions.filter(s => s.folder === name).map(s => s.address) })), groups: [{ id: 'g', name: '本周', revision: 1, members: sessions.slice(0, 2).map(({ address, name, client, folder }) => ({ address, name, client, folder })) }], restart: [] };
const status = {
  mode: 'live', busy: false, canAct: true, turnStartedAt: null, thinking: null, compacting: false, retry: null, limit: null, backgroundTasks: 0, model: 'opus', modelName: 'Opus 5.6', effort: 'high', efforts: ['low', 'medium', 'high', 'xhigh', 'max'],
  models: [{ value: 'default', name: 'Default (recommended)', description: 'Opus 5.6', current: true }, { value: 'sonnet', name: 'Sonnet 5.6', description: 'Everyday tasks', current: false }], permissionMode: 'default', autoMode: true,
  context: { used: 156000, percent: 67, window: 266000, windowPercent: 58.6 }, cache: { ttl: 3600000, from: now() - 1000000, tokens: 156000 }, queue: [], queueActions: true, permissions: [], autoCompact: true, cycle: null, waitingMessages: 0, connected: true,
};
const phones = new Set(), said = new Map(); let count = 0;
const tell = event => { for (const phone of phones) phone.send(event); };
const show = change => { Object.assign(status, change); tell({ ev: 'view', session: shown, status }); };
let shown = id(1);
const items = () => [...sample.items, ...said.get(shown) ?? []];

// What really goes over the line, kept only as long as this runs.
const store = await new RemoteStore(folder).load(), rows = [];
const traffic = new Traffic({ kindOf: id => store.kindOf(id), store: { addTraffic: more => rows.push(...more.map(([hour, kind, received, sent]) => ({ hour, kind, received, sent }))), trafficBetween: (from, to) => rows.filter(r => r.hour >= from && r.hour < to), firstTraffic: () => rows[0]?.hour ?? null } });

const release = new PhoneRelease(join(folder, 'phone'));
// What Plexus does with the files of Windows (src/remote/files.mjs), in short: D:\\文档 is the folder `computer`.
const disk = join(folder, 'computer'), real = path => { if (!path.startsWith('D:\\文档')) throw new Error('路径无效。'); return join(disk, ...path.slice(5).split('\\').filter(Boolean)); }, sum = data => createHash('sha256').update(data).digest('hex'), uploads = new Map();
mkdirSync(join(disk, '资料', '里面'), { recursive: true }); writeFileSync(join(disk, '资料', '里面', '深处.txt'), '深处\n'); writeFileSync(join(disk, '大文件.bin'), randomBytes(6_000_000)); writeFileSync(join(disk, '读我.txt'), '你好\n');
const free = (place, name) => { for (let n = 1; ; n++) { const own = n === 1 ? name : `${name} (${n})`; if (!existsSync(join(place, own))) return own; } };
const below = at => readdirSync(join(disk, at), { withFileTypes: true }).flatMap(e => e.isDirectory() ? [{ dir: true, name: at + '/' + e.name }, ...below(at + '/' + e.name)] : [{ name: at + '/' + e.name, size: statSync(join(disk, at, e.name)).size, at: 1 }]);
const files = {
  files: ({ path }) => path === undefined ? { places: [{ name: '文档', path: 'D:\\文档' }], projects: [], drives: [{ name: 'D:', path: 'D:\\', free: 2 ** 36, size: 2 ** 38 }] }
    : (rows => ({ path, parent: null, entries: rows, total: rows.length }))(readdirSync(real(path), { withFileTypes: true }).filter(e => !e.name.startsWith('.')).map(e => ({ name: e.name, dir: e.isDirectory(), at: now(), ...(e.isDirectory() ? {} : { size: statSync(join(real(path), e.name)).size }) })).sort((a, b) => b.dir - a.dir || a.name.localeCompare(b.name))),
  'file-info': ({ path }) => ({ size: statSync(real(path)).size, at: 1 }), 'file-read': ({ path, offset }) => readFileSync(real(path)).subarray(offset, offset + 64000), 'file-sum': ({ path }) => ({ sha256: sum(readFileSync(real(path))) }),
  'file-tree': ({ path }) => { const top = real(path).slice(disk.length + 1), all = below(top).map(e => ({ ...e, name: e.name.slice(top.length + 1) })), rows = all.filter(e => !e.dir); return { folders: all.filter(e => e.dir).map(e => e.name), files: rows, size: rows.reduce((n, e) => n + e.size, 0) }; },
  'file-folder': ({ path, name, shared }) => { const own = shared ? name : free(real(path), name); mkdirSync(join(real(path), own), { recursive: true }); return { path: path + '\\' + own, name: own }; },
  'file-new': ({ path, name, size }) => { const upload = randomUUID(); uploads.set(upload, { path, name, size, parts: [], done: 0 }); return { upload }; },
  'file-write': ({ upload, offset, data }) => { const u = uploads.get(upload); if (offset !== u.done) throw new Error('传送的顺序不对，请重新传。'); u.parts.push(data); u.done += data.length; return { done: u.done }; },
  'file-state': ({ upload }) => ({ done: uploads.get(upload).done }), 'file-cancel': ({ upload }) => { uploads.delete(upload); return {}; },
  'file-done': ({ upload, sha256 }) => { const u = uploads.get(upload), data = Buffer.concat(u.parts); uploads.delete(upload); if (data.length !== u.size || sum(data) !== sha256) throw new Error('传来的文件不完整，没有保存。请重新传。'); const own = free(real(u.path), u.name); writeFileSync(join(real(u.path), own), data); return { name: own, path: u.path + '\\' + own, size: u.size }; },
};
const answers = { ...files,
  update: () => release.mac(), 'update-part': async ({ sha256, offset }) => ({ data: await release.part(sha256, offset) }),
  traffic: input => traffic.report(input),
  sessions: () => ({ sessions }), layout: () => layout, rest: () => ({}), about: () => ({ computer: '演示电脑', files: true }), close: () => ({}), 'mail-close': () => ({}), mail: () => ({ messages: [], more: false }),
  alerts: ({ on }) => on ? { mark: 'demo:' + count, missed: [], island: [] } : {},
  open: ({ session }) => { shown = session; return { items: items(), cursor: null, status, now: now() }; },
  commands: () => ({ commands: [{ name: 'compact', description: 'Free up context', hint: '<instructions>', builtin: true }, { name: 'usage', description: 'Show usage', hint: '', builtin: true }] }),
  detail: () => ({ in: 'npm test', out: Array.from({ length: 24 }, (_, i) => 'line ' + (i + 1)).join('\n') }),
  act: ({ action, text, request }) => {
    if (action === 'send') { const mine = [...said.get(shown) ?? [], { k: request, t: 'user', text, at: new Date().toISOString() }]; said.set(shown, mine); tell({ ev: 'view', session: shown, set: mine.slice(-1), order: items().map(i => i.k) }); }
    if (action === 'answer') show({ permissions: [] });
    return {};
  },
};

const host = new RemoteHost({
  store, version: 'demo', name: '演示电脑', onTraffic: (...counted) => traffic.count(...counted),
  connect({ device, send, close }) {
    const phone = { send }; phones.add(phone); log('connected', device.name);
    return {
      receive({ id, op, ...input }) { if (!['about', 'file-read', 'file-write'].includes(op)) log(op, input); if (op === 'update') void store.setKind(device.id, input.platform === 'mac' ? 'mac' : 'android'); void (async () => { try { if (!answers[op]) throw new Error('演示电脑不支持这个操作。'); const result = await answers[op](input); if (Buffer.isBuffer(result)) send({ id }, result); else send({ id, result }); } catch (error) { send({ id, error: error.message }); } })(); },
      close() { phones.delete(phone); log('gone', device.name); },
    };
  },
});
await host.setEnabled(true); await host.login({ url, username, password });
while (host.state !== 'online') await new Promise(done => setTimeout(done, 50));
const pairing = async () => writeFileSync(join(folder, 'code.txt'), (await host.startPairing()).code);
await pairing(); log('ready');

setInterval(() => {
  if (existsSync(join(folder, 'again'))) { unlinkSync(join(folder, 'again')); void pairing(); }
  const file = join(folder, 'do.txt'); if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8'); unlinkSync(file);
  for (const line of text.trim().split('\n')) {
    const wanted = JSON.parse(line); log('do', wanted);
    if (wanted.status) show(wanted.status);
    if (wanted.ask) show({ permissions: [{ ...sample.permissions.command, command: wanted.ask }] });
    if (wanted.sessions) { sessions[0].state = wanted.sessions; tell({ ev: 'sessions', set: [sessions[0]] }); }
    if (wanted.island) tell({ ev: 'island', sessions: wanted.island });
    if (wanted.alert) tell({ ev: 'alert', mark: 'demo:' + ++count, alert: { n: count, at: new Date().toISOString(), address: 'claude:' + id(2), client: 'claude', name: '数据清洗', kind: 'done', percent: 88, level: 'high', ...wanted.alert } });
  }
}, 100);
process.on('SIGTERM', () => process.exit(0));
