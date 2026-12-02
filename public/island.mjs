// Plexus Dynamic Island: reads the same monitoring data as the management page
// and shows, at a glance, which sessions are working, which need you, and how
// full each context is. In the desktop app a preload exposes `plexusDesktop`,
// which docks the island to a screen edge and moves its window when dragged.
// Elements are kept per session and updated in place, so rings glide to new
// values and nothing restarts on a refresh.
import { createContextRing, updateContextRing, fillContextRing, countTo, retarget } from './context-ring.mjs';
import { visibleSessions, islandAlerts } from './island-state.mjs';
import { islandRect, growthOf, orientationOf, previewLayout, dragTracker, PILL, HOLD_MS } from './island-layout.mjs';

const desktop = window.plexusDesktop || null;
const $ = id => document.getElementById(id);
const island = $('island');
const CLIENT = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', desktop: 'Claude 桌面' };
const STATE_LABEL = { attention: '等你确认', maintaining: '整理上下文', running: '工作中', quota: '等待额度', paused: '已暂停', idle: '空闲' };
let config = null, list = [], previous = null, alert = null, alertTimer = null, hover = false, online = true;

function thresholds(sample) {
  const fallback = config?.policyDefaults?.[sample.session?.client] || { softPercent: 50, hardPercent: 80 };
  return { soft: sample.policy?.softPercent ?? fallback.softPercent, hard: sample.policy?.hardPercent ?? fallback.hardPercent };
}
function relative(iso, now = Date.now()) {
  const minutes = Math.round((now - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes)) return '';
  if (minutes < 1) return '刚刚'; if (minutes < 60) return minutes + ' 分钟前';
  const hours = Math.round(minutes / 60); return hours < 24 ? hours + ' 小时前' : Math.round(hours / 24) + ' 天前';
}
function detailOf(entry) {
  const { sample, state } = entry;
  if (state === 'attention' && sample.cycle) return sample.restartConsent === 'pending' ? '项目重启后，等你确认是否接续维护' : '维护停下了，需要你处理';
  if (state === 'attention') return sample.runtime?.activity === 'waiting_permission' ? '等待权限确认' : '等待你的答复';
  if (state === 'paused') return '你接手了会话，维护已暂停';
  if (state === 'maintaining') return '正在保存进度并整理上下文';
  if (state === 'quota') return '额度不足，恢复后自动继续';
  if (state === 'running') return entry.percent === null ? '正在回复' : `上下文 ${Math.round(entry.percent)}%`;
  return relative(sample.session?.updatedAt || sample.observedAt);
}
const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

// A ring that keeps its element between refreshes. Small rings carry a dot
// coloured by state; larger ones show the percentage instead.
function makeRing({ percent = false, core = false } = {}) {
  const wrap = make('span', 'ring-wrap'), svg = createContextRing(document, '上下文占用', { core });
  wrap.append(svg); if (percent) wrap.append(make('span', 'ring-percent'));
  return wrap;
}
function updateRing(wrap, entry) {
  if (wrap.dataset.state !== entry.state) {
    const core = wrap.querySelector('.ring-core');
    if (core && wrap.dataset.state) { core.classList.remove('pop'); void core.getBoundingClientRect(); core.classList.add('pop'); }
    wrap.dataset.state = entry.state;
  }
  const svg = wrap.querySelector('svg'); svg.setAttribute('aria-label', `${entry.name}：${STATE_LABEL[entry.state] || ''}，上下文占用`);
  updateContextRing(svg, entry.percent, thresholds(entry.sample));
  const value = entry.percent === null ? null : Math.round(entry.percent), text = wrap.querySelector('.ring-percent');
  wrap.dataset.percent = value === null ? '' : String(value);
  if (text && value === null) { cancelAnimationFrame(text.countFrame); text.countFrame = 0; setText(text, ''); }
  else if (text && !retarget(text, value)) setText(text, String(value));
}
// When a layer opens, its rings fill from empty with a springy overshoot and
// their figures count up; rows follow one another down the list.
function playFill(wraps, delay, stagger = 45) {
  wraps.forEach((wrap, i) => {
    const at = delay + i * stagger, text = wrap.querySelector('.ring-percent');
    fillContextRing(wrap.querySelector('svg'), { delay: at });
    if (text && wrap.dataset.percent) countTo(text, Number(wrap.dataset.percent), { delay: at, duration: 480 });
  });
}

