import { stat } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { RemoteStore } from './remote-store.mjs';
import { RemoteHost } from './remote-host.mjs';
import { PhoneApi } from './phone-api.mjs';
import { Alerts } from './alerts.mjs';
import { REMOTE_MODES } from '../claude-remote-actions.mjs';
import { ClaudeRuntime } from '../runtime/claude-runtime.mjs';
import { countsAsWorking } from '../../public/background-work.mjs';
import { POLICY_DEFAULTS } from '../context-policy.mjs';
import { maintenanceView } from '../../public/maintenance-view.mjs';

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
export async function createRemote({ root, version, store, service, monitor, controller, publish, samples = () => [], backgroundWorking = async () => true, options = {} }) {
  const settings = await new RemoteStore(join(root, '.plexus', 'remote')).load();
  const snapshots = () => store.snapshotList().filter(s => s.session?.client === 'claude');
  const stopped = s => store.activeCycle(s.session)?.state === 'needs_attention', threshold = session => store.getPolicy(session)?.hardPercent ?? POLICY_DEFAULTS.claude?.hardPercent ?? 80;
  const state = (s, counted) => {
    const activity = s.runtime?.activity;
    if (!s.runtime?.connected) return 'offline';
    // As on the management page: a maintenance that stopped on a problem waits for the user too.
    if (['waiting_permission', 'waiting_input'].includes(activity) || stopped(s)) return 'waiting';
    if (activity === 'quota_limited') return 'limited';
    return activity === 'running' || countsAsWorking({ client: 'claude', monitoring: { runtime: s.runtime } }, counted) ? 'working' : 'idle';
  };
  const sessions = async () => {
    const counted = await backgroundWorking(), cutoff = Date.now() - 30 * 24 * 3600e3;
    return snapshots().filter(s => s.runtime?.connected || Date.parse(s.session.updatedAt || 0) > cutoff)
      .map(s => ({ id: s.session.id, name: s.session.name || '未命名会话', folder: basename(String(s.session.cwd || '').replaceAll('\\', '/')), state: state(s, counted), updatedAt: s.session.updatedAt ?? null,
        percent: s.usage?.usedPercent ?? s.runtime?.usage?.usedPercent ?? null, model: s.runtime?.model ?? null, maintaining: Boolean(store.activeCycle(s.session)) && !stopped(s), stopped: stopped(s), threshold: threshold(s.session) }))
      .sort((a, b) => (a.state === 'offline') - (b.state === 'offline') || String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(0, 200);
  };
  const find = id => { const found = snapshots().find(s => s.session.id === id)?.session; if (!found) throw new Error('找不到这个会话。'); return found; };
  const record = (type, device, session) => settings.audit({ type, device: device.id, session }).catch(() => {});
  const alerts = new Alerts({ samples, backgroundWorking, wanted: () => settings.enabled && settings.devices.some(d => d.alerts), onAlert: alert => api.alert(alert), onClosed: alert => api.alertClosed(alert), onIsland: rows => api.island(rows) });
  const api = new PhoneApi({
    sessions,
    alerts: { since: mark => alerts.since(mark), mark: n => alerts.mark(n), want: async (device, on) => { await settings.setAlerts(device.id, on); if (on && !alerts.states) await alerts.check(); } },
    about: () => ({ computer: host.name, plexus: version, modes: REMOTE_MODES }),
    open: id => ({ transcript: async () => (await service.adapters.claude.find(id))?.transcriptPath ?? null, statImpl: async file => (await stat(file)).size,
      connect: options.openLive ? () => options.openLive(id) : () => openLive(id),
      extra: runtime => { const s = snapshots().find(x => x.session.id === id), cycle = s && service.publicCycle(store.activeCycle(s.session)), policy = s && store.getPolicy(s.session);
        return { autoCompact: policy?.enabled === true, threshold: s ? threshold(s.session) : null, cycle: cycle ? { id: cycle.id, state: cycle.state, title: maintenanceView(cycle, runtime ?? {}).title } : null, waitingMessages: s ? Object.values(store.queueStates().get('claude:' + id) || {}).reduce((sum, n) => sum + n, 0) : 0, connected: runtime?.connected === true }; } }),
    maintenance: {
      async compact(id, device) { const session = find(id); await record('compact', device, id); await controller.startNow(session); publish('management', { client: 'claude', id }); return { status: 'started' }; },
      async stop(id, device) { const cycle = store.activeCycle(find(id)); if (!cycle) throw new Error('这个会话没有在整理上下文。'); await record('stop-compact', device, id); await controller.cancel(cycle.id, true); publish('management', { client: 'claude', id }); return { status: 'stopped' }; },
      async auto(id, enabled, device) { const session = find(id); await record(enabled ? 'auto-compact-on' : 'auto-compact-off', device, id); store.savePolicy(session, { enabled, mode: 'automatic' }); publish('management', { client: 'claude', id }); return { enabled }; },
    },
  });
  const host = new RemoteHost({ store: settings, version, connect: phone => api.connect(phone), onChange: () => publish('remote', {}), ...options.host });
  const perform = {
    enable: () => host.setEnabled(true), disable: () => host.setEnabled(false), login: ({ url, username, password }) => host.login({ url, username, password }), logout: () => host.logout(), password: input => host.changePassword(input),
    pair: async () => ({ pairing: await host.startPairing() }), 'cancel-pairing': () => host.cancelPairing(), 'remove-device': ({ id }) => host.removeDevice(id),
  };
  return {
    status: () => host.status(),
    async perform({ action, ...input }) { if (!Object.hasOwn(perform, action)) throw new Error('不支持的远程控制操作。'); const result = await perform[action](input); return { ...(result?.pairing ? result : {}), remote: host.status() }; },
    start: () => host.start(), changed() { api.changed(); alerts.changed(); }, message: event => alerts.message(event), close() { alerts.close(); api.close(); host.close(); }, host, api, alerts,
  };
}
