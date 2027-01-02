// The Programs page of Settings: what is open on this computer and what is in
// its tray, to close or to end at any time, the way the close button does.
export function mountPrograms(container, { request, post, toast, confirm }) {
  const doc = container.ownerDocument;
  const make = (tag, className, text) => { const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const windows = make('div', 'settings-group program-list'), tray = make('div', 'settings-group program-list'), trayBox = make('section', 'program-section'), status = make('p', 'settings-note warn fold'); status.setAttribute('role', 'status'); status.hidden = true;
  const again = make('button', 'button', '刷新'), heading = make('div', 'program-heading'); again.type = 'button'; heading.append(make('h3', 'settings-section-title', '打开的窗口'), again);
  trayBox.append(make('h3', 'settings-section-title', '托盘里的程序'), tray, make('p', 'settings-note', '退出是请程序自己结束，它可以不答应，比如安全软件。关机前先退出哪些，在“关机”一页里选。'));
  container.append(make('p', 'settings-pane-description', '随时关闭打开的窗口，或退出托盘里的程序。和点关闭按钮一样，不强制结束，没保存的内容会先问你。配对过的手机和 Mac 上也有这一页。'), heading, windows, status, trayBox);
  const say = text => { status.textContent = text; status.hidden = !text; };
  const title = w => w.title.endsWith(' - ' + w.name) ? w.title.slice(0, -w.name.length - 3) : w.title;
  const left = ({ name, state }) => state === 'closed' ? '' : state === 'system' ? `“${name}”以管理员身份运行，请直接在它的窗口上关闭。` : `“${name}”还没有关闭，可能在等你保存或确认，或者不允许这样退出。`;

  function row(program, name, detail, action, run) {
    const node = make('div', 'setting-row'), picture = make('span', 'program-icon'), copy = make('div'), button = make('button', 'button', action); button.type = 'button'; button.setAttribute('aria-label', `${action} ${name}`);
    if (program.icon) { const image = make('img'); image.src = 'data:image/png;base64,' + program.icon; image.alt = ''; picture.append(image); }
    copy.append(make('strong', '', name)); if (detail) copy.append(make('p', '', detail));
    button.addEventListener('click', async () => { button.disabled = true; try { await run(); } catch (error) { toast(error.message); } button.disabled = false; });
    node.append(picture, copy, button); return node;
  }
  async function close(program, sessions = []) {
    const busy = sessions.filter(s => s.busy), names = list => list.map(s => `“${s.name}”`).join('、');
    if (sessions.length && !await confirm({ title: '关闭这个窗口？', message: busy.length ? `${names(busy)}还没有结束，关闭会中断${busy.length === 1 ? '它' : '它们'}。` : `${names(sessions)}会一起关闭。`, action: busy.length ? '仍然关闭' : '关闭' })) return;
    const { results } = await post('/api/programs', { action: 'close', ids: [program.id], despite: busy.length > 0 }); say(left(results[0])); await load();
  }
  function render(found) {
    windows.replaceChildren(...found.windows.map(w => { const name = title(w), busy = w.sessions.filter(s => s.busy).length; return row(w, name, [name === w.name ? '' : w.name, busy ? `${busy} 个会话还没有结束` : ''].filter(Boolean).join(' · '), '关闭', () => close(w, w.sessions)); }));
    if (!found.windows.length) windows.append(make('p', 'program-none', '没有打开的窗口'));
    tray.replaceChildren(...found.tray.map(t => row(t, t.name, t.open ? '窗口开着，退出时会一起关闭' : '', '退出', () => close(t)))); trayBox.hidden = !found.tray.length;
  }
  async function load() { try { render(await request('/api/programs')); } catch (error) { toast(error.message); } }
  again.addEventListener('click', async () => { again.disabled = true; say(''); await load(); again.disabled = false; });
  return { load: () => { say(''); return load(); } };
}
