import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { tmpdir } from './fixtures/temporary-directory.mjs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { clientApp } from '../public/island-state.mjs';
import { openPlan, openWindowFor, vscodeStateFile } from '../src/client-opener.mjs';
import { checkPlan, runPlan } from '../desktop/open-client.mjs';
import { startServer } from '../src/http-server.mjs';

const ID = '12345678-1234-4234-8234-123456789012';
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'plexus-open-'));
  const project = join(root, 'Project'), other = join(root, 'Other'), multi = join(root, 'Multi');
  for (const folder of [project, other, multi]) await mkdir(folder);
  const workspace = join(root, 'team.code-workspace');
  await writeFile(workspace, JSON.stringify({ folders: [{ path: 'Multi' }] }));
  const stateFile = join(root, 'storage.json');
  await writeFile(stateFile, JSON.stringify({ windowsState: {
    lastActiveWindow: { folder: pathToFileURL(other).href },
    openedWindows: [{ folder: pathToFileURL(project).href }, { workspaceIdentifier: { id: 'w', configURIPath: pathToFileURL(workspace).href } },
      { folder: 'vscode-remote://wsl+Ubuntu/home/me', remoteAuthority: 'wsl+Ubuntu' }],
  } }));
  return { root, project, other, multi, workspace, stateFile };
}

test('the island knows which sessions have an app to open', () => {
  assert.deepEqual(clientApp({ client: 'claude', entrypoint: 'claude-vscode' }), { id: 'vscode', name: 'VS Code' });
  assert.deepEqual(clientApp({ client: 'codex', entrypoint: 'vscode' }), { id: 'vscode', name: 'VS Code' });
  assert.deepEqual(clientApp({ client: 'grok' }), { id: 'grok', name: 'Grok Build' });
  assert.deepEqual(clientApp({ client: 'antigravity' }), { id: 'antigravity', name: 'Antigravity' });
  for (const session of [{ client: 'claude', entrypoint: 'cli' }, { client: 'claude' }, { client: 'codex', entrypoint: 'cli' }, { client: 'opencode' }, { client: 'desktop' }, null])
    assert.equal(clientApp(session), null);
});

