// The Shutdown page of Settings: off once all work is done, or off now. The
// service keeps the switch, so a phone and the tray show the same one.
export function mountPower(container, { request, post, toast }) {
  const doc = container.ownerDocument;
  const make = (tag, className, text) => { const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const row = (title, detail, control) => { const node = make('div', 'setting-row'), copy = make('div'), p = make('p', '', detail); copy.append(make('strong', '', title), p); node.append(copy, control); return { node, title: copy.firstChild, detail: p }; };
  let busy = false;
  const toggle = make('button', 'switch'); toggle.type = 'button'; toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-label', '任务全部结束后关机');
  const now = make('button', 'button', '关机'); now.type = 'button';
  const after = row('任务全部结束后关机', '', toggle), at = row('现在关机', '先倒计时 60 秒，期间可以取消。', now), group = make('div', 'settings-group'); group.append(after.node, at.node);
  after.detail.setAttribute('role', 'status');
  const note = make('p', 'settings-note warn fold'); note.setAttribute('role', 'status'); note.hidden = true;
  container.append(make('p', 'settings-pane-description', '关机前会弹出提示并倒计时 60 秒。没有取消的话，先正常退出 VS Code、ChatGPT、Antigravity、Grok Build 和 Plexus，全部退出后再关机。'), group, note,
    make('p', 'settings-note', '不会强制结束任何应用。如果有应用在等你保存文件或确认，电脑就不关机，并在这里和配对过的设备上说明是哪一个。“任务全部结束”指 Plexus 能看到的会话都没有在工作、没有等你处理，也没有在等额度恢复；开关用过一次后自动关闭，重新启动电脑后也是关闭的。'));

  function render(status) {
    const { view } = status, going = status.phase !== 'off';
    toggle.setAttribute('aria-checked', String(status.afterWork)); toggle.disabled = busy || !status.available && !status.afterWork;
    after.detail.textContent = status.afterWork && !going ? view.detail : '所有会话都完成后关机，只执行一次。';
    at.title.textContent = going ? view.title : '现在关机'; at.detail.textContent = going ? view.detail : '先倒计时 60 秒，期间可以取消。';
    now.textContent = going ? '取消关机' : '关机'; now.dataset.action = going ? 'cancel' : 'now'; now.disabled = busy || status.phase === 'leaving' || !going && !status.available;
    const say = !status.available ? '需要打开 Plexus 桌面应用才能关机：由它显示提示并退出各个应用。' : status.result ? view.title + '：' + view.detail : '';
    if (say) note.textContent = say; note.hidden = !say;
  }
  async function load() { try { render((await request('/api/shutdown')).shutdown); } catch (error) { toast(error.message); } }
  async function act(input) { busy = true; toggle.disabled = now.disabled = true; let status = null; try { status = (await post('/api/shutdown', input)).shutdown; } catch (error) { toast(error.message); } busy = false; if (status) render(status); else await load(); }
  toggle.addEventListener('click', () => act({ action: 'after-work', enabled: toggle.getAttribute('aria-checked') !== 'true' }));
  now.addEventListener('click', () => act({ action: now.dataset.action }));
  return { load };
}
