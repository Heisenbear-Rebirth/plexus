// Plexus Dynamic Island: reads the same monitoring data as the management page
// and shows, at a glance, which sessions are working, which need you, and how
// full each context is. In the desktop app a preload exposes `plexusDesktop`.
// Elements are kept per session and updated in place, so rings glide to new
// values and the breathing animations never restart on a refresh.
import { createContextRing, updateContextRing } from './context-ring.mjs';
import { visibleSessions, islandAlerts } from './island-state.mjs';

const desktop = window.plexusDesktop || null;
const $ = id => document.getElementById(id);
const island = $('island');
const CLIENT = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', desktop: 'Claude 桌面' };
const STATE_LABEL = { attention: '等你确认', maintaining: '整理上下文', running: '工作中', quota: '等待额度', paused: '待接续', idle: '空闲' };
let config = null, list = [], previous = null, alert = null, alertTimer = null, hover = false, hoverTimer = null, online = true, interactive = null;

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
  if (state === 'attention' && sample.cycle) return '项目重启后，等你确认是否接续维护';
  if (state === 'attention') return sample.runtime?.activity === 'waiting_permission' ? '等待权限确认' : '等待你的答复';
  if (state === 'paused') return '维护已暂停，原会话打开后继续';
  if (state === 'maintaining') return '正在保存进度并整理上下文';
  if (state === 'quota') return '额度不足，恢复后自动继续';
  if (state === 'running') return entry.percent === null ? '正在回复' : `上下文 ${Math.round(entry.percent)}%`;
  return relative(sample.session?.updatedAt || sample.observedAt);
}
const make = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };

// A ring that keeps its element between refreshes.
function makeRing(withPercent) {
  const wrap = make('span', 'ring-wrap'), svg = createContextRing(document);
  wrap.append(svg); if (withPercent) wrap.append(make('span', 'ring-percent'));
  return wrap;
}
function updateRing(wrap, entry) {
  wrap.dataset.state = entry.state === 'maintaining' ? 'running' : entry.state;
  const svg = wrap.querySelector('svg'); svg.setAttribute('aria-label', `${entry.name} 上下文占用`);
  updateContextRing(svg, entry.percent, thresholds(entry.sample));
  const text = wrap.querySelector('.ring-percent'); if (text) setText(text, entry.percent === null ? '' : String(Math.round(entry.percent)));
}

// ——— Compact pill ———
const compactRings = new Map();
function renderCompact() {
  const attention = list.filter(e => e.state === 'attention'), working = list.filter(e => ['running', 'maintaining'].includes(e.state));
  const idle = list.filter(e => e.state === 'idle'), lead = $('compact-leading'), label = $('compact-label');
  label.classList.toggle('attention', online && attention.length > 0);
  const shown = online ? (attention.length ? attention : working).slice(0, 3) : [];
  const nodes = shown.map(entry => {
    let wrap = compactRings.get(entry.address);
    if (!wrap) { wrap = makeRing(false); wrap.querySelector('svg').classList.add('mini-ring'); compactRings.set(entry.address, wrap); }
    updateRing(wrap, entry); return wrap;
  });
  for (const key of compactRings.keys()) if (!shown.some(e => e.address === key)) compactRings.delete(key);
  if (!nodes.length) { nodes.push(make('span', 'brand-mark')); if (online && idle.length) nodes.push(make('span', 'idle-dot')); }
  if (nodes.length !== lead.children.length || nodes.some((node, i) => lead.children[i] !== node)) lead.replaceChildren(...nodes);
  setText(label, !online ? 'Plexus 未连接' : attention.length ? `${attention.length} 个等你确认` : working.length ? `${working.length} 个工作中` : idle.length ? `${idle.length} 个空闲` : 'Plexus');
}

