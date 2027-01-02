import { stat } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RemoteStore } from './remote-store.mjs';
import { RemoteHost } from './remote-host.mjs';
import { PhoneApi } from './phone-api.mjs';
import { Alerts } from './alerts.mjs';
import { Arrangement } from './arrangement.mjs';
import { Mail } from './mail.mjs';
import { PhoneRelease } from './phone-release.mjs';
import { Traffic } from './traffic.mjs';
import { Files } from './files.mjs';
import { ProjectGroups } from '../project-groups.mjs';
import { REMOTE_MODES } from '../claude-remote-actions.mjs';
import { ClaudeRuntime } from '../runtime/claude-runtime.mjs';
import { countsAsWorking } from '../../public/background-work.mjs';
import { POLICY_DEFAULTS } from '../context-policy.mjs';
import { sessionKey } from '../management-store.mjs';
import { maintenanceView, maintenanceChoices } from '../../public/maintenance-view.mjs';
import { createWaker } from '../session-waker.mjs';

const PHONE_FOLDER = resolve(dirname(fileURLToPath(import.meta.url)), '../../phone');

// Reads the wrapper's stream of JSON lines.
async function* lines(body) {
  const decoder = new TextDecoder(); let rest = '';
  for await (const chunk of body) {
    rest += decoder.decode(chunk, { stream: true });
    const parts = rest.split('\n'); rest = parts.pop();
    for (const line of parts) if (line) yield JSON.parse(line);
    if (rest.length > 64 * 1024 * 1024) throw new Error('Line too long.');
  }
}
// How a session's view reaches its panel: a live stream, or the reason there is none.
export async function openLive(id, makeRuntime = session => new ClaudeRuntime(session)) {
  const runtime = makeRuntime(id);
  try { await runtime.connect(); } catch { return { state: 'offline' }; }
  const status = await runtime.status().catch(() => null);
  if (!status) return { state: 'offline' };
  if (status.capabilities?.live !== true) return { state: 'outdated', runtime: status };
  if (status.controlsEnabled !== true) return { state: 'not-allowed', runtime: status };
  const { endpoint, token, instanceId } = runtime.record, abort = new AbortController();
  const response = await fetch(`${endpoint}/live?sessionId=${id}`, { headers: { Authorization: `Bearer ${token}` }, signal: abort.signal });
  if (!response.ok) { abort.abort(); return { state: 'offline' }; }
  return { state: 'live', stream: lines(response.body), close: () => abort.abort(),
    act: input => runtime.request('/live', { sessionId: id, instanceId, ...input }) };
}

