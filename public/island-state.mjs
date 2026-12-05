// Which sessions the Dynamic Island shows, and in what state. Pure functions,
// shared by the island page and the tests.
export const FRESH_MS = 120000, RECORD_FRESH_MS = 600000, IDLE_VISIBLE_MS = 3 * 3600000;
export const PRIORITY = { attention: 0, maintaining: 1, running: 2, quota: 3, paused: 4, idle: 5 };

// attention | maintaining | running | quota | paused | idle | null (not shown)
export function islandState(sample, now = Date.now()) {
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
  if (activity === 'running') return 'running';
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
// Needs-you first, then maintenance, work, quota waits, and recently idle ones.
export function visibleSessions(samples, now = Date.now(), limit = 8) {
  const updated = entry => entry.sample.session?.updatedAt || entry.sample.observedAt;
  return samples.map(sample => ({ sample, state: islandState(sample, now), percent: percentOf(sample.usage), address: sample.session?.address,
    name: sample.session?.name || '会话', client: sample.session?.client }))
    .filter(entry => entry.address && entry.state && (entry.state !== 'idle' || now - Date.parse(updated(entry)) < IDLE_VISIBLE_MS))
    .sort((a, b) => PRIORITY[a.state] - PRIORITY[b.state] || String(updated(b)).localeCompare(String(updated(a))))
    .slice(0, limit);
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
