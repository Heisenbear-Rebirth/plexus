// The Software Update page of Settings (desktop app only). The desktop app
// checks GitHub for new releases, downloads them in the background when
// automatic updates are on, and installs only when asked: "restart and
// update" here or in the tray, or quitting Plexus from the tray.
const time = value => {
  if (!value) return '';
  const date = new Date(value), today = new Date();
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' });
  return date.toDateString() === today.toDateString() ? '今天 ' + clock : date.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }) + ' ' + clock;
};

// What the page says and offers in each phase.
export function describeUpdate(state) {
  const current = 'Plexus ' + (state?.current || '');
  switch (state?.phase) {
    case 'unsupported': return { title: current, detail: '从源代码运行时不自动更新，请用 git pull 获取新版本。' };
    case 'checking': return { title: '正在检查更新…', detail: current, busy: true, action: { label: '正在检查', disabled: true } };
    case 'latest': return { title: 'Plexus 已是最新版本', detail: `${current} · 上次检查：${time(state.checkedAt)}`, action: { label: '检查更新', run: 'check' } };
    case 'available': return { title: `Plexus ${state.version} 可以更新`, detail: `当前是 ${current}。`, notes: true, action: { label: '下载更新', run: 'download', primary: true } };
    case 'downloading': return { title: `正在下载 Plexus ${state.version || ''}…`, detail: `${Math.max(0, state.percent || 0)}%`, progress: Math.max(0, state.percent || 0), notes: Boolean(state.version), action: { label: '正在下载', disabled: true } };
    case 'ready': return { title: `Plexus ${state.version} 已准备好`, detail: '重启 Plexus 即可完成更新；也可以等下次从托盘退出 Plexus 时再安装。', notes: true, action: { label: '立即重启并更新', run: 'install', primary: true } };
    case 'installing': return { title: '正在准备安装…', detail: '先停止 Plexus 服务，随后 Plexus 会关闭并在更新后重新打开。', busy: true, action: { label: '正在安装', disabled: true } };
    case 'error': return { title: '没能完成更新', detail: state.error || '', warn: true, action: { label: '重试', run: 'check' } };
    default: return { title: current, detail: '还没有检查过更新。', action: { label: '检查更新', run: 'check' } };
  }
}

export function mountUpdates(container, bridge) {
  const doc = container.ownerDocument;
  const make = (tag, className, text) => { const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  let state = null;

  const group = make('div', 'settings-group'); container.append(group);
  const status = make('div', 'setting-row update-status'), copy = make('div', 'update-copy');
  const title = make('strong'), detail = make('p'), bar = make('div', 'update-progress fold'), fill = make('span');
  const notes = make('a', 'text-button update-notes fold', '查看更新内容'); notes.hidden = bar.hidden = true; notes.target = '_blank'; notes.rel = 'noreferrer';
  bar.append(fill); bar.setAttribute('role', 'progressbar'); bar.setAttribute('aria-valuemin', '0'); bar.setAttribute('aria-valuemax', '100'); bar.setAttribute('aria-label', '下载进度');
  copy.append(title, detail, bar, notes);
  const action = make('button', 'button'); action.type = 'button';
  status.append(copy, action); group.append(status);

  const autoRow = make('div', 'setting-row'), autoCopy = make('div');
  autoCopy.append(make('strong', '', '自动更新'), make('p', '', '定期检查新版本，并在后台下载好。安装仍由你决定：点“立即重启并更新”，或下次从托盘退出 Plexus 时自动安装。'));
  const autoSwitch = make('button', 'switch'); autoSwitch.type = 'button'; autoSwitch.setAttribute('role', 'switch'); autoSwitch.setAttribute('aria-label', '自动更新');
  autoRow.append(autoCopy, autoSwitch); group.append(autoRow);

  container.append(make('p', 'settings-note', '更新从 GitHub 上的 Plexus 发布页下载，安装前会核对文件的 SHA-512。安装时会先停止 Plexus 服务、静默安装，再自动重新打开；正在进行的上下文维护会在重启后请你确认是否接续。快捷方式和“开机时启动”的选择保持不变。'));

  function render(next) {
    if (!next) return;
    state = next;
    const view = describeUpdate(state);
    title.textContent = view.title; detail.textContent = view.detail;
    detail.classList.toggle('warn', view.warn === true);
    status.classList.toggle('busy', view.busy === true);
    bar.hidden = !Number.isFinite(view.progress);
    if (!bar.hidden) { fill.style.setProperty('--progress', String(view.progress / 100)); bar.setAttribute('aria-valuenow', String(view.progress)); }
    notes.hidden = !(view.notes && state.notesUrl); if (!notes.hidden) notes.href = state.notesUrl;
    action.hidden = !view.action;
    if (view.action) {
      action.textContent = view.action.label; action.disabled = view.action.disabled === true;
      action.className = 'button' + (view.action.primary ? ' primary' : ''); action.dataset.run = view.action.run || '';
    }
    autoRow.hidden = state.supported === false;
    autoSwitch.setAttribute('aria-checked', String(state.auto === true));
  }
  action.addEventListener('click', async () => {
    const run = action.dataset.run;
    if (!run || action.disabled) return;
    action.disabled = true;
    const result = await (run === 'install' ? bridge.install() : run === 'download' ? bridge.download() : bridge.check()).catch(() => null);
    if (result && typeof result === 'object') render(result);
    else if (state) render(state);
  });
  autoSwitch.addEventListener('click', async () => {
    if (!state) return;
    autoSwitch.setAttribute('aria-checked', String(!state.auto));
    render(await bridge.setAuto(!state.auto).catch(() => null) || state);
  });
  bridge.onState(render);
  return {
    async visible(on) { if (on) render(await bridge.get().catch(() => null)); },
    get state() { return state; },
  };
}
