import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { ClaudeProtocolState } from '../src/claude-wrapper-state.mjs';
import { MaintenanceController } from '../src/maintenance-controller.mjs';
import { evaluatePolicy } from '../src/context-policy.mjs';
import { maintenanceView } from '../public/maintenance-view.mjs';

// Claude registers an Artifact comment watch as a task with ambient: true. It
// stays open for the whole session, so counting it as background work kept
// settings unread and maintenance refused forever ("正在同步当前模型设置").
test('an ambient watch is not background work; tasks also end on a terminal update', () => {
  const s = new ClaudeProtocolState(randomUUID());
  s.child({ type: 'system', subtype: 'init', model: 'claude-opus-5-5' });
  assert.equal(s.canQuery(), true);
  s.child({ type: 'system', subtype: 'task_started', task_id: 'watch', task_type: 'monitor_ws', ambient: true });
  assert.equal(s.publicState().backgroundTasks, 0); assert.equal(s.canQuery(), true, 'settings can still be read with a comment watch open');
  s.child({ type: 'system', subtype: 'task_started', task_id: 'shell', task_type: 'local_bash' });
  assert.equal(s.publicState().backgroundTasks, 1); assert.equal(s.canQuery(), false, 'a background command still blocks');
  s.child({ type: 'system', subtype: 'task_updated', task_id: 'shell', patch: { status: 'running' } });
  assert.equal(s.publicState().backgroundTasks, 1, 'a non-terminal update keeps it');
  s.child({ type: 'system', subtype: 'task_updated', task_id: 'shell', patch: { status: 'killed' } });
  assert.equal(s.publicState().backgroundTasks, 0, 'a terminal update ends it even without a notification');
  s.child({ type: 'system', subtype: 'task_started', task_id: 'agent', task_type: 'local_agent' });
  s.child({ type: 'system', subtype: 'task_notification', task_id: 'agent', status: 'completed' });
  assert.equal(s.publicState().backgroundTasks, 0);
});

test('maintenance blocked by an unfinished task says so instead of "syncing", and tells old wrappers to reopen', async () => {
  const controller = new MaintenanceController({ root: '.', store: {}, service: {}, monitor: {} });
  const session = { client: 'claude', id: 'session-1', cwd: '.', name: 'S' }, policy = { enabled: false };
  const start = runtime => controller.trigger(session, policy, { runtime, decision: { trigger: 'manual' } });
  const old = { connected: true, activity: 'idle', selectionPending: true, backgroundTasks: 1, capabilities: { selectionRefresh: true } };
  await assert.rejects(start(old), error => /后台任务/.test(error.message) && /重开这个 Claude 面板/.test(error.message) && !/正在同步/.test(error.message));
  await assert.rejects(start({ ...old, capabilities: { ambientTasks: true } }), error => /后台任务/.test(error.message) && !/重开/.test(error.message));
  await assert.rejects(start({ ...old, backgroundTasks: 0 }), /正在同步当前模型设置/);
  const decision = evaluatePolicy({ policy: { session, enabled: true }, runtime: old });
  assert.equal(decision.action, 'wait'); assert.match(decision.reason, /后台任务/);
  assert.match(evaluatePolicy({ policy: { session, enabled: true }, runtime: { ...old, backgroundTasks: 0 } }).reason, /正在同步/);
  const cycle = { state: 'writing_handoff' };
  assert.match(maintenanceView(cycle, old).title, /后台任务/);
  assert.match(maintenanceView(cycle, { ...old, backgroundTasks: 0 }).title, /同步当前设置/);
});
