const $ = id => document.getElementById(id);

// A Claude session counts as working while a background task it started is
// still open, unless the user switched that off. Only the page reads this; the
// session's own activity, maintenance and compaction rules do not change.
export function countsAsWorking(session, enabled) {
  const runtime = session?.monitoring?.runtime;
  return enabled === true && session?.client === 'claude' && runtime?.connected === true
    && runtime.activity === 'idle' && runtime.backgroundTasks > 0;
}

// The switch lives in the Claude settings page next to the peer switch.
export function setupBackgroundSettings({ request, post, toast, getConfig }) {
  const toggle = $('background-working');
  const render = () => toggle.setAttribute('aria-checked', String(getConfig()?.claudeBackgroundTasksWorking !== false));
  async function load() {
    render();
    // Another window may have changed the switch since this page loaded.
    try { getConfig().claudeBackgroundTasksWorking = (await request('/api/config')).claudeBackgroundTasksWorking !== false; render(); } catch { /* keep the loaded value */ }
  }
  toggle.addEventListener('click', async () => {
    const enabled = toggle.getAttribute('aria-checked') !== 'true';
    toggle.disabled = true;
    try {
      getConfig().claudeBackgroundTasksWorking = (await post('/api/claude-background-working', { enabled })).claudeBackgroundTasksWorking !== false;
      render(); toast(enabled ? '后台任务将计入工作中' : '后台任务不再计入工作中');
    } catch (error) { toast(error.message); } finally { toggle.disabled = false; }
  });
  return { load };
}
