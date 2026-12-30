// Plexus Dynamic Island: reads the same monitoring data as the management page
// and shows, at a glance, which sessions are working, which need you, and how
// full each context is. In the desktop app a preload exposes `plexusDesktop`,
// which docks the island to a screen edge, moves its window when dragged and
// passes on the island settings (snapping, springiness, Liquid Glass).
// Elements are kept per session and updated in place, so rings glide to new
// values and nothing restarts on a refresh.
import { createContextRing, updateContextRing, fillContextRing, countTo, retarget } from './context-ring.mjs';
import { visibleSessions, islandAlerts, clientApp, keepOrder, messageAlert } from './island-state.mjs';
import { islandRect, growthOf, orientationOf, previewLayout, dragTracker, PILL } from './island-layout.mjs';
import { Spring, springEasing } from './spring.mjs';
import { DEFAULTS, REFRESH, sanitizeAppearance, glassUniforms } from './island-appearance.mjs';
import { createLiquidGlass } from './liquid-glass.mjs';

const desktop = window.plexusDesktop || null;
const $ = id => document.getElementById(id);
const island = $('island');
const CLIENT = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode', grok: 'Grok Build', antigravity: 'Antigravity', desktop: 'Claude 桌面' };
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
// ——— Compact pill ———
const compactRings = new Map();
function renderCompact() {
  const attention = list.filter(e => e.state === 'attention'), working = list.filter(e => ['running', 'maintaining'].includes(e.state));
  const idle = list.filter(e => e.state === 'idle'), lead = $('compact-leading'), label = $('compact-label');
  label.classList.toggle('attention', online && attention.length > 0);
  const pool = online ? [...attention, ...working] : [], picked = new Set(pool.slice(0, 3).map(e => e.address)), arrived = [];
  const shown = list.filter(e => picked.has(e.address));
  const nodes = shown.map(entry => {
    let wrap = compactRings.get(entry.address);
    if (!wrap) { wrap = makeRing({ core: true }); wrap.querySelector('svg').classList.add('mini-ring'); compactRings.set(entry.address, wrap); arrived.push(wrap); }
    updateRing(wrap, entry); return wrap;
  });
  // A session that joins the pill fills its ring as it arrives.
  if (arrived.length) requestAnimationFrame(() => playFill(arrived, 60));
  for (const key of compactRings.keys()) if (!shown.some(e => e.address === key)) compactRings.delete(key);
  // Nothing working: the Plexus mark, and the label says how many are idle.
  if (!nodes.length) nodes.push(make('span', 'brand-mark'));
  if (nodes.length !== lead.children.length || nodes.some((node, i) => lead.children[i] !== node)) lead.replaceChildren(...nodes);
  setText(label, !online ? 'Plexus 未连接' : attention.length ? `${attention.length} 个等你确认` : working.length ? `${working.length} 个工作中` : idle.length ? `${idle.length} 个空闲` : 'Plexus');
  setText($('compact-more'), pool.length > shown.length ? `+${pool.length - shown.length}` : '');
}