// ——— Compact pill ———
const compactRings = new Map();
function renderCompact() {
  const attention = list.filter(e => e.state === 'attention'), working = list.filter(e => ['running', 'maintaining'].includes(e.state));
  const idle = list.filter(e => e.state === 'idle'), lead = $('compact-leading'), label = $('compact-label');
  label.classList.toggle('attention', online && attention.length > 0);
  const pool = online ? (attention.length ? [...attention, ...working] : working) : [], shown = pool.slice(0, 3), arrived = [];
  const nodes = shown.map(entry => {
    let wrap = compactRings.get(entry.address);
    if (!wrap) { wrap = makeRing({ core: true }); wrap.querySelector('svg').classList.add('mini-ring'); compactRings.set(entry.address, wrap); arrived.push(wrap); }
    updateRing(wrap, entry); return wrap;
  });
  // A session that joins the pill fills its ring as it arrives.
  if (arrived.length) requestAnimationFrame(() => playFill(arrived, 60));
  for (const key of compactRings.keys()) if (!shown.some(e => e.address === key)) compactRings.delete(key);
  if (!nodes.length) { nodes.push(make('span', 'brand-mark')); if (online && idle.length) nodes.push(make('span', 'idle-dot')); }
  if (nodes.length !== lead.children.length || nodes.some((node, i) => lead.children[i] !== node)) lead.replaceChildren(...nodes);
  setText(label, !online ? 'Plexus 未连接' : attention.length ? `${attention.length} 个等你确认` : working.length ? `${working.length} 个工作中` : idle.length ? `${idle.length} 个空闲` : 'Plexus');
  setText($('compact-more'), pool.length > shown.length ? `+${pool.length - shown.length}` : '');
}

// ——— Expanded list ———
const rows = new Map();
function makeRow() {
  const item = make('li'), row = make('button', 'session-row'); row.type = 'button';
  const copy = make('span', 'row-copy'); copy.append(make('strong'), make('small'));
  row.append(makeRing({ percent: true }), copy, make('span', 'row-state'));
  row.addEventListener('click', () => openSession(row.dataset.address));
  item.append(row); return item;
}
function renderExpanded() {
  const items = list.map(entry => {
    let item = rows.get(entry.address); if (!item) { item = makeRow(); rows.set(entry.address, item); }
    const row = item.firstChild; row.dataset.address = entry.address; row.title = entry.sample.session?.cwd || '';
    updateRing(row.querySelector('.ring-wrap'), entry);
    setText(row.querySelector('strong'), entry.name);
    setText(row.querySelector('small'), `${CLIENT[entry.client] || entry.client} · ${detailOf(entry)}`);
    const badge = row.querySelector('.row-state'); badge.className = 'row-state ' + entry.state; setText(badge, STATE_LABEL[entry.state]);
    return item;
  });
  for (const key of rows.keys()) if (!list.some(e => e.address === key)) rows.delete(key);
  const target = $('session-list');
  if (items.length !== target.children.length || items.some((item, i) => target.children[i] !== item)) target.replaceChildren(...items);
  $('session-empty').hidden = items.length > 0;
  const working = list.filter(e => ['running', 'maintaining'].includes(e.state)).length;
  const counts = [['attention', list.filter(e => e.state === 'attention').length], ['running', working], ['idle', list.filter(e => e.state === 'idle').length]].filter(([, n]) => n);
  setText($('expanded-summary'), online ? counts.map(([state, n]) => `${n} ${STATE_LABEL[state]}`).join(' · ') : '服务未连接');
}

// ——— Alert ———
let alertRing = null;
function renderAlert() {
  if (!alert) return;
  const entry = { ...(list.find(e => e.address === alert.address) || alert.entry) };
  if (alert.kind === 'attention') entry.state = 'attention';
  if (!alertRing) { alertRing = makeRing({ percent: true }); $('alert-ring').replaceChildren(alertRing); }
  updateRing(alertRing, entry);
  setText($('alert-title'), entry.name);
  setText($('alert-detail'), alert.kind === 'done' ? `${CLIENT[entry.client] || ''} · 这一轮已完成` : `${CLIENT[entry.client] || ''} · ${detailOf({ ...entry, state: alert.kind })}`);
  const badge = $('alert-badge'); badge.className = 'alert-badge ' + alert.kind; setText(badge, { done: '完成', attention: '需要你', maintaining: '整理中' }[alert.kind]);
}

