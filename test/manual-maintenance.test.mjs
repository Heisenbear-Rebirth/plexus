import test from 'node:test';
import assert from 'node:assert/strict';
import { MaintenanceController } from '../src/maintenance-controller.mjs';
import { POLICY_DEFAULTS } from '../src/context-policy.mjs';

// startNow decides whether maintenance may start and with what; the cycle
// itself is the ordinary trigger path, replaced here by a recorder.
function controllerWith({ runtime, usage = { usedTokens: 1000, contextWindowTokens: 200000, contextEpoch: 'e1' }, policy = null, active = null }) {
  const store = { activeCycle: () => active, getPolicy: () => policy };
  const monitor = { sample: async (session, options) => ({ session, runtime, usage, options }) };
  const controller = new MaintenanceController({ root: '.', store, service: {}, monitor });
  controller.calls = [];
  controller.trigger = async (session, chosen, sample) => { controller.calls.push({ session, policy: chosen, sample }); return { id: 'cycle-1' }; };
  return controller;
}
const session = { client: 'claude', id: 'session-1', cwd: '.', name: 'S' };

test('maintenance starts on request even with automatic management off', async () => {
  const controller = controllerWith({ runtime: { connected: true, activity: 'idle' } });
  assert.deepEqual(await controller.startNow(session), { id: 'cycle-1' });
  const [call] = controller.calls;
  assert.equal(call.sample.options.native, true, 'reads the latest native state first');
  assert.deepEqual([call.sample.decision.trigger, call.sample.decision.wasWorkingAtTrigger], ['manual', false]);
  assert.equal(call.policy.enabled, false);
  assert.equal(call.policy.softPercent, POLICY_DEFAULTS.claude.softPercent, 'a session without saved settings uses the defaults');
});

test('a working session is paused first; a saved policy is kept', async () => {
  const policy = { session, enabled: true, mode: 'automatic', softPercent: 30, hardPercent: 70, revision: 4 };
  const controller = controllerWith({ runtime: { connected: true, activity: 'running' }, policy });
  await controller.startNow(session);
  assert.equal(controller.calls[0].sample.decision.wasWorkingAtTrigger, true);
  assert.equal(controller.calls[0].policy, policy);
});

test('manual maintenance refuses what it cannot do safely', async () => {
  await assert.rejects(controllerWith({ runtime: { connected: true, activity: 'idle' }, active: { id: 'c' } }).startNow(session), /正在维护/);
  await assert.rejects(controllerWith({ runtime: { connected: false, activity: 'offline' } }).startNow(session), /没有连接/);
  await assert.rejects(controllerWith({ runtime: { connected: true, activity: 'waiting_permission' } }).startNow(session), /等你确认/);
  await assert.rejects(controllerWith({ runtime: { connected: true, activity: 'idle' }, usage: null }).startNow(session), /上下文统计/);
});