// ——— Expanded list ———
// A row opens the session in its own app where that can be done; the button
// beside it opens it in Plexus.
const rows = new Map();
function makeRow() {
  const item = make('li', 'session-item'), row = make('button', 'session-row'); row.type = 'button';
  const copy = make('span', 'row-copy'); copy.append(make('strong'), make('small'));
  row.append(makeRing({ percent: true }), copy, make('span', 'row-state'));
  row.addEventListener('click', () => openEntry(row.dataset.address));
  const plexus = make('button', 'row-plexus'); plexus.type = 'button'; plexus.title = '在 Plexus 中查看'; plexus.setAttribute('aria-label', '在 Plexus 中查看');
  plexus.append(make('span', 'brand-mark'));
  plexus.addEventListener('click', () => openSession(row.dataset.address));
  item.append(row, plexus); return item;
}
function renderExpanded() {
  const items = list.map(entry => {
    let item = rows.get(entry.address); if (!item) { item = makeRow(); rows.set(entry.address, item); }
    const row = item.firstChild, app = openableIn(entry), cwd = entry.sample.session?.cwd;
    row.dataset.address = entry.address; row.title = (app ? `在 ${app.name} 中打开` : '在 Plexus 中查看') + (cwd ? `\n${cwd}` : '');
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
  const entry = { ...(list.find(e => e.address === alert.entry.address) || alert.entry) };
  if (alert.kind === 'attention') entry.state = 'attention';
  if (!alertRing) { alertRing = makeRing({ percent: true }); $('alert-ring').replaceChildren(alertRing); }
  $('alert-ring').classList.toggle('as-brand', alert.kind === 'message' && !list.some(e => e.address === alert.entry.address));
  updateRing(alertRing, entry);
  setText($('alert-title'), entry.name);
  setText($('alert-detail'), alert.kind === 'message' ? `发给 ${alert.to.name}${CLIENT[alert.to.client] ? ' · ' + CLIENT[alert.to.client] : ''}`
    : alert.kind === 'done' ? `${CLIENT[entry.client] || ''} · 这一轮已完成` : `${CLIENT[entry.client] || ''} · ${detailOf({ ...entry, state: alert.kind })}`);
  const badge = $('alert-badge'); badge.className = 'alert-badge ' + alert.kind; setText(badge, { done: '完成', attention: '需要你', maintaining: '整理中', message: '发信' }[alert.kind]);
}

// ——— Settings ———
// The desktop app sends the island settings; without it the defaults apply.
let appearance = sanitizeAppearance(DEFAULTS), uniforms = glassUniforms(appearance);
// The glass follows the material chosen here, not Windows' "transparency
// effects" switch: energy saver turns that off by itself, which made the
// island go dark without anyone choosing it. Classic is the opaque choice.
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

// ——— Springs ———
// Every motion of the shape is an Apple spring (duration and bounce, see
// spring.mjs) stepped once per frame, so it can be interrupted mid-flight and
// turns around without a seam. CSS transitions that need no velocity use the
// same springs as `linear()` curves.
const motion = {
  x: new Spring(0, {}, 0.1), y: new Spring(8, {}, 0.1), w: new Spring(128, {}, 0.1), h: new Spring(PILL, {}, 0.1), r: new Spring(PILL / 2, {}, 0.05),
  lift: new Spring(1, {}, 0.0005), press: new Spring(1, {}, 0.0005), sx: new Spring(1, {}, 0.0005), sy: new Spring(1, {}, 0.0005), bulge: new Spring(0, {}, 0.002),
};
const bounceOf = extra => Math.min(0.6, appearance.bounce + extra);
function springs() {
  return {
    morph: { duration: 0.5, bounce: appearance.bounce },
    alert: { duration: 0.5, bounce: bounceOf(0.1) },
    lift: { duration: 0.35, bounce: bounceOf(0.15) },
    jelly: { duration: 0.42, bounce: bounceOf(0.25) },
  };
}
let fillTiming = { duration: 1000 };
function applyMotion() {
  const spec = springs();
  for (const key of ['lift', 'press', 'bulge']) motion[key].configure(spec.lift);
  motion.sx.configure(spec.jelly); motion.sy.configure(spec.jelly);
  const root = document.documentElement.style, content = springEasing({ duration: 0.45, bounce: appearance.bounce });
  const fill = springEasing({ duration: 0.6, bounce: bounceOf(0.15) }), pop = springEasing({ duration: 0.38, bounce: bounceOf(0.3) });
  root.setProperty('--content-spring', content.easing); root.setProperty('--content-duration', content.duration + 'ms');
  root.setProperty('--spring-fill', fill.easing); root.setProperty('--fill-duration', fill.duration + 'ms');
  root.setProperty('--spring-pop', pop.easing); root.setProperty('--pop-duration', pop.duration + 'ms');
  fillTiming = { duration: fill.duration };
}

// When a layer opens, its rings fill from empty and pop from small with a
// springy overshoot, and their figures count up; rows follow one another.
function playFill(wraps, delay, stagger = 45) {
  wraps.forEach((wrap, i) => {
    const at = delay + i * stagger, text = wrap.querySelector('.ring-percent');
    fillContextRing(wrap.querySelector('svg'), { delay: at, duration: fillTiming.duration });
    if (text && wrap.dataset.percent) countTo(text, Number(wrap.dataset.percent), { delay: at, duration: 480 });
    if (reducedMotion.matches) return;
    wrap.style.setProperty('--fill-delay', at + 'ms'); wrap.classList.remove('popping'); void wrap.offsetWidth; wrap.classList.add('popping');
    clearTimeout(wrap.popTimer); wrap.popTimer = setTimeout(() => wrap.classList.remove('popping'), at + fillTiming.duration + 50);
  });
}

// ——— Docking and morphing ———
// The desktop app sends where the pill is anchored, the edge it is docked to,
// the work area and the display. While dragged, and until the new dock
// arrives, the island floats as a horizontal pill; the window has moved since
// the work area was sent, so it is not used for clamping then.
let layout = null, floating = false, lastRect = null, placed = false, previewing = false;
function view() {
  const base = layout || previewLayout(new URLSearchParams(location.search).get('edge'), innerWidth, innerHeight);
  return floating ? { ...base, edge: null, area: null } : base;
}
function setMode(mode, { spec } = {}) {
  const current = view(), orientation = orientationOf(current.edge), height = current.area ? current.area.bottom - current.area.top : innerHeight;
  const opening = island.dataset.mode !== mode;
  island.dataset.mode = mode; island.dataset.orientation = orientation; island.dataset.grow = growthOf(current.edge, current.anchor, current.area);
  island.style.setProperty('--list-max', Math.max(150, Math.min(372, height - 170)) + 'px');
  const layer = $('layer-' + mode);
  const size = mode !== 'compact' ? { w: Math.ceil(layer.offsetWidth), h: Math.ceil(layer.offsetHeight) }
    : orientation === 'vertical' ? { w: PILL, h: Math.max(64, Math.ceil(layer.offsetHeight)) } : { w: Math.max(112, Math.ceil(layer.offsetWidth)), h: PILL };
  const rect = lastRect = islandRect({ mode, edge: current.edge, anchor: current.anchor, area: current.area, size });
  const radius = mode === 'compact' ? PILL / 2 : mode === 'alert' ? 30 : 28, target = { x: rect.x, y: rect.y, w: rect.w, h: rect.h, r: radius };
  const curve = spec || (mode === 'alert' ? springs().alert : springs().morph);
  for (const [key, value] of Object.entries(target)) {
    if (!placed || reducedMotion.matches) motion[key].jump(value); else motion[key].to(value, curve);
  }
  wake();
  // The fill starts as the content fades in, while the shape is still growing.
  if (opening && mode === 'expanded') playFill([...$('session-list').querySelectorAll('.ring-wrap')], 110);
  else if (opening && mode === 'alert' && alertRing) playFill([alertRing], 150);
}
function settle() {
  if (drag?.moved) setMode('compact');
  else if (hover || previewing) setMode('expanded');
  else if (alert) setMode('alert');
  else setMode('compact');
}
function render() { renderCompact(); renderExpanded(); renderAlert(); settle(); }
function applyLayout(next) {
  const first = !layout, display = displayKey(layout?.display);
  layout = next; floating = false;
  // The window may glide to its new dock now; keep following it.
  motionUntil = Math.max(motionUntil, performance.now() + 1200);
  island.classList.remove('waiting');
  settle(); placed = true;
  if (first) island.classList.add('ready');
  // Docked on another display, or this one changed size or scale: the glass
  // reads it afresh, or the backdrop would sit in the wrong place.
  if (glass && appearance.material === 'glass' && displayKey(next.display) !== display) void startCapture();
}
const displayKey = d => d ? [d.id, d.bounds?.x, d.bounds?.y, d.bounds?.width, d.bounds?.height, d.scaleFactor].join(',') : '';

// ——— The frame loop: springs, the window's own motion, the glass ———
// Runs only while something moves or the glass has a new backdrop frame.
let frame = 0, lastTime = 0, motionUntil = 0, lastScreen = null, velocity = { x: 0, y: 0 }, written = '';
function wake() { if (!frame) { lastTime = performance.now(); frame = requestAnimationFrame(tick); } }
function tick(now) {
  frame = 0;
  const dt = Math.max(0.001, Math.min(0.064, (now - lastTime) / 1000)); lastTime = now;
  // Jelly: while the window travels (dragged, flung, gliding to an edge) the
  // shape stretches along its motion; when it stops, it wobbles back.
  const screen = [screenX, screenY], tracking = drag?.moved || now < motionUntil;
  if (tracking && lastScreen && !reducedMotion.matches) {
    const vx = (screen[0] - lastScreen[0]) / dt, vy = (screen[1] - lastScreen[1]) / dt;
    velocity = { x: velocity.x * 0.55 + vx * 0.45, y: velocity.y * 0.55 + vy * 0.45 };
    const ax = Math.min(0.13, Math.abs(velocity.x) / 9000), ay = Math.min(0.13, Math.abs(velocity.y) / 9000);
    motion.sx.to(1 + ax - ay * 0.5); motion.sy.to(1 + ay - ax * 0.5);
  } else { velocity = { x: 0, y: 0 }; motion.sx.to(1); motion.sy.to(1); }
  lastScreen = screen;
  let active = false;
  for (const spring of Object.values(motion)) active = spring.step(dt) || active;
  const sx = motion.lift.value * motion.press.value * motion.sx.value, sy = motion.lift.value * motion.press.value * motion.sy.value;
  const state = `${motion.x.value.toFixed(2)} ${motion.y.value.toFixed(2)} ${motion.w.value.toFixed(2)} ${motion.h.value.toFixed(2)} ${motion.r.value.toFixed(2)} ${sx.toFixed(4)} ${sy.toFixed(4)}`;
  if (state !== written) {
    written = state; const style = island.style;
    style.setProperty('--x', motion.x.value + 'px'); style.setProperty('--y', motion.y.value + 'px');
    style.setProperty('--w', Math.max(1, motion.w.value) + 'px'); style.setProperty('--h', Math.max(1, motion.h.value) + 'px');
    style.setProperty('--r', Math.max(0, motion.r.value) + 'px'); style.setProperty('--sx', sx); style.setProperty('--sy', sy);
  }
  tuneCapture(); requestRegion();
  const drew = drawGlass(now, active || tracking);  if (active || tracking || drew) wake();
}

// ——— Liquid Glass ———
// The desktop app excludes the island from capture and reads what is behind
// it. Preferred: its native reader, which sends only the region under the
// island, straight from the GPU and only when that region changes, so the
// glass follows the backdrop in real time at little cost. Fallback: Chromium's
// capture of the whole display, at a few frames a second. If neither works, a
// smoky glass without a backdrop stands in.
let glass = null, capture = null, glassFrame = false, lastUpload = 0, lastProbe = 0, adaptiveDim = 0, pointer = null;
let canvas = $('glass');
// Frames per second: the native reader only sends changes, so its cap follows
// the chosen refresh; Chromium's capture copies the whole screen every frame,
// so it stays low.
const CAPTURE_RATE = { display: { busy: 10, rest: 4 } };
const captureBusy = () => island.dataset.mode !== 'compact' || drag?.moved === true || performance.now() < motionUntil;
function tuneCapture() {
  if (!capture || capture.fixed) return;
  const rates = capture.native ? REFRESH[appearance.glassRefresh] : CAPTURE_RATE.display, rate = captureBusy() ? rates.busy : rates.rest;
  if (rate === capture.rate) return;
  capture.rate = rate;
  if (capture.native) { desktop.backdropRate(rate); return; }
  const track = capture.stream.getVideoTracks()[0], current = capture;
  track?.applyConstraints({ frameRate: { max: rate } }).catch(() => { current.fixed = true; });
}
// The native reader is told which part of the display to read: the shape now
// and where it is heading, with room for the rim's lensing, the frost and the
// lift. It is asked again only when the shape outgrows that, with extra room
// while the island travels, so moving rarely waits for a new region.
function requestRegion() {
  if (!capture?.native) return;
  const d = capture.display.bounds, moving = drag?.moved === true || performance.now() < motionUntil;
  const left = Math.min(motion.x.value, motion.x.target), top = Math.min(motion.y.value, motion.y.target);
  const right = Math.max(motion.x.value + motion.w.value, motion.x.target + motion.w.target), bottom = Math.max(motion.y.value + motion.h.value, motion.y.target + motion.h.target);
  // Room for the rim's lensing and the frost; while moving, also for the lift and the stretch.
  const ox = screenX - d.x, oy = screenY - d.y, margin = 6 + uniforms.blur + uniforms.thickness * uniforms.refraction * 1.6 + (moving ? Math.max(right - left, bottom - top) * 0.1 : 0);
  // Clamped to the display: docked at an edge, the margin reaches past it.
  const need = { left: Math.max(0, ox + left - margin), top: Math.max(0, oy + top - margin), right: Math.min(d.width, ox + right + margin), bottom: Math.min(d.height, oy + bottom + margin) }, have = capture.region;
  if (have && need.left >= have.x && need.top >= have.y && need.right <= have.x + have.width && need.bottom <= have.y + have.height) return;
  const extra = moving ? 140 : 10, x = Math.max(0, Math.floor(need.left - extra)), y = Math.max(0, Math.floor(need.top - extra));
  const region = { x, y, width: Math.ceil(Math.min(d.width, need.right + extra) - x), height: Math.ceil(Math.min(d.height, need.bottom + extra) - y) };
  if (region.width <= 0 || region.height <= 0) return;
  capture.region = region; desktop.backdropRegion(region);
}
function ensureGlass() {
  if (glass && !glass.lost) return true;
  // A lost context cannot be revived on the same canvas: start on a fresh one.
  if (glass?.lost) { const fresh = canvas.cloneNode(false); canvas.replaceWith(fresh); canvas = fresh; glass = null; }
  try { glass = createLiquidGlass(canvas); glass.resize(440, 560, devicePixelRatio); return true; }
  catch (error) { glass = null; desktop?.reportGlass?.({ ok: false, reason: 'webgl', detail: String(error.message || error) }); return false; }
}
// `keep` leaves the last backdrop on the glass until the next start sends a
// new one, so restarting never flashes the flat grey of a glass with nothing
// behind it.
function stopCapture({ keep = false } = {}) {
  if (!capture) return;
  if (capture.native) desktop.backdropStop();
  else { capture.stream.getTracks().forEach(track => track.stop()); capture.video.srcObject = null; }
  capture = null; if (!keep) glass?.clearSource();
}
if (desktop?.onBackdropFrame) {
  desktop.onBackdropFrame(frame => {
    if (!capture?.native || !glass) return;
    const scale = capture.display.scaleFactor;
    glass.uploadPixels(frame.pixels, frame.columns, frame.rows, { scale: scale / frame.step, origin: [frame.x / scale, frame.y / scale], bgra: true });
    glassFrame = true; retryDelay = 0; wake();
  });
  // The reader stopped: the display changed, the GPU reset, the screen was
  // locked, or this machine cannot duplicate the screen. It is started again
  // first; one that keeps stopping gives way to Chromium's capture. The last
  // backdrop stays on the glass meanwhile.
  desktop.onBackdropLost(status => {
    if (!capture?.native) return;
    capture = null;
    const now = performance.now(); nativeLosses = nativeLosses.filter(at => now - at < 60000); nativeLosses.push(now);
    const native = nativeLosses.length <= 2;
    setTimeout(() => { if (glass && appearance.material === 'glass' && !capture) void startCapture({ native, reason: status?.detail }); }, native ? 1200 : 0);
  });
}
// The desktop app asks for a fresh start after sleep, unlocking the screen
// and display changes, when a reader that did not stop may have gone quiet.
desktop?.onBackdropRestart?.(() => { if (glass && appearance.material === 'glass') void startCapture(); });
// A start that found nothing to read is tried again, waiting longer each time
// (2 s up to a minute); a check every few seconds also revives a glass whose
// drawing context was lost and restarts a start that never sent a backdrop.
let retryTimer = null, retryDelay = 0, nativeLosses = [];
function retryCapture() {
  if (retryTimer || appearance.material !== 'glass' || !desktop) return;
  retryDelay = Math.min(60000, retryDelay ? retryDelay * 2 : 2000);
  retryTimer = setTimeout(() => { retryTimer = null; if (appearance.material === 'glass' && !capture && !startCapture.running) void startCapture(); }, retryDelay);
}
setInterval(() => {
  if (appearance.material !== 'glass' || !desktop || startCapture.running) return;
  if (glass?.lost) { stopCapture(); if (ensureGlass()) { void startCapture(); wake(); } return; }
  if (!capture) retryCapture();
  else if (!glass?.hasSource && performance.now() - capture.startedAt > 6000) void startCapture();
}, 3000);
// One start at a time; a newer start replaces the reader in the desktop app,
// so an older one that finds itself superseded just steps aside.
async function startCapture(options) {
  if (startCapture.running) { startCapture.again = options || {}; return; }
  startCapture.running = true;
  try { await beginCapture(options); } finally { startCapture.running = false; }
  if (startCapture.again) { const next = startCapture.again; startCapture.again = null; void startCapture(next); }
}
async function beginCapture({ native = true, reason = '' } = {}) {
  stopCapture({ keep: true });
  const token = Symbol('capture'); startCapture.token = token;
  if (native && desktop?.backdropStart) {
    const started = await desktop.backdropStart().catch(() => null);
    if (startCapture.token !== token) return;
    if (started?.display && glass) {
      capture = { native: true, display: started.display, region: null, rate: 0, startedAt: performance.now() };
      tuneCapture(); requestRegion(); desktop.reportGlass?.({ ok: true, reason: 'native' }); return;
    }
  }
  if (!desktop?.captureSource) { if (startCapture.token === token) retryCapture(); return; }
  try {
    const source = await desktop.captureSource();
    if (!source?.id) throw new Error('no screen source');
    // One texel per DIP: a quarter of the pixels of a 2× display, which the
    // frost and the lensing hide, at a fraction of the copying cost.
    const size = { width: Math.round(source.display.bounds.width), height: Math.round(source.display.bounds.height) };
    const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { mandatory: {
      chromeMediaSource: 'desktop', chromeMediaSourceId: source.id, maxWidth: size.width, maxHeight: size.height, maxFrameRate: CAPTURE_RATE.display.busy } } });
    if (startCapture.token !== token || !glass) { stream.getTracks().forEach(track => track.stop()); return; }
    const video = document.createElement('video'); video.muted = true; video.playsInline = true; video.srcObject = stream; await video.play();
    capture = { stream, video, display: source.display, rate: CAPTURE_RATE.display.busy, startedAt: performance.now() };
    tuneCapture();
    const onFrame = () => {
      if (capture?.video !== video) return;
      // If the capture rate cannot be lowered, resting frames are skipped here.
      const now = performance.now();
      if (captureBusy() || now - lastUpload > 1000 / CAPTURE_RATE.display.rest) { glass?.upload(video, video.videoWidth, video.videoHeight, video.videoWidth / source.display.bounds.width); lastUpload = now; glassFrame = true; retryDelay = 0; wake(); }
      video.requestVideoFrameCallback(onFrame);
    };
    video.requestVideoFrameCallback(onFrame);
    desktop.reportGlass?.({ ok: true, reason: 'display', detail: reason });
  } catch (error) {
    if (startCapture.token === token) { capture = null; desktop.reportGlass?.({ ok: false, reason: 'capture', detail: String(error.message || error) }); retryCapture(); wake(); }
  }
}
function setMaterial() {
  const want = appearance.material === 'glass';
  island.classList.toggle('glass', want);
  if (want && ensureGlass()) { if (!capture && !startCapture.running) void startCapture(); wake(); }
  // Back to classic: stop reading the screen; the small renderer stays for next time.
  else if (!want) stopCapture();
}
// Draws one glass frame when something changed; returns whether it drew.
function drawGlass(now, moving) {
  if (!glass || appearance.material !== 'glass') return false;
  if (!moving && !glassFrame && !pointer?.fresh) return false;
  glassFrame = false; if (pointer) pointer.fresh = false;
  const display = capture?.display || layout?.display, width = motion.w.value, height = motion.h.value;
  const origin = display ? [screenX + motion.x.value - display.bounds.x, screenY + motion.y.value - display.bounds.y] : [0, 0];
  const u = uniforms;
  // Light from the top left; with interaction on it leans towards the pointer.
  let light = [-0.55, -0.83];
  if (u.interactive && pointer?.inside) {
    const dx = pointer.x - (motion.x.value + width / 2), dy = pointer.y - (motion.y.value + height / 2), length = Math.hypot(dx, dy);
    if (length > 1) light = [dx / length, dy / length];
  }
  // Keep white content legible: darken more over bright backdrops.
  if (now - lastProbe > 400) {
    lastProbe = now; const lum = glass.luminance({ origin, width, height });
    if (lum !== null) adaptiveDim = Math.max(0, Math.min(0.5, (lum - 0.32) * 0.85));
  }
  const dim = Math.min(0.94, u.dim + adaptiveDim * (1 - u.dim));
  glass.render({ width, height, radius: motion.r.value, origin, dpr: devicePixelRatio, light, press: motion.bulge.value, uniforms: u, dim });
  return true;
}
function applyAppearance(next) {
  appearance = sanitizeAppearance(next); uniforms = glassUniforms(appearance);
  if (capture) capture.rate = 0;   // re-tune to the chosen refresh
  applyMotion(); setMaterial(); wake();
}

