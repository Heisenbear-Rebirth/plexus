// A made-up computer behind a real relay, to try the app without Claude: the
// same host as in Plexus, with sessions that only exist here.
// usage: demo-computer.mjs <folder> <relay url> <user> <password>
// The pairing code goes to <folder>/code.txt, what the app does to <folder>/log.txt.
// A JSON line in <folder>/do.txt makes something happen: {"alert":{…}}, {"island":[…]}, {"status":{…}}, {"ask":"command"}.
import { appendFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { RemoteHost } from '../../../src/remote/remote-host.mjs';
import { RemoteStore } from '../../../src/remote/remote-store.mjs';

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
const phones = new Set(), said = []; let count = 0;
const tell = event => { for (const phone of phones) phone.send(event); };
const show = change => { Object.assign(status, change); tell({ ev: 'view', session: shown, status }); };
let shown = id(1);

const answers = {
  sessions: () => ({ sessions }), layout: () => layout, rest: () => ({}), about: () => ({ computer: '演示电脑' }), close: () => ({}), 'mail-close': () => ({}), mail: () => ({ messages: [], more: false }),
  alerts: ({ on }) => on ? { mark: 'demo:' + count, missed: [], island: [] } : {},
  open: ({ session }) => { shown = session; return { items: sample.items, cursor: null, status, now: now() }; },
  commands: () => ({ commands: [{ name: 'compact', description: 'Free up context', hint: '<instructions>', builtin: true }, { name: 'usage', description: 'Show usage', hint: '', builtin: true }] }),
  detail: () => ({ in: 'npm test', out: Array.from({ length: 24 }, (_, i) => 'line ' + (i + 1)).join('\n') }),
  act: ({ action, text, request }) => {
    if (action === 'send') { said.push(request); tell({ ev: 'view', session: shown, set: [{ k: request, t: 'user', text, at: new Date().toISOString() }], order: [...sample.items.map(i => i.k), ...said] }); }
    if (action === 'answer') show({ permissions: [] });
    return {};
  },
};

const host = new RemoteHost({
  store: await new RemoteStore(folder).load(), version: 'demo', name: '演示电脑',
  connect({ device, send, close }) {
    const phone = { send }; phones.add(phone); log('connected', device.name);
    return {
      receive({ id, op, ...input }) { if (op !== 'about') log(op, input); const answer = answers[op]; send(answer ? { id, result: answer(input) } : { id, error: '演示电脑不支持这个操作。' }); },
      close() { phones.delete(phone); log('gone', device.name); },
    };
  },
});
await host.setEnabled(true); await host.login({ url, username, password });
while (host.state !== 'online') await new Promise(done => setTimeout(done, 50));
writeFileSync(join(folder, 'code.txt'), (await host.startPairing()).code); log('ready');

setInterval(() => {
  const file = join(folder, 'do.txt'); if (!existsSync(file)) return;
  const text = readFileSync(file, 'utf8'); unlinkSync(file);
  for (const line of text.trim().split('\n')) {
    const wanted = JSON.parse(line); log('do', wanted);
    if (wanted.status) show(wanted.status);
    if (wanted.ask) show({ permissions: [{ ...sample.permissions.command, command: wanted.ask }] });
    if (wanted.island) tell({ ev: 'island', sessions: wanted.island });
    if (wanted.alert) tell({ ev: 'alert', mark: 'demo:' + ++count, alert: { n: count, at: new Date().toISOString(), address: 'claude:' + id(2), client: 'claude', name: '数据清洗', kind: 'done', percent: 88, level: 'high', ...wanted.alert } });
  }
}, 100);
process.on('SIGTERM', () => process.exit(0));