// ——— Docking and morphing ———
// The desktop app sends where the pill is anchored, the edge it is docked to
// and the work area. While dragged, and until the new dock arrives, the island
// floats as a horizontal pill; the window has moved since the work area was
// sent, so it is not used for clamping then.
let layout = null, floating = false, lastRect = null;
function view() {
  const base = layout || previewLayout(new URLSearchParams(location.search).get('edge'), innerWidth, innerHeight);
  return floating ? { ...base, edge: null, area: null } : base;
}
function setMode(mode, { bounce = false } = {}) {
  const current = view(), orientation = orientationOf(current.edge), height = current.area ? current.area.bottom - current.area.top : innerHeight;
  const opening = island.dataset.mode !== mode;
  island.dataset.mode = mode; island.dataset.orientation = orientation; island.dataset.grow = growthOf(current.edge, current.anchor, current.area);
  island.style.setProperty('--curve', bounce ? 'var(--spring-bounce)' : 'var(--spring)');
  island.style.setProperty('--list-max', Math.max(150, Math.min(372, height - 170)) + 'px');
  const layer = $('layer-' + mode);
  const size = mode !== 'compact' ? { w: Math.ceil(layer.offsetWidth), h: Math.ceil(layer.offsetHeight) }
    : orientation === 'vertical' ? { w: PILL, h: Math.max(64, Math.ceil(layer.offsetHeight)) } : { w: Math.max(112, Math.ceil(layer.offsetWidth)), h: PILL };
  const rect = lastRect = islandRect({ mode, edge: current.edge, anchor: current.anchor, area: current.area, size });
  for (const [name, value] of [['--x', rect.x], ['--y', rect.y], ['--w', rect.w], ['--h', rect.h]]) island.style.setProperty(name, value + 'px');
  island.style.setProperty('--r', (mode === 'compact' ? PILL / 2 : mode === 'alert' ? 30 : 28) + 'px');
  // The fill starts as the content fades in, while the shape is still growing.
  if (opening && mode === 'expanded') playFill([...$('session-list').querySelectorAll('.ring-wrap')], 110);
  else if (opening && mode === 'alert' && alertRing) playFill([alertRing], 150);
}
function settle({ bounce = false } = {}) {
  if (drag?.moved) setMode('compact', { bounce });
  else if (hover) setMode('expanded');
  else if (alert) setMode('alert', { bounce: true });
  else setMode('compact', { bounce });
}
function render() { renderCompact(); renderExpanded(); renderAlert(); settle(); }
function applyLayout(next) {
  const first = !layout; layout = next; floating = false;
  island.classList.remove('waiting');
  settle({ bounce: !first });
  // Transitions start after the first placement, so the island never slides
  // in from where it was guessed to be.
  if (first) requestAnimationFrame(() => requestAnimationFrame(() => island.classList.add('ready')));
}

// ——— Alerts: a finished turn, a session that needs you, a maintenance start ———
function raise(kind, entry, sticky) {
  clearTimeout(alertTimer);
  alert = { kind, address: entry.address, entry };
  if (!sticky) alertTimer = setTimeout(() => { alert = null; render(); }, 4200);
}
function detectAlerts(next) {
  const raised = islandAlerts(previous, next);
  if (raised.length) raise(raised[0].kind, raised[0].entry, raised[0].sticky);
  // A resolved request clears its sticky alert.
  if (alert?.kind === 'attention' && !next.some(e => e.address === alert.address && e.state === 'attention')) alert = null;
  previous = new Map(next.map(e => [e.address, e.state]));
}

// ——— Data: refresh on change events, at most every 2 s, and every 10 s anyway ———
let loading = null, queued = false, lastLoad = 0, refreshTimer = null;
async function load() {
  if (loading) { queued = true; return loading; }
  lastLoad = Date.now();
  loading = (async () => {
    try {
      config ||= await (await fetch('/api/config', { cache: 'no-store' })).json();
      const data = await (await fetch('/api/monitoring', { cache: 'no-store' })).json();
      online = true; const next = visibleSessions(data.sessions || []); detectAlerts(next); list = next;
    } catch { online = false; }
    render();
  })().finally(() => { loading = null; if (queued) { queued = false; scheduleRefresh(); } });
  return loading;
}
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; void load(); }, Math.max(300, 2000 - (Date.now() - lastLoad)));
}
function connectEvents() {
  const events = new EventSource('/api/events');
  events.addEventListener('management', scheduleRefresh); events.addEventListener('sessions', scheduleRefresh);
  events.addEventListener('error', () => { online = false; render(); });
  events.addEventListener('open', scheduleRefresh);
}

function openSession(address) {
  if (!address) return;
  if (desktop?.openSession) desktop.openSession(address);
  else window.open('/#session=' + encodeURIComponent(address), 'plexus-main');
}
$('layer-alert').addEventListener('click', () => { if (alert) openSession(alert.address); });
$('layer-compact').addEventListener('click', () => { hover = true; settle(); });
$('open-app').addEventListener('click', () => desktop?.openMain ? desktop.openMain() : window.open('/', 'plexus-main'));