// ——— Alerts: a finished turn, a session that needs you, a maintenance start ———
function raise(kind, entry, sticky, extra = {}, ms = 4200) {
  clearTimeout(alertTimer);
  alert = { kind, address: entry.address, entry, sticky, ...extra };
  if (!sticky) alertTimer = setTimeout(() => { alert = null; render(); }, ms);
}
// A session wrote to another: the sender's ring, who it wrote to. It never
// covers a request that waits for you.
const seenMessages = new Set();
function showMessage(event) {
  const found = messageAlert(event, seenMessages);
  if (!found || !online || alert?.sticky) return;
  const sender = list.find(e => e.address === found.from.address)
    || { address: found.from.address, name: found.from.name, client: found.from.client, state: 'paused', percent: null, sample: { session: {} } };
  raise('message', sender, false, { address: found.to.address, to: found.to }, 3200); render();
}
function detectAlerts(next) {
  const raised = islandAlerts(previous, next);
  if (raised.length) raise(raised[0].kind, raised[0].entry, raised[0].sticky);
  // A resolved request clears its sticky alert.
  if (alert?.kind === 'attention' && !next.some(e => e.address === alert.address && e.state === 'attention')) alert = null;
  previous = new Map(next.map(e => [e.address, e.state]));
}

// ——— Data: refresh on change events (gathered for 0.3 s, at most every 0.6 s; only
// sessions open somewhere are fetched), and every 10 s anyway ———
let loading = null, queued = false, configStale = false, lastLoad = 0, refreshTimer = null;
// Where each session's row sits; kept between readings so rows never trade places.
const order = new Map();
async function load() {
  if (loading) { queued = true; return loading; }
  lastLoad = Date.now();
  loading = (async () => {
    try {
      if (!config || configStale) { configStale = false; config = await (await fetch('/api/config', { cache: 'no-store' })).json(); }
      const data = await (await fetch('/api/monitoring?scope=island', { cache: 'no-store' })).json();
      online = true; const next = keepOrder(visibleSessions(data.sessions || [], Date.now(), 8, config.claudeBackgroundTasksWorking !== false), order); detectAlerts(next); list = next;
    } catch { online = false; }
    render();
  })().finally(() => { loading = null; if (queued) { queued = false; scheduleRefresh(); } });
  return loading;
}
function scheduleRefresh() {
  if (refreshTimer) return;
  refreshTimer = setTimeout(() => { refreshTimer = null; void load(); }, Math.max(300, 600 - (Date.now() - lastLoad)));
}
function connectEvents() {
  const events = new EventSource('/api/events');
  // The switch for background tasks changed: read the settings again.
  events.addEventListener('management', event => { try { if (JSON.parse(event.data).backgroundWorking) { configStale = true; scheduleRefresh(); } } catch { /* not for the island */ } });
  events.addEventListener('management', scheduleRefresh); events.addEventListener('sessions', scheduleRefresh);
  events.addEventListener('message', event => { try { showMessage(JSON.parse(event.data)); } catch { /* an older service sends the id only */ } });
  events.addEventListener('error', () => { online = false; render(); });
  events.addEventListener('open', scheduleRefresh);
}