// ——— Expanded list ———
const rows = new Map();
function makeRow() {
  const item = make('li'), row = make('button', 'session-row'); row.type = 'button';
  const copy = make('span', 'row-copy'); copy.append(make('strong'), make('small'));
  row.append(makeRing(true), copy, make('span', 'row-state'));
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
  if (!alertRing) { alertRing = makeRing(true); $('alert-ring').replaceChildren(alertRing); }
  updateRing(alertRing, entry);
  setText($('alert-title'), entry.name);
  setText($('alert-detail'), alert.kind === 'done' ? `${CLIENT[entry.client] || ''} · 这一轮已完成` : `${CLIENT[entry.client] || ''} · ${detailOf({ ...entry, state: alert.kind })}`);
  const badge = $('alert-badge'); badge.className = 'alert-badge ' + alert.kind; setText(badge, { done: '完成', attention: '需要你', maintaining: '整理中' }[alert.kind]);
}

// ——— Morphing between layers ———
function setMode(mode, { bounce = false } = {}) {
  island.style.setProperty('--curve', bounce ? 'var(--spring-bounce)' : 'var(--spring)');
  island.dataset.mode = mode;
  const layer = $('layer-' + mode);
  const width = Math.ceil(layer.offsetWidth), height = mode === 'compact' ? 36 : Math.ceil(layer.offsetHeight);
  island.style.setProperty('--w', width + 'px'); island.style.setProperty('--h', height + 'px');
  island.style.setProperty('--r', (mode === 'compact' ? 18 : mode === 'alert' ? 30 : 28) + 'px');
}
function settle() {
  if (hover) setMode('expanded');
  else if (alert) setMode('alert', { bounce: true });
  else setMode('compact');
}
function render() { renderCompact(); renderExpanded(); renderAlert(); settle(); }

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

// ——— Pointer: hover expands, everything outside the shape stays click-through ———
function openSession(address) {
  if (!address) return;
  if (desktop?.openSession) desktop.openSession(address);
  else window.open('/#session=' + encodeURIComponent(address), 'plexus-main');
}
island.addEventListener('pointerenter', () => { hover = true; clearTimeout(hoverTimer); hoverTimer = setTimeout(() => { if (hover) settle(); }, 110); });
island.addEventListener('pointerleave', () => { hover = false; clearTimeout(hoverTimer); hoverTimer = setTimeout(() => { if (!hover) settle(); }, 260); });
$('layer-alert').addEventListener('click', () => { if (alert) openSession(alert.address); });
$('layer-compact').addEventListener('click', () => { hover = true; settle(); });
$('open-app').addEventListener('click', () => desktop?.openMain ? desktop.openMain() : window.open('/', 'plexus-main'));
// Drag the island anywhere; a short movement still counts as a click.
let drag = null, swallowClick = false;
island.addEventListener('pointerdown', event => { if (event.button === 0) drag = { x: event.screenX, y: event.screenY, moved: false, id: event.pointerId }; });
island.addEventListener('pointermove', event => {
  if (!drag || event.pointerId !== drag.id) return;
  const dx = event.screenX - drag.x, dy = event.screenY - drag.y;
  if (!drag.moved && Math.hypot(dx, dy) < 5) return;
  if (!drag.moved) { drag.moved = true; island.setPointerCapture(event.pointerId); island.classList.add('dragging'); }
  desktop?.moveBy?.(dx, dy); drag.x = event.screenX; drag.y = event.screenY;
});
const endDrag = () => { if (drag?.moved) { swallowClick = true; desktop?.moveEnd?.(); island.classList.remove('dragging'); } drag = null; };
island.addEventListener('pointerup', endDrag); island.addEventListener('pointercancel', endDrag);
island.addEventListener('click', event => { if (swallowClick) { swallowClick = false; event.stopPropagation(); event.preventDefault(); } }, true);
window.addEventListener('mousemove', event => {
  const inside = island.contains(event.target) || drag?.moved === true;
  if (inside !== interactive) { interactive = inside; desktop?.setInteractive?.(inside); }
});
window.addEventListener('blur', () => { hover = false; settle(); });

render(); void load(); connectEvents(); setInterval(() => { if (Date.now() - lastLoad > 9000) void load(); }, 10000);
