import { qrMatrix } from './qr.mjs';

// The Remote Control page of Settings: the switch, the relay login, and the
// paired phones. Secrets never reach this page, except the one-time pairing
// code while it is being shown.
export function describeRemote(status) {
  if (!status?.enabled) return { text: '已关闭。手机和 Mac 无法连接，配对过的设备保留。', tone: '' };
  switch (status.state) {
    case 'online': { const online = status.devices.filter(d => d.online).length; return { text: online ? `已连上服务器，${online} 台设备正在使用。` : '已连上服务器，等待设备连接。', tone: 'good' }; }
    case 'signed-out': return { text: status.error || '还没有登录服务器。', tone: status.error ? 'warn' : '' };
    case 'replaced': return { text: status.error, tone: 'warn' };
    default: return { text: status.error || '正在连接服务器…', tone: status.error ? 'warn' : '' };
  }
}
const when = value => value ? new Date(value).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : null;

export function mountRemote(container, { request, post, toast, confirm }) {
  const doc = container.ownerDocument;
  const make = (tag, className, text) => { const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const button = (label, className, run) => { const node = make('button', className, label); node.type = 'button'; node.addEventListener('click', run); return node; };
  const row = (title, detail, control) => { const node = make('div', 'setting-row'), copy = make('div'); const p = make('p', '', detail); copy.append(make('strong', '', title), p); node.append(copy); if (control) node.append(control); return { node, detail: p }; };
  let status = null, code = null, timer = null, busy = false;

  const main = make('div', 'settings-group'), toggle = make('button', 'switch');
  toggle.type = 'button'; toggle.setAttribute('role', 'switch'); toggle.setAttribute('aria-label', '远程控制');
  const top = row('远程控制', '', toggle); main.append(top.node); top.detail.setAttribute('role', 'status');
  const error = make('div', 'notice error fold'); error.setAttribute('role', 'alert'); error.hidden = true;

  let traffic = null; const trafficPlace = make('div');
  const server = make('section', 'remote-section fold'), devices = make('section', 'remote-section fold'), pairing = make('div', 'settings-group remote-pairing fold');
  container.append(make('p', 'settings-pane-description', '在手机或 Mac 上查看和操作这台电脑上的 Claude 会话。电脑主动连到你的服务器，不开放任何端口；内容在两端之间加密，服务器看不到。'),
    main, error, server, devices, make('p', 'settings-note', '配对过的设备可以给会话发消息、批准 Claude 的操作，等于能在这台电脑上执行命令。设备丢失时，请在这里移除它，它会立即失去全部访问。它们不能把会话切换到“绕过权限”。没有配对的设备什么都访问不了。'), trafficPlace);

  // Signing in to the relay.
  const form = make('form', 'settings-group remote-login fold'), fields = {};
  for (const [name, label, type, hint] of [['url', '服务器域名', 'text', '例如 plexus.example.com'], ['username', '用户名', 'text', ''], ['password', '密码', 'password', '']]) {
    const input = make('input', 'text-input'); input.type = type; input.name = name; input.placeholder = hint; input.required = true; input.autocomplete = name === 'password' ? 'current-password' : 'off'; input.spellcheck = false;
    const caption = make('label', 'field-label', label); caption.append(input); fields[name] = input; form.append(caption);
  }
  // A message under the field it is about; the same place holds the hint before.
  const hinted = (input, hint) => { const node = make('span', 'field-hint', hint); node.id = 'remote-hint-' + input.name; input.setAttribute('aria-describedby', node.id); input.parentElement.append(node);
    return text => { node.textContent = text || hint; node.className = 'field-hint' + (text ? ' error' : ''); if (text) { input.setAttribute('aria-invalid', 'true'); input.focus(); } else input.removeAttribute('aria-invalid'); }; };
  const signIn = make('button', 'button primary', '登录'); signIn.type = 'submit'; const actions = make('div', 'remote-actions'); actions.append(signIn); form.append(actions);
  const signedIn = make('div', 'settings-group fold'), account = row('', '', make('div', 'remote-account')); signedIn.append(account.node);
  const change = button('修改密码', 'button quiet', () => openPassword(true)); account.node.lastChild.append(change, button('退出登录', 'button quiet', () => run({ action: 'logout' }, '已退出服务器')));
  // Changing the password of the server account.
  const password = make('form', 'settings-group remote-login fold'), secrets = {}, say = {}; password.hidden = true;
  for (const [name, label, hint, fill] of [['current', '当前密码', '', 'current-password'], ['next', '新密码', '至少 8 位', 'new-password'], ['again', '再输入一次新密码', '', 'new-password']]) {
    const input = make('input', 'text-input'); input.type = 'password'; input.name = name; input.autocomplete = fill;
    const caption = make('label', 'field-label', label); caption.append(input); secrets[name] = input; say[name] = hinted(input, hint); password.append(caption);
    input.addEventListener('input', () => say[name](''));
  }
  const others = make('button', 'switch'); others.type = 'button'; others.setAttribute('role', 'switch'); others.setAttribute('aria-checked', 'false'); others.setAttribute('aria-label', '让其他设备重新登录');
  others.addEventListener('click', () => others.setAttribute('aria-checked', String(others.getAttribute('aria-checked') !== 'true')));
  const savePassword = make('button', 'button primary', '修改密码'), passwordActions = make('div', 'remote-actions'); savePassword.type = 'submit';
  passwordActions.append(button('取消', 'button quiet', () => openPassword(false)), savePassword); password.append(row('让其他设备重新登录', '怀疑密码泄露时打开。手机和 Mac 要用新密码重新登录。', others).node, passwordActions);
  function openPassword(open) { password.hidden = !open; change.hidden = open; if (open) { secrets.current.focus(); savePassword.scrollIntoView({ block: 'nearest' }); } else { password.reset(); others.setAttribute('aria-checked', 'false'); for (const show of Object.values(say)) show(''); change.focus(); } }
  // Once it has unfolded, all of it is brought into view.
  password.addEventListener('transitionend', event => { if (event.target === password && event.propertyName === 'block-size' && !password.hidden) password.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
  password.addEventListener('submit', async event => {
    event.preventDefault(); for (const show of Object.values(say)) show('');
    if (!secrets.current.value) return say.current('请输入当前密码');
    if ([...secrets.next.value].length < 8) return say.next('至少 8 位');
    if (secrets.next.value === secrets.current.value) return say.next('和当前密码相同');
    if (secrets.again.value !== secrets.next.value) return say.again('两次输入不一致');
    if (await run({ action: 'password', current: secrets.current.value, next: secrets.next.value, signOutOthers: others.getAttribute('aria-checked') === 'true' }, '密码已修改')) openPassword(false);
    else if (!error.hidden && /当前密码/.test(error.textContent)) { say.current(error.textContent); fail(''); }
  });
  server.append(make('h4', 'settings-section-title', '服务器'), form, signedIn, password);

  // Nothing of this shows before the first answer says what there is.
  for (const part of [server, devices, form, signedIn, pairing]) part.hidden = true;
  const list = make('div', 'settings-group fold'), add = button('配对新设备', 'button', () => pair());
  const filesGroup = make('div', 'settings-group'), filesSwitch = make('button', 'switch'); filesSwitch.type = 'button'; filesSwitch.setAttribute('role', 'switch'); filesSwitch.setAttribute('aria-label', '访问文件');
  filesSwitch.addEventListener('click', () => run({ action: 'files', on: !status.files }));
  filesGroup.append(row('访问文件', '配对过的设备可以查看、下载这台电脑上的文件，也可以存入新文件。不会覆盖或删除已有的文件，传输全程加密。', filesSwitch).node);
  devices.append(make('h4', 'settings-section-title', '手机和 Mac'), list, pairing, filesGroup);
  const picture = make('div', 'remote-qr'), left = make('p', 'settings-note'), copy = button('复制配对码', 'text-button', async () => { try { await navigator.clipboard.writeText(code.code); toast('配对码已复制，十分钟内有效'); } catch { fail('无法复制，请扫码。'); } });
  const steps = make('div', 'remote-steps'), guide = make('ol'); for (const text of ['在手机或 Mac 上打开 Plexus，登录同一个服务器和账号。', '手机点“扫码配对”，对准这个二维码。', 'Mac 点“输入配对码”，粘贴从这里复制的配对码。']) guide.append(make('li', '', text));
  const buttons = make('div', 'remote-actions'); buttons.append(copy, button('取消', 'button', () => run({ action: 'cancel-pairing' })));
  steps.append(guide, left, buttons); pairing.append(picture, steps);

  const fail = text => { if (text) error.textContent = text; error.hidden = !text; }; // The words stay while it folds away.
  async function run(input, done) {
    if (busy) return; busy = true; fail(''); render();
    try { status = (await post('/api/remote', input)).remote; if (done) toast(done); return true; } catch (e) { fail(e.message); return false; } finally { busy = false; render(); }
  }
  async function pair() {
    if (busy) return; busy = true; fail(''); render();
    try { const result = await post('/api/remote', { action: 'pair' }); status = result.remote; code = result.pairing; draw(code.code); } catch (e) { fail(e.message); } finally { busy = false; render(); }
  }
  function draw(text) {
    const matrix = qrMatrix(text), size = matrix.length + 8, NS = 'http://www.w3.org/2000/svg', svg = doc.createElementNS(NS, 'svg'), path = doc.createElementNS(NS, 'path');
    svg.setAttribute('viewBox', `0 0 ${size} ${size}`); svg.setAttribute('role', 'img'); svg.setAttribute('aria-label', '配对二维码'); svg.setAttribute('shape-rendering', 'crispEdges');
    path.setAttribute('d', matrix.flatMap((line, y) => line.map((dark, x) => dark ? `M${x + 4} ${y + 4}h1v1h-1z` : '')).join('')); svg.append(path); picture.replaceChildren(svg);
  }
  function tick() {
    const seconds = code ? Math.max(0, Math.round((Date.parse(code.expiresAt) - Date.now()) / 1000)) : 0;
    left.textContent = `只能用一次，${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')} 后失效。`;
    if (code && !seconds) { code = null; render(); }
  }
  function render() {
    if (!status) return;
    const view = describeRemote(status); top.detail.textContent = view.text; top.detail.className = view.tone ? 'remote-' + view.tone : '';
    toggle.setAttribute('aria-checked', String(status.enabled)); toggle.disabled = busy;
    form.hidden = Boolean(status.relay); signedIn.hidden = !status.relay; server.hidden = devices.hidden = !status.enabled; traffic?.show(status.enabled);
    if (status.relay) { account.node.querySelector('strong').textContent = status.relay.url.replace(/^https:\/\//, ''); account.detail.textContent = '账号 ' + status.relay.username; }
    if (!status.pairing) code = null;
    savePassword.disabled = busy; if (!status.relay) password.hidden = true;
    signIn.disabled = busy; add.disabled = busy || status.state !== 'online';
    list.replaceChildren(...status.devices.map(d => row(d.name, d.online ? '正在使用' : d.lastSeenAt ? `上次使用：${when(d.lastSeenAt)}` : `${when(d.addedAt)} 配对，还没有使用过`, button('移除', 'button danger', async () => {
      if (await confirm('移除“' + d.name + '”？', '它会立即断开，之后需要重新配对才能连接。', '移除')) await run({ action: 'remove-device', id: d.id }, '已移除'); })).node),
      row(status.devices.length ? '再加一台' : '还没有配对的设备', status.state === 'online' ? '会显示一个只能用一次的二维码，也可以复制成文字。' : '连上服务器后才能配对。', add).node);
    pairing.hidden = !code; list.hidden = Boolean(code); filesGroup.hidden = Boolean(code) || status.files === undefined; filesSwitch.setAttribute('aria-checked', String(status.files === true)); filesSwitch.disabled = busy;
    clearInterval(timer); if (code) { tick(); timer = setInterval(tick, 1000); }
  }
  // A Plexus that was updated but not restarted does not have the traffic yet; the rest works without it.
  async function loadTraffic() { try { if (!traffic) { traffic = (await import('./traffic-pane.mjs')).mountTraffic(doc, { request }); trafficPlace.append(traffic.node); } await traffic.load(); } catch { /* not there */ } }
  async function load() { try { [{ remote: status }] = await Promise.all([request('/api/remote'), loadTraffic()]); render(); } catch (e) { fail(e.message); } }
  toggle.addEventListener('click', () => run({ action: status?.enabled ? 'disable' : 'enable' }));
  form.addEventListener('submit', async event => { event.preventDefault(); if (await run({ action: 'login', url: fields.url.value, username: fields.username.value, password: fields.password.value }, '已登录服务器')) form.reset(); });
  return { load, refresh: load };
}