function openSession(address) {
  if (!address) return;
  if (desktop?.openSession) desktop.openSession(address);
  else window.open('/#session=' + encodeURIComponent(address), 'plexus-main');
}
// The app the session can be opened in: only the desktop app opens one.
function openableIn(entry) { return desktop?.openClient ? clientApp(entry?.sample?.session) : null; }
function openEntry(address) {
  const entry = list.find(e => e.address === address) || (alert?.address === address ? alert.entry : null);
  if (address && openableIn(entry)) desktop.openClient(address); else openSession(address);
}
// A message opens the receiving session in Plexus, where the message is.
$('layer-alert').addEventListener('click', () => { if (alert?.kind === 'message') openSession(alert.address); else if (alert) openEntry(alert.address); });
$('layer-compact').addEventListener('click', () => { hover = true; settle(); });
$('open-app').addEventListener('click', () => desktop?.openMain ? desktop.openMain() : window.open('/', 'plexus-main'));
if (desktop?.openSettings) { $('open-settings').hidden = false; $('open-settings').addEventListener('click', () => desktop.openSettings()); }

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
window.addEventListener('mousemove', event => {
  const inside = island.contains(event.target) || drag?.moved === true, was = pointer?.inside;
  pointerAt(inside);
  // The highlight only follows a pointer over the island.
  const follow = appearance.material === 'glass' && uniforms.interactive && (inside || was);
  pointer = { x: event.clientX, y: event.clientY, inside, fresh: follow };
  if (follow) wake();
});
document.documentElement.addEventListener('mouseleave', () => { if (!drag?.moved) pointerAt(false); if (pointer) { pointer.inside = false; pointer.fresh = true; wake(); } });

