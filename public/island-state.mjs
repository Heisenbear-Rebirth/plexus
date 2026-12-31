// Which sessions the Dynamic Island shows, and in what state. Pure functions,
// shared by the island page and the tests.
import { countsAsWorking } from './background-work.mjs';
export const FRESH_MS = 120000, RECORD_FRESH_MS = 600000, IDLE_VISIBLE_MS = 3 * 3600000;
export const PRIORITY = { attention: 0, maintaining: 1, running: 2, quota: 3, paused: 4, idle: 5 };

// attention | maintaining | running | quota | paused | idle | null (not shown)
// A session waiting for its own background task counts as running, as on the
// management page, unless the user switched that off.
export function islandState(sample, now = Date.now(), backgroundWorking = true) {
  const runtime = sample.runtime || {}, usage = sample.usage || {}, session = sample.session || {};
  if (!(now - Date.parse(sample.observedAt) < FRESH_MS)) return null;
  if (sample.cycle) {
    // Maintenance runs inside the session, so a closed session has nothing to
    // show here; the management page keeps it until the session reopens. An
    // open one may wait for the user: after a restart, or when it stopped on
    // a problem. A user who typed into the session has paused it.
    if (!runtime.connected && !session.live) return null;
    if (sample.restartConsent === 'pending' || sample.cycle.state === 'needs_attention') return 'attention';
    if (sample.cycle.state === 'user_intervened') return 'paused';
    return 'maintaining';
  }
  let activity = null;
  if (runtime.connected) activity = runtime.activity;
  else if (session.live && session.nativeActivity) activity = session.nativeActivity;
  // A Codex CLI turn: unfinished and still being written to.
  else if (session.client === 'codex' && usage.recordedTurnState === 'task_started' && now - Date.parse(usage.recordedAt) < RECORD_FRESH_MS) activity = 'running';
  if (['waiting_permission', 'waiting_input', 'peer_pending'].includes(activity)) return 'attention';
  if (activity === 'running' || countsAsWorking({ client: session.client, monitoring: { runtime } }, backgroundWorking)) return 'running';
  if (['quota_limited', 'recovery_pending'].includes(activity) || runtime.quota) return 'quota';
  if (activity === 'idle' && (runtime.connected || session.live)) return 'idle';
  return null;
}
// The app a session can be brought up in, from what Plexus knows of it:
// Claude and Codex panels in VS Code, Grok Build, and Antigravity. Sessions in
// a terminal, OpenCode and the rest have no app to open; Plexus shows them.
export function clientApp(session) {
  if (!session || typeof session !== 'object') return null;
  if (session.client === 'claude' && session.entrypoint === 'claude-vscode') return { id: 'vscode', name: 'VS Code' };
  if (session.client === 'codex' && session.entrypoint === 'vscode') return { id: 'vscode', name: 'VS Code' };
  if (session.client === 'grok') return { id: 'grok', name: 'Grok Build' };
  if (session.client === 'antigravity') return { id: 'antigravity', name: 'Antigravity' };
  return null;
}
export function percentOf(usage) {
  if (Number.isFinite(usage?.usedPercent)) return usage.usedPercent;
  return usage?.usedTokens > 0 && usage?.contextWindowTokens > 0 ? usage.usedTokens / usage.contextWindowTokens * 100 : null;
}
// The words of the island, which phones show too.
export const CLIENT = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', grok: 'Grok Build', antigravity: 'Antigravity', desktop: 'Claude 桌面' };
export const STATE_LABEL = { attention: '等你确认', maintaining: '整理上下文', running: '工作中', quota: '等待额度', paused: '已暂停', idle: '空闲' };
export function relative(iso, now = Date.now()) {
  const minutes = Math.round((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return '刚刚'; if (minutes < 60) return minutes + ' 分钟前';
  const hours = Math.round(minutes / 60); return hours < 24 ? hours + ' 小时前' : Math.round(hours / 24) + ' 天前';
}
export function detailOf(entry) {
  const { sample, state } = entry;
  if (state === 'attention' && sample.cycle) return sample.restartConsent === 'pending' ? '项目重启后，等你确认是否接续维护' : '维护停下了，需要你处理';
  if (state === 'attention') return sample.runtime?.activity === 'waiting_permission' ? '等待权限确认' : '等待你的答复';
  if (state === 'paused') return '你接手了会话，维护已暂停';
  if (state === 'maintaining') return '正在保存进度并整理上下文';
  if (state === 'quota') return '额度不足，恢复后自动继续';
  if (state === 'running') return entry.percent === null ? '正在回复' : `上下文 ${Math.round(entry.percent)}%`;
  return relative(sample.session?.updatedAt || sample.observedAt);
}
// What an alert says below the session's name.
export function alertDetail(kind, entry, to = null) {
  if (kind === 'message') return `发给 ${to.name}${CLIENT[to.client] ? ' · ' + CLIENT[to.client] : ''}`;
  return `${CLIENT[entry.client] || ''} · ${kind === 'done' ? '这一轮已完成' : detailOf({ ...entry, state: kind })}`;
}
// Which sessions get a place: needs-you first, then maintenance, work, quota
// waits, and recently idle ones. The order they are shown in is keepOrder's.
// A session without a current reading shows its last one.
export function visibleSessions(samples, now = Date.now(), limit = 8, backgroundWorking = true) {
  const updated = entry => entry.sample.session?.updatedAt || entry.sample.observedAt;
  return samples.map(sample => ({ sample, state: islandState(sample, now, backgroundWorking), percent: percentOf(sample.usage || sample.lastUsage), address: sample.session?.address,
    name: sample.session?.name || '会话', client: sample.session?.client }))
    .filter(entry => entry.address && entry.state && (entry.state !== 'idle' || now - Date.parse(updated(entry)) < IDLE_VISIBLE_MS))
    .sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || String(updated(b)).localeCompare(String(updated(a))))
    .slice(0, limit);
}
// Rows keep their places: a session keeps the place it got when it first
// appeared, whatever its state or activity since, and a newcomer joins at the
// end. A session that drops out for a while gets its old place back if it
// returns within `forgetMs`. `order` (address → { rank, seen }) is kept by the
// caller between readings.
export function keepOrder(entries, order, now = Date.now(), forgetMs = 600000) {
  let next = 0;
  for (const slot of order.values()) next = Math.max(next, slot.rank + 1);
  for (const entry of entries) {
    const slot = order.get(entry.address);
    if (slot) slot.seen = now; else order.set(entry.address, { rank: next++, seen: now });
  }
  for (const [address, slot] of order) if (now - slot.seen > forgetMs) order.delete(address);
  return [...entries].sort((a, b) => order.get(a.address).rank - order.get(b.address).rank);
}
// A message between sessions worth showing on the island: one first seen
// now, sent in the last minute, between two named sessions.
export function messageAlert(event, seen, now = Date.now()) {
  if (!event?.id || !event.from?.address || !event.to?.address || seen.has(event.id)) return null;
  seen.add(event.id);
  if (seen.size > 200) seen.delete(seen.values().next().value);
  if (!(now - Date.parse(event.createdAt) < 60000) || ['failed', 'undelivered', 'held', 'discarded'].includes(event.status)) return null;
  return { from: event.from, to: event.to, external: event.external === true };
}
// What changed since the last reading: a turn that finished, a session that
// now needs you, a maintenance that started. The first reading raises nothing.
export function islandAlerts(previous, next) {
  if (!previous) return [];
  const alerts = [];
  for (const entry of next) {
    const before = previous.get(entry.address);
    if (entry.state === 'attention' && before !== 'attention') alerts.push({ kind: 'attention', entry, sticky: true });
    else if (entry.state === 'maintaining' && before !== 'maintaining') alerts.push({ kind: 'maintaining', entry, sticky: false });
    else if (entry.state === 'idle' && (before === 'running' || before === 'maintaining')) alerts.push({ kind: 'done', entry, sticky: false });
  }
  return alerts.sort((a, b) => Number(b.sticky) - Number(a.sticky));
}
