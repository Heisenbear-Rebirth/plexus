const names = { claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode', grok: 'Grok Build', antigravity: 'Antigravity' };
export function connectionGuidance({ client, directory = null, status }) {
  const app = names[client] || client;
  const base = { title: '连接 ' + (client === 'claude' ? 'Claude' : app), scope: directory?.label || directory?.path || '所有项目共用此连接',
    steps: [], primary: { action: 'recheck', label: '检查连接' }, note: '' };
  if (status.reason === 'service_offline') return { ...base, summary: 'Plexus 暂时没有连接。', steps: [
    { title: '打开 Plexus', text: '使用“启动项目”打开管理服务，随后回到这里检查连接。' },
  ] };
  if (status.reason === 'directory_error') return { ...base, summary: '找不到这个项目文件夹。', primary: { action: 'settings', label: '查看项目设置' },
    steps: [{ title: '确认项目位置', text: '检查文件夹所在的磁盘是否已连接；项目移动后，请添加它的新位置。' }] };
  if (status.reason === 'claude_reopen') return { ...base, summary: 'Claude 已连接，更新将在重新打开后生效。',
    steps: [{ title: '在合适时机重新打开面板', text: '等当前任务结束后，重新打开这个项目的 Claude 面板。Plexus 会自动识别，无需重复设置。' }] };
  if (status.reason === 'claude_recovery') return { ...base, summary: 'Claude 已连接，自动接续暂缓。',
    primary: { action: 'done', label: '明白了' },
    steps: [{ title: '查看会话中的具体等待原因', text: '系统正在核对上次中断的任务和当前设置。连接已经建立，无需重复连接；是否需要操作会显示在会话状态中。' }] };
  if (status.reason === 'ready') return { ...base, summary: status.connected ? `${status.connected} 个会话已连接，可以正常使用。` : `${app} 已连接，可以正常使用。`,
    primary: { action: 'done', label: '完成' } };
  if (client === 'claude' && status.reason === 'claude_access') return { ...base, summary: '这个项目尚未允许 Claude 连接。',
    primary: { action: 'settings', label: '打开项目设置' },
    steps: [{ title: '允许 Claude 连接', text: '在项目设置中打开“允许 Claude 连接”，然后在 VS Code 中打开这个项目的 Claude 面板。' }],
    note: directory?.recursive ? '子文件夹中的项目需要分别允许连接。' : '' };
  if (status.reason === 'checking') return { ...base, summary: '正在等待最新连接状态。',
    steps: [{ title: '保持会话打开', text: `请保持 ${app} 中的项目和会话打开，然后检查连接。` }] };
  if (client === 'claude') return { ...base, summary: '项目已允许连接，正在等待 Claude 面板。', steps: [
    { title: '打开项目中的会话', text: '在 VS Code 中打开这个项目，再打开要使用的 Claude 会话。' },
    { title: '仍未连接时重新打开面板', text: '等当前任务结束后，关闭并重新打开该 Claude 面板，然后检查连接。' },
  ] };
  if (client === 'codex' && status.reason === 'codex_cli') return { ...base, summary: '找不到 Codex 命令行程序，暂时无法给 Codex 发消息。',
    steps: [{ title: '安装或指定 Codex CLI', text: '安装 Codex CLI 并确保 codex 在 PATH 中；也可以在启动 Plexus 前把环境变量 PLEXUS_CODEX_BIN 设为 codex 可执行文件的完整路径。然后回到这里检查连接。' }] };
  if (client === 'codex') return { ...base, summary: 'Codex 已就绪，请打开要使用的会话。',
    steps: [{ title: '打开 Codex 中的项目和会话', text: '保持 Codex 桌面应用打开，并进入这个项目中已有的会话。连接建立后会自动显示在这里。' }] };
  if (client === 'grok') return { ...base, summary: '正在等待 Grok Build 中的项目会话。', steps: [
    { title: '接入 Grok Build', text: '在 设置 → 连接 里点“接入 Grok Build”。Plexus 会在你的 Grok Build 配置里加入钩子和 MCP 服务器，可以随时撤销。' },
    { title: '在 Grok Build 里发一条消息', text: '打开这个项目，在要使用的会话里发一条消息。会话第一次运行后就会出现在这里；已打开的窗口可能需要重新加载一次才会读到新配置。' },
  ], note: 'Grok Build 无法被外部唤醒：发给它的消息会在它一轮结束时，或你下次给它发消息时送达。' };
  if (client === 'antigravity') return { ...base, summary: '正在等待 Antigravity 中的项目会话。', steps: [
    { title: '接入 Antigravity', text: '在 设置 → 连接 里点“接入 Antigravity”。Plexus 会在 Antigravity 的 MCP 配置里加入 plexus 服务器，可以随时撤销。' },
    { title: '打开 Antigravity', text: '保持 Antigravity 运行。属于这个项目文件夹的会话会自动出现在这里；不属于任何 Antigravity 项目的会话不会显示。' },
  ], note: '发给 Antigravity 会话的消息会立即送达：空闲时唤醒它，工作中则在当前步骤完成后读取。Antigravity 关闭时，消息会保留到它再次打开。' };
  return { ...base, summary: '正在等待 OpenCode 中的项目会话。', steps: [
    { title: '打开对应项目', text: '在你平时使用的 OpenCode 中打开这个项目及已有会话，连接后这里会自动更新。' },
    { title: '更新后重新打开', text: '如果刚更新过 Plexus，等当前任务结束后重新打开 OpenCode，再检查连接。' },
  ] };
}
