// The countdown window. The service holds the clock; this draws it and passes
// the user's answer on.
const $ = id => document.getElementById(id);
let csrf = null, status = null, until = 0, busy = false, spoken = '';
const request = async (path, options) => { const response = await fetch(path, options), result = await response.json(); if (!response.ok) throw new Error(result.error); return result; };
const act = async action => {
  if (busy) return; busy = true; render();
  try { csrf ??= (await request('/api/config')).csrfToken; status = (await request('/api/shutdown', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Plexus-UI': csrf }, body: JSON.stringify({ action }) })).shutdown; }
  catch (error) { $('detail').textContent = error.message; }
  busy = false; until = performance.now() + (status?.left ?? 0); render();
};
function render() {
  if (!status) return;
  const { phase, view, apps, result } = status, asking = phase === 'asking', going = phase === 'closing' || phase === 'leaving';
  $('title').textContent = view.title || '不关机了'; $('detail').textContent = view.detail; $('plan').hidden = !(asking || phase === 'opening');
  $('apps').hidden = !apps.length || !going; $('apps').replaceChildren(...apps.map(app => { const li = document.createElement('li'), state = document.createElement('span'); li.dataset.state = app.state; state.textContent = { closing: '正在退出', closed: '已退出', background: '窗口已关闭', open: '还没有退出' }[app.state] ?? ''; li.append(app.name, state); return li; }));
  $('count').hidden = !asking; $('mark').toggleAttribute('hidden', asking); if (!asking) $('left').style.strokeDashoffset = going ? 0 : 1;
  const first = $('first'), second = $('second'); first.dataset.action = result ? 'dismiss' : 'cancel'; first.textContent = result ? '知道了' : going ? '停止关机' : '不关机'; first.disabled = busy || phase === 'leaving';
  second.hidden = !(asking || result); second.dataset.action = result ? 'now' : 'go-now'; second.textContent = result ? '再试一次' : '现在关机'; second.disabled = busy;
  if (spoken !== view.title + view.detail) $('spoken').textContent = spoken = view.title + view.detail; // Not every second.
}
function draw() {
  if (status?.phase !== 'asking') return;
  const left = Math.max(0, until - performance.now()); $('count').textContent = Math.ceil(left / 1000); $('left').style.strokeDashoffset = 1 - left / status.total;
}
async function load() { try { status = (await request('/api/shutdown')).shutdown; until = performance.now() + (status.left ?? 0); render(); draw(); } catch { /* the service has gone: the computer goes off now */ } }
for (const id of ['first', 'second']) $(id).addEventListener('click', event => void act(event.currentTarget.dataset.action));
addEventListener('keydown', event => { if (event.key === 'Escape') void act(status?.result ? 'dismiss' : 'cancel'); });
new EventSource('/api/events').addEventListener('shutdown', () => void load());
// Ten times a second is smooth for a ring that takes a minute, and costs little.
const smooth = !matchMedia('(prefers-reduced-motion: reduce)').matches; setInterval(draw, smooth ? 100 : 1000);
await load(); $('first').focus();
