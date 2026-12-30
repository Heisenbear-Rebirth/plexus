import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ClaudeProtocolState } from '../src/claude-wrapper-state.mjs';
import { ClaudeRuntime } from '../src/runtime/claude-runtime.mjs';
import { backgroundTasksTool, claudeInstructions } from '../src/mcp.mjs';
import { readWrapperDirectories, WrapperDirectorySettings } from '../src/wrapper-directories.mjs';
import { countsAsWorking } from '../public/background-work.mjs';

// Fixtures stay inside the project and are removed afterwards.
const project = resolve(fileURLToPath(new URL('..', import.meta.url)));
const fixtures = join(project, '.plexus', 'test-fixtures');
const made = [];
after(async () => { for (const directory of made) await rm(directory, { recursive: true, force: true }); });


const started = (task_id, extra = {}) => ({ type: 'system', subtype: 'task_started', task_id, task_type: 'local_bash', ...extra });
const session = () => { const s = new ClaudeProtocolState(randomUUID()); s.child({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' }); return s; };

test('a recognized background task blocks maintenance but is not a turn until it is dismissed', () => {
  const s = session();
  s.child(started('bash1', { description: 'python val_run.py 20 0 full_n' }));
  assert.equal(s.publicState().backgroundTasks, 1);
  assert.equal(s.canQuery(), false);
  assert.equal(s.activity(), 'idle', 'the page decides whether a background task shows as working');
  assert.deepEqual(s.backgroundTaskList().map(t => [t.id, t.status, t.description]), [['bash1', 'running', 'python val_run.py 20 0 full_n']]);
  assert.deepEqual(s.correctBackgroundTask('dismiss', { taskId: 'bash1', reason: '已在 23:20 结束' }), {});
  assert.equal(s.publicState().backgroundTasks, 0);
  assert.equal(s.canQuery(), true);
  s.child(started('bash1')); // Claude repeats the start: the agent's dismissal stands.
  assert.equal(s.publicState().backgroundTasks, 0);
  assert.equal(s.backgroundTaskList()[0].status, 'dismissed');
  assert.equal(s.correctBackgroundTask('restore', { taskId: 'bash1' }).error, undefined);
  assert.equal(s.publicState().backgroundTasks, 1);
  s.child({ type: 'system', subtype: 'task_notification', task_id: 'bash1' });
  assert.equal(s.publicState().backgroundTasks, 0);
  assert.equal(s.backgroundTaskList().length, 0);
});

test('an agent can add a background task Plexus missed, and dismissing it removes it', () => {
  const s = session();
  const { taskId } = s.correctBackgroundTask('add', { description: '服务器上的 nohup 上传任务' });
  assert.match(taskId, /^manual-/);
  assert.equal(s.publicState().backgroundTasks, 1);
  assert.equal(s.canQuery(), false);
  assert.equal(s.correctBackgroundTask('dismiss', { taskId, reason: '上传已完成' }).error, undefined);
  assert.equal(s.publicState().backgroundTasks, 0);
  assert.equal(s.backgroundTaskList().length, 0, 'an added entry has nothing to restore');
  assert.equal(s.correctBackgroundTask('dismiss', { taskId: 'missing', reason: 'x' }).error, 'unknown_task');
});

test('an ambient watch is never listed as a background task', () => {
  const s = session();
  s.child(started('watch', { ambient: true }));
  assert.equal(s.publicState().backgroundTasks, 0);
  assert.deepEqual(s.backgroundTaskList(), []);
});

test('the switch adds the hint to the Claude instructions and the tool; off leaves them plain', () => {
  assert.match(claudeInstructions(true), /若此轮工作未完成则挂一个符合要求的后台任务，否则不要挂任务。/);
  assert.match(claudeInstructions(true), /list 核对/, 'the check prompt is shown with the switch on');
  assert.match(claudeInstructions(true), /阻止 Plexus 的自动维护（压缩、交接）、额度后的自动继续，以及 Plexus 发起的打断/, 'the agent is told that an open task blocks maintenance');
  assert.match(claudeInstructions(true), /用 TaskStop 停止它/, 'the agent is told how to end a task it no longer needs');
  assert.doesNotMatch(claudeInstructions(false), /后台任务/);
  assert.match(backgroundTasksTool(true).description, /若此轮工作未完成则挂一个符合要求的后台任务/);
  assert.doesNotMatch(backgroundTasksTool(false).description, /若此轮工作未完成/);
  assert.match(backgroundTasksTool(false).description, /list 核对/, 'checking stays available with the switch off');
  assert.deepEqual(Object.keys(backgroundTasksTool(true).inputSchema.properties), ['action', 'taskId', 'reason', 'description']);
});

test('the switch defaults on and is saved without touching the rest of the wrapper config', async () => {
  const root = join(fixtures, randomUUID());
  made.push(root);
  await mkdir(root, { recursive: true });
  assert.notEqual((await readWrapperDirectories(root)).backgroundTasksWorking, false, 'no config file means on');
  const folder = join(root, '.plexus', 'claude-wrapper'), file = join(folder, 'config.json');
  await mkdir(folder, { recursive: true });
  await writeFile(file, JSON.stringify({ enabled: true, directories: [], peerCrossModeAccept: true }));
  await new WrapperDirectorySettings(root).setBackgroundTasksWorking(false);
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { enabled: true, directories: [], peerCrossModeAccept: true, backgroundTasksWorking: false });
  assert.equal((await readWrapperDirectories(root)).backgroundTasksWorking, false);
  await new WrapperDirectorySettings(root).setBackgroundTasksWorking(true);
  assert.equal((await readWrapperDirectories(root)).backgroundTasksWorking, true);
});

test('only a connected Claude session that is idle with open background tasks shows as working, and only with the switch on', () => {
  const claude = (activity, backgroundTasks, connected = true) => ({ client: 'claude', monitoring: { runtime: { connected, activity, backgroundTasks } } });
  assert.equal(countsAsWorking(claude('idle', 2), true), true);
  assert.equal(countsAsWorking(claude('idle', 2), false), false);
  assert.equal(countsAsWorking(claude('idle', 0), true), false);
  assert.equal(countsAsWorking(claude('running', 2), true), false, 'a running turn keeps its own label');
  assert.equal(countsAsWorking(claude('idle', 2, false), true), false);
  assert.equal(countsAsWorking({ ...claude('idle', 2), client: 'codex' }, true), false);
});

test('the runtime reads and corrects tasks through its own wrapper, with the instance and session it was connected to', async () => {
  const sessionId = randomUUID(), instanceId = randomUUID(), token = 'b'.repeat(64);
  const calls = [];
  const server = createServer(async (request, response) => {
    let text = ''; for await (const chunk of request) text += chunk;
    calls.push({ method: request.method, url: request.url, body: text ? JSON.parse(text) : null, auth: request.headers.authorization });
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify(request.url.startsWith('/tasks?') ? { sessionId, instanceId, tasks: [{ id: 'bash1', status: 'running' }] } : { sessionId, tasks: [], action: 'dismiss' }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const runtime = new ClaudeRuntime(sessionId, { folder: fixtures });
    runtime.record = { endpoint: `http://127.0.0.1:${server.address().port}`, token, instanceId };
    assert.deepEqual((await runtime.backgroundTasks()).tasks, [{ id: 'bash1', status: 'running' }]);
    await runtime.correctBackgroundTask({ action: 'dismiss', taskId: 'bash1', reason: '已结束' });
    assert.equal(calls[0].method, 'GET');
    assert.equal(calls[0].url, `/tasks?sessionId=${sessionId}`);
    assert.equal(calls[0].auth, `Bearer ${token}`);
    assert.deepEqual(calls[1].body, { sessionId, instanceId, action: 'dismiss', taskId: 'bash1', reason: '已结束' });
  } finally { server.close(); }
});