// ——— Pointer: hover expands, everything outside the shape stays click-through ———
// Hover follows mouse movement rather than enter/leave events: the window
// glides away under a still pointer after a drop, and only the next movement
// tells where the pointer really is.
let pointerIn = null, interactive = null, hoverTimer = null;
function pointerAt(inside) {
  if (inside !== interactive) { interactive = inside; desktop?.setInteractive?.(inside); }
  if (inside === pointerIn) return;
  pointerIn = inside; clearTimeout(hoverTimer);
  hoverTimer = setTimeout(() => { if (!drag?.moved && hover !== pointerIn) { hover = pointerIn; settle(); } }, inside ? 110 : 260);
}
window.addEventListener('mousemove', event => pointerAt(island.contains(event.target) || drag?.moved === true));
document.documentElement.addEventListener('mouseleave', () => { if (!drag?.moved) pointerAt(false); });

// ——— Dragging ———
// Picked up, the island lifts and floats as a horizontal pill under the
// pointer. Let go, it snaps to the edge the flick points at; held still for a
// moment first, it sets down and stays exactly there.
let drag = null, swallowClick = false;
// The "set down" cue appears once the pointer has been still for HOLD_MS;
// the decision itself is the tracker's, from timestamps.
function armHold() {
  clearTimeout(drag.timer); island.classList.remove('parked');
  drag.timer = setTimeout(() => { if (drag?.moved) island.classList.add('parked'); }, HOLD_MS);
}
island.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !desktop?.moveBy) return;
  drag = { x: event.screenX, y: event.screenY, id: event.pointerId, moved: false, timer: null, pull: { x: 0, y: 0 } };
});
// Moves and the release are heard on the window, so a drag that outruns the
// shape is never lost.
window.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.id) return;
  // No button held: the release was missed, so the drag is over.
  if (!(event.buttons & 1)) { endDrag(); return; }
  const dx = event.screenX - drag.x, dy = event.screenY - drag.y;
  if (!drag.moved) {
    if (Math.hypot(dx, dy) < 5) return;
    drag.moved = true; island.classList.add('dragging');
    try { island.setPointerCapture(event.pointerId); } catch { /* the window listeners still follow it */ }
    hover = false; floating = true; settle();
    drag.tracker = dragTracker(event.screenX, event.screenY, performance.now()); armHold();
    // An upright pill turning horizontal can leave the pointer off its ends;
    // the next few moves draw the pill back under it.
    const offset = { x: event.clientX - view().anchor.x, y: event.clientY - view().anchor.y };
    const reach = { x: Math.max(0, lastRect.w / 2 - 12), y: Math.max(0, lastRect.h / 2 - 8) };
    drag.pull = { x: offset.x - Math.max(-reach.x, Math.min(offset.x, reach.x)), y: offset.y - Math.max(-reach.y, Math.min(offset.y, reach.y)) };
  }
  const take = { x: drag.pull.x * .3, y: drag.pull.y * .3 }; drag.pull.x -= take.x; drag.pull.y -= take.y;
  desktop.moveBy(dx + take.x, dy + take.y); drag.x = event.screenX; drag.y = event.screenY;
  const stillSince = drag.tracker.stillSince();
  drag.tracker.move(event.screenX, event.screenY, performance.now());
  if (drag.tracker.stillSince() !== stillSince) armHold();
});
function endDrag() {
  if (!drag) return;
  clearTimeout(drag.timer);
  if (drag.moved) {
    swallowClick = true;
    desktop?.moveEnd?.(drag.tracker.release(performance.now()));
    island.classList.remove('dragging', 'parked');
    // The window is about to glide away: stop catching clicks until the
    // pointer moves again, and let hover be decided afresh.
    hover = false; pointerIn = null; interactive = false; desktop?.setInteractive?.(false);
    // `floating` stays until the new dock arrives, so the pill does not flash
    // back to its old orientation first.
  }
  drag = null;
  settle();
}
window.addEventListener('pointerup', event => { if (drag && event.pointerId === drag.id) endDrag(); });
window.addEventListener('pointercancel', event => { if (drag && event.pointerId === drag.id) endDrag(); });
island.addEventListener('click', event => { if (swallowClick) { swallowClick = false; event.stopPropagation(); event.preventDefault(); } }, true);

if (desktop?.onLayout) { island.classList.add('waiting'); desktop.onLayout(applyLayout); }
else { island.classList.add('ready'); addEventListener('resize', () => settle()); }
render(); void load(); connectEvents(); setInterval(() => { if (Date.now() - lastLoad > 9000) void load(); }, 10000);