// ——— Pressing and dragging ———
// Pressed, the black island squeezes like a button and the glass bulges.
// Picked up, it lifts and floats as a horizontal pill under the pointer, and
// stretches with its speed. Let go, it snaps to the edge the flick points at
// (unless automatic snapping is off); held still for the hold time first, it
// sets down and stays exactly there.
let drag = null, swallowClick = false;
function pressed(down) {
  const glassy = appearance.material === 'glass';
  motion.press.to(down ? (glassy ? 1.035 : 0.97) : 1); motion.bulge.to(down && glassy ? 1 : 0); wake();
}
function armHold() {
  clearTimeout(drag.timer); island.classList.remove('parked'); motion.lift.to(1.06); wake();
  if (!appearance.autoSnap) return;
  drag.timer = setTimeout(() => { if (drag?.moved) { island.classList.add('parked'); motion.lift.to(1); wake(); } }, appearance.holdMs);
}
island.addEventListener('pointerdown', event => {
  if (event.button !== 0) return;
  pressed(true);
  if (desktop?.moveBy) drag = { x: event.screenX, y: event.screenY, id: event.pointerId, moved: false, timer: null, pull: { x: 0, y: 0 } };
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
    drag.moved = true; island.classList.add('dragging'); pressed(false);
    try { island.setPointerCapture(event.pointerId); } catch { /* the window listeners still follow it */ }
    hover = false; floating = true; settle();
    drag.tracker = dragTracker(event.screenX, event.screenY, performance.now(), appearance.holdMs); armHold();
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
  wake();
});
function endDrag() {
  pressed(false);
  if (!drag) return;
  clearTimeout(drag.timer);
  if (drag.moved) {
    swallowClick = true;
    const release = drag.tracker.release(performance.now());
    desktop?.moveEnd?.({ ...release, hold: release.hold || !appearance.autoSnap, bounce: appearance.bounce });
    island.classList.remove('dragging', 'parked'); motion.lift.to(1);
    // Watch the window glide to its dock, so the shape can stretch and wobble.
    motionUntil = performance.now() + 1600;
    // The window is about to glide away: stop catching clicks until the
    // pointer moves again, and let hover be decided afresh.
    hover = false; pointerIn = null; interactive = false; desktop?.setInteractive?.(false);
    // `floating` stays until the new dock arrives, so the pill does not flash
    // back to its old orientation first.
  }
  drag = null;
  settle(); wake();
}
window.addEventListener('pointerup', event => { if (!drag) pressed(false); else if (event.pointerId === drag.id) endDrag(); });
window.addEventListener('pointercancel', event => { if (!drag) pressed(false); else if (event.pointerId === drag.id) endDrag(); });
island.addEventListener('click', event => { if (swallowClick) { swallowClick = false; event.stopPropagation(); event.preventDefault(); } }, true);

// ——— Start ———
applyMotion();
if (desktop?.onAppearance) desktop.onAppearance(applyAppearance);
if (desktop?.onPreview) desktop.onPreview(value => { previewing = value === true; settle(); });
if (desktop?.onLayout) { island.classList.add('waiting'); desktop.onLayout(applyLayout); }
else { island.classList.add('ready'); addEventListener('resize', () => settle()); }
render(); if (!desktop?.onLayout) placed = true;
void load(); connectEvents(); setInterval(() => { if (Date.now() - lastLoad > 9000) void load(); }, 10000);
