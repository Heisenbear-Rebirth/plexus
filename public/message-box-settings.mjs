// The switch for the message boxes of the Claude panels, next to the other
// Claude settings: what is written there and not sent is kept, and is the same
// on a phone and a Mac (src/message-box.mjs).
export function setupMessageBoxSettings({ request, post, toast, getConfig, toggle = document.getElementById('message-box') }) {
  const render = () => toggle.setAttribute('aria-checked', String(getConfig()?.claudeMessageBox !== false));
  async function load() {
    render();
    try { getConfig().claudeMessageBox = (await request('/api/config')).claudeMessageBox !== false; render(); } catch { /* keep the loaded value */ }
  }
  toggle.addEventListener('click', async () => {
    const enabled = toggle.getAttribute('aria-checked') !== 'true';
    toggle.disabled = true;
    try {
      getConfig().claudeMessageBox = (await post('/api/claude-message-box', { enabled })).claudeMessageBox !== false;
      render(); toast(enabled ? '输入框会保存并同步，重新打开会话后生效' : '不再保存输入框，已存的草稿已清除');
    } catch (error) { toast(error.message); } finally { toggle.disabled = false; }
  });
  return { load };
}