test('a VS Code window is found by its folder or its workspace, never a remote one', async () => {
  const f = await fixture();
  try {
    assert.equal((await openWindowFor(f.stateFile, f.project.toUpperCase())).toLowerCase(), f.project.toLowerCase());
    assert.equal((await openWindowFor(f.stateFile, f.other)).toLowerCase(), f.other.toLowerCase());
    assert.equal((await openWindowFor(f.stateFile, f.multi)).toLowerCase(), f.workspace.toLowerCase());
    assert.equal(await openWindowFor(f.stateFile, f.root), null);
    assert.equal(await openWindowFor(join(f.root, 'missing.json'), f.project), null);
    assert.match(vscodeStateFile({ platform: 'win32', env: { APPDATA: 'C:\\Users\\me\\AppData\\Roaming' } }), /Code[\\/]User[\\/]globalStorage[\\/]storage\.json$/);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('plans open the session in VS Code, Grok Build or Antigravity, and explain when they cannot', async () => {
  const f = await fixture();
  try {
    const claude = await openPlan({ client: 'claude', id: ID, cwd: f.project, entrypoint: 'claude-vscode' }, { stateFile: f.stateFile });
    assert.deepEqual(claude, { app: 'VS Code', steps: [{ launch: 'vscode', args: [claude.steps[0].args[0]], foreground: true },
      { url: `vscode://anthropic.claude-code/open?session=${ID}`, afterForeground: true }] });
    assert.equal(claude.steps[0].args[0].toLowerCase(), f.project.toLowerCase());
    const codex = await openPlan({ client: 'codex', id: '019a-thread', cwd: f.multi, entrypoint: 'vscode' }, { stateFile: f.stateFile });
    assert.equal(codex.steps[0].args[0].toLowerCase(), f.workspace.toLowerCase());
    assert.equal(codex.steps[1].url, 'vscode://openai.chatgpt/local/019a-thread');
    // Not open in any window: a link would open the session a second time elsewhere.
    assert.deepEqual(await openPlan({ client: 'claude', id: ID, cwd: f.root, entrypoint: 'claude-vscode' }, { stateFile: f.stateFile }),
      { app: null, reason: '没有找到打开这个项目的 VS Code 窗口。' });
    assert.deepEqual(await openPlan({ client: 'grok', id: 'conv-1', cwd: f.project }, { stateFile: f.stateFile }),
      { app: 'Grok Build', steps: [{ launch: 'cursor', args: [f.project] }] });
    assert.equal((await openPlan({ client: 'grok', id: 'conv-1', cwd: join(f.root, 'gone') })).reason, '找不到这个会话的项目文件夹。');
    const asked = [];
    const antigravity = { focus: async id => { asked.push(id); return true; } };
    assert.deepEqual(await openPlan({ client: 'antigravity', id: ID, cwd: f.project }, { antigravity }),
      { app: 'Antigravity', focused: true, steps: [{ launch: 'antigravity', args: [] }] });
    assert.deepEqual(asked, [ID]);
    for (const session of [{ client: 'claude', id: ID, cwd: f.project, entrypoint: 'cli' }, { client: 'opencode', id: 'ses_1', cwd: f.project },
      { client: 'grok', id: '../x', cwd: f.project }])
      assert.deepEqual(await openPlan(session, { stateFile: f.stateFile }), { app: null, reason: '这个会话没有可以打开的客户端。' });
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('the desktop app runs only plans that keep to its rules', async () => {
  const f = await fixture();
  try {
    const exists = existsSync, good = { steps: [{ launch: 'vscode', args: [f.project], foreground: true }, { url: `vscode://anthropic.claude-code/open?session=${ID}`, afterForeground: true }] };
    assert.deepEqual(checkPlan(good, { exists }), good.steps);
    assert.deepEqual(checkPlan({ steps: [{ launch: 'antigravity' }] }, { exists }), [{ launch: 'antigravity', args: [], foreground: false }]);
    for (const steps of [
      [{ launch: 'cmd', args: [] }],
      [{ launch: 'vscode', args: ['relative\\path'] }],
      [{ launch: 'vscode', args: ['--install-extension'] }],
      [{ launch: 'vscode', args: [join(f.root, 'missing')] }],
      [{ launch: 'vscode', args: [f.project, f.other] }],
      [{ url: 'vscode://anthropic.claude-code/open?session=x&prompt=rm' }],
      [{ url: 'https://example.com/' }],
      [{ url: 'file:///C:/Windows/System32/calc.exe' }],
      [{ run: 'calc' }],
      [],
    ]) assert.equal(checkPlan({ steps }, { exists }), null, JSON.stringify(steps));
    assert.equal(checkPlan(null, { exists }), null);
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

test('a session link follows only once its window has come to the front', async () => {
  const steps = [{ launch: 'vscode', args: ['C:\\p'], foreground: true }, { url: 'vscode://openai.chatgpt/local/t', afterForeground: true }];
  const run = async ({ held, comes, launches = true }) => {
    const done = [];
    const opened = await runPlan(steps, { launch: async (app, args) => { done.push(['launch', app, ...args]); return launches; },
      openUrl: async url => done.push(['url', url]), front: { held, wait: async () => comes }, waitMs: 10 });
    return { opened, done };
  };
  assert.deepEqual(await run({ held: true, comes: true }), { opened: true, done: [['launch', 'vscode', 'C:\\p'], ['url', 'vscode://openai.chatgpt/local/t']] });
  // The window never came up, or the island could not hold the front: no link.
  assert.deepEqual(await run({ held: true, comes: false }), { opened: true, done: [['launch', 'vscode', 'C:\\p']] });
  assert.deepEqual(await run({ held: false, comes: true }), { opened: true, done: [['launch', 'vscode', 'C:\\p']] });
  // The app is not installed: nothing opened, so Plexus shows the session.
  assert.deepEqual(await run({ held: true, comes: true, launches: false }), { opened: false, done: [['launch', 'vscode', 'C:\\p']] });
});

test('only the desktop app, with the service credentials, asks what to open', async t => {
  const root = await mkdtemp(join(resolve('.'), '.http-test-open-client-'));
  const id = '3f2a7c1e-5b4d-4e8f-9a01-2b3c4d5e6f70', missing = '3f2a7c1e-5b4d-4e8f-9a01-000000000000';
  const sessions = { [id]: { client: 'grok', id, name: 'Grok', cwd: root, status: 'running', live: true } };
  const adapter = { find: async key => sessions[key] || null, list: async () => ({ sessions: Object.values(sessions), warnings: [] }) };
  const server = await startServer({ root, port: 0, startMonitoring: false, adapters: { grok: adapter } });
  t.after(async () => { await server.close(); await rm(root, { recursive: true, force: true }); });
  const { token } = JSON.parse(await readFile(join(root, '.plexus', 'connection.json'), 'utf8'));
  const ask = (address, auth = `Bearer ${token}`) => fetch(server.url + '/api/sessions/open-client', { method: 'POST',
    headers: { 'content-type': 'application/json', authorization: auth }, body: JSON.stringify({ address }) });
  assert.equal((await ask('grok:' + id, 'Bearer wrong')).status, 401);
  assert.equal((await ask('grok:' + id, '')).status, 401);
  assert.deepEqual(await (await ask('grok:' + id)).json(), { app: 'Grok Build', steps: [{ launch: 'cursor', args: [root] }] });
  assert.deepEqual(await (await ask('grok:' + missing)).json(), { app: null, reason: '找不到指定的会话。' });
});