// Joins remote control to the running Plexus service.
export async function createRemote({ root, version, store, service, monitor, controller, publish, groups = new ProjectGroups(store), shutdown = null, programs = null, boxes = null, samples = () => [], backgroundWorking = async () => true, options = {} }) {
  const settings = await new RemoteStore(join(root, '.plexus', 'remote')).load();
  const snapshots = () => store.snapshotList().filter(s => s.session?.client === 'claude');
  const thresholds = session => { const own = store.getPolicy(session), usual = POLICY_DEFAULTS[session.client]; return { soft: own?.softPercent ?? usual?.softPercent ?? 50, hard: own?.hardPercent ?? usual?.hardPercent ?? 80, revision: own?.revision ?? 0 }; };
  const threshold = session => thresholds(session).hard;
  const claudeState = (s, stopped, counted) => {
    const activity = s.runtime?.activity;
    if (!s.runtime?.connected) return 'offline';
    // As on the management page: a maintenance that stopped on a problem waits for the user too.
    if (['waiting_permission', 'waiting_input'].includes(activity) || stopped) return 'waiting';
    if (activity === 'quota_limited') return 'limited';
    return activity === 'running' || countsAsWorking({ client: 'claude', monitoring: { runtime: s.runtime } }, counted) ? 'working' : 'idle';
  };
  const arrangement = new Arrangement({ store, groups, claudeState, thresholds, discover: () => service.sessions({ directories: store.directories(), maxAgeMs: 15000 }),
    onChange: async (type, device, id) => { await record(type, device, null); publish('groups', { id }); } });
  const sessions = async ({ all = false } = {}) => arrangement.sessions({ all, counted: await backgroundWorking() });
  const find = id => { const found = snapshots().find(s => s.session.id === id)?.session; if (!found) throw new Error('找不到这个会话。'); return found; };
  const record = (type, device, session) => settings.audit({ type, device: device.id, session }).catch(() => {});
  const alerts = new Alerts({ samples, thresholds, backgroundWorking, wanted: () => settings.enabled && settings.devices.some(d => d.alerts), onAlert: alert => api.alert(alert), onClosed: alert => api.alertClosed(alert), onIsland: rows => api.island(rows) });
  // A maintenance as its card on the management page shows it, with the same choices.
  const cycleView = s => {
    const cycle = s && service.publicCycle(store.activeCycle(s.session)); if (!cycle) return null;
    const view = maintenanceView(cycle, s.runtime ?? {});
    return { id: cycle.id, state: cycle.state, title: view.title, description: view.description, hint: view.actionHint ?? null, stages: view.stages, index: view.index, waits: view.paused || Boolean(view.primary), primary: view.primary, more: maintenanceChoices(cycle, view) };
  };
  // What Plexus adds to a session's status. It is asked for with every piece of
  // streamed text, so it is worked out again only after a change or two seconds.
  const extras = new Map(); let changes = 0;
  const extra = (id, runtime) => {
    const known = extras.get(id); if (known && known.runtime === runtime && known.changes === changes && Date.now() - known.at < 2000) return known.value;
    const s = store.getSnapshot({ client: 'claude', id }), queue = s ? store.queueStates().get(sessionKey(s.session)) || {} : {};
    const value = { autoCompact: Boolean(s) && store.getPolicy(s.session)?.enabled === true, threshold: s ? threshold(s.session) : null, thresholds: s ? thresholds(s.session) : null, cycle: cycleView(s),
      waitingMessages: Object.values(queue).reduce((sum, n) => sum + n, 0), heldMessages: queue.held ?? 0, connected: runtime?.connected === true };
    extras.delete(id); extras.set(id, { runtime, changes, at: Date.now(), value }); while (extras.size > 16) extras.delete(extras.keys().next().value);
    return value;
  };
  const waker = options.waker ?? createWaker();
  const mail = new Mail({ store, drain: key => service.mailbox.drain(key), onChange: id => { publish('message', { id }); api.changed(); } });
  const power = shutdown && { status: () => shutdown.status(), // What it is by then: the phone has heard of later changes already.
    async perform(input, device) { shutdown.perform(input, 'phone'); await record('shutdown-' + input.action, device, null); return shutdown.status(); } };
  const running = programs && { list: input => programs.list(input), choose: input => programs.choose(input),
    async close(input, device) { await record('programs-close', device, null); return programs.close(input); } };
  const traffic = new Traffic({ store, kindOf: id => settings.kindOf(id) });
  const files = new Files({ closed: [join(root, '.plexus')], projects: () => snapshots().map(s => s.session.cwd), parts: { get: () => store.getSetting('file-parts') ?? [], set: list => store.setSetting('file-parts', list) },
    onFile: (type, device, path, size) => void settings.audit({ type, device, path, size }).catch(() => {}), ...options.files });
  const api = new PhoneApi({
    sessions, arrangement, mail, power, programs: running, traffic, boxes, files: () => settings.files ? files : null, kind: (device, kind) => settings.setKind(device.id, kind), release: new PhoneRelease(options.phoneFolder ?? PHONE_FOLDER),
    alerts: { since: mark => alerts.since(mark), mark: n => alerts.mark(n), want: async (device, on) => { await settings.setAlerts(device.id, on); if (on && !alerts.states) await alerts.check(); } },
    about: () => ({ computer: host.name, plexus: version, modes: REMOTE_MODES, files: settings.files }),
    open: id => ({ transcript: async () => (await service.adapters.claude.find(id))?.transcriptPath ?? null, statImpl: async file => (await stat(file)).size,
      connect: options.openLive ? () => options.openLive(id) : () => openLive(id),
      extra: runtime => extra(id, runtime) }),
    maintenance: {
      async wake(id, device) {
        const session = find(id), now = await service.adapters.claude.find(id);
        if (now?.live) throw new Error('这个会话已经在电脑上运行，但没有接入 Plexus。请在电脑上处理。');
        await record('wake', device, id); return waker.wake(session);
      },
      async compact(id, device) { const session = find(id); await record('compact', device, id); await controller.startNow(session); publish('management', { client: 'claude', id }); return { status: 'started' }; },
      async stop(id, device) { const cycle = store.activeCycle(find(id)); if (!cycle) throw new Error('这个会话没有在整理上下文。'); await record('stop-compact', device, id); await controller.cancel(cycle.id, true); publish('management', { client: 'claude', id }); return { status: 'stopped' }; },
      async act(id, cycleId, action, device) {
        const session = find(id); if (store.activeCycle(session)?.id !== cycleId) throw new Error('这次整理已经有了变化，请看最新的状态。');
        await record('maintenance-' + action, device, id); await controller.act(cycleId, action); publish('management', { client: 'claude', id }); return {};
      },
      async held(id, action, count, device) {
        const session = find(id); await record('held-' + action, device, id);
        if (action === 'send') { const keys = store.releaseHeld(session); await Promise.all(keys.map(key => service.mailbox.drain(key))); }
        else for (const message of store.discardAllHeld(session, count)) publish('message', { id: message });
        publish('management', { client: 'claude', id }); return {};
      },
      async restart(input, device) {
        store.restartConfirmation.decide(input); await record('restart-' + input.action, device, null); publish('management', { restart: true });
        if (input.action === 'end') for (const key of store.readyTargets()) void service.mailbox.drain(key);
      },
      async thresholds(id, { soft, hard, revision }, device) {
        const session = find(id); if (revision !== thresholds(session).revision) throw new Error('电脑上刚改过这个设置，请看最新的数值再调。');
        store.savePolicy(session, { softPercent: soft, hardPercent: hard }); await record('thresholds', device, id); changes++; publish('management', { client: 'claude', id }); return { thresholds: thresholds(session) };
      },
      async mail(id, action, device) { const result = await mail.decide(id, action); await record('message-' + action, device, null); publish('management', { message: id }); return result; },
      async auto(id, enabled, device) { const session = find(id); await record(enabled ? 'auto-compact-on' : 'auto-compact-off', device, id); store.savePolicy(session, { enabled, mode: 'automatic' }); publish('management', { client: 'claude', id }); return { enabled }; },
    },
  });
  const host = new RemoteHost({ store: settings, version, connect: phone => api.connect(phone), onChange: () => publish('remote', {}), onTraffic: (...counted) => traffic.count(...counted), ...options.host });
  const perform = {
    enable: () => host.setEnabled(true), disable: () => host.setEnabled(false), login: ({ url, username, password }) => host.login({ url, username, password }), logout: () => host.logout(), password: input => host.changePassword(input),
    pair: async () => ({ pairing: await host.startPairing() }), 'cancel-pairing': () => host.cancelPairing(), 'remove-device': async ({ id }) => { traffic.save(); const removed = await host.removeDevice(id); await files.removed(id); return removed; }, // while it is known what it is
    files: async ({ on }) => { if (typeof on !== 'boolean') throw new Error('这个操作无效。'); settings.files = on; await settings.save(); if (!on) await files.close(); },
  };
  return {
    status: () => host.status(), traffic: input => traffic.report(input),
    async perform({ action, ...input }) { if (!Object.hasOwn(perform, action)) throw new Error('不支持的远程控制操作。'); const result = await perform[action](input); return { ...(result?.pairing ? result : {}), remote: host.status() }; },
    start: () => host.start(), changed() { changes++; api.changed(); alerts.changed(); }, message(event) { alerts.message(event); api.changed(); }, shutdownChanged() { api.shutdown(); }, close() { alerts.close(); api.close(); host.close(); traffic.save(); void files.close(); }, host, api, alerts, files,
  };
}
