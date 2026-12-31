// A context-usage ring shared by the management page and the Dynamic Island.
// The arc grows clockwise from twelve o'clock. Two fine cuts divide the track
// at the "tidy when idle" and "tidy first" thresholds, and the part beyond the
// second is tinted. The arc's colour follows the part it has reached.
const NS = 'http://www.w3.org/2000/svg';
const RADIUS = 19, CENTER = 22;

export function ringLevel(percent, { soft = 50, hard = 80 } = {}) {
  if (!Number.isFinite(percent)) return 'unknown';
  return percent >= hard ? 'high' : percent >= soft ? 'warm' : 'normal';
}

function node(name, attributes, parent) {
  const element = parent.ownerDocument.createElementNS(NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, value);
  parent.append(element); return element;
}

// `core` adds a dot in the middle of the ring; the island colours it by the
// session's state.
export function createContextRing(doc = document, label = '上下文占用', { core = false } = {}) {
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 44 44'); svg.setAttribute('class', 'context-ring');
  svg.setAttribute('role', 'meter'); svg.setAttribute('aria-label', label);
  svg.setAttribute('aria-valuemin', '0'); svg.setAttribute('aria-valuemax', '100');
  node('circle', { class: 'ring-track', cx: CENTER, cy: CENTER, r: RADIUS, pathLength: 100 }, svg);
  node('circle', { class: 'ring-zone', cx: CENTER, cy: CENTER, r: RADIUS, pathLength: 100, 'stroke-dasharray': '0 100' }, svg);
  node('circle', { class: 'ring-value', cx: CENTER, cy: CENTER, r: RADIUS, pathLength: 100, 'stroke-dasharray': '0 100' }, svg);
  for (const name of ['soft', 'hard']) node('path', { class: 'ring-cut ' + name, d: `M${CENTER} ${CENTER - RADIUS - 2.4}v4.8` }, svg);
  if (core) node('circle', { class: 'ring-core', cx: CENTER, cy: CENTER, r: 8.5 }, svg);
  return svg;
}

const place = (cut, percent) => cut.setAttribute('transform', `rotate(${(percent * 3.6).toFixed(2)} ${CENTER} ${CENTER})`);

const reducedMotion = view => Boolean(view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

// Plays the ring filling from empty to its current value, the Activity-ring
// gesture: an underdamped spring (the stylesheet's `.filling` curve) that
// overshoots a little and settles. Call once the ring is on screen and has
// its value; later updates retarget from wherever the arc is.
export function fillContextRing(svg, { delay = 0, duration = 1000 } = {}) {
  const arc = svg.querySelector('.ring-value'), view = svg.ownerDocument.defaultView;
  if (!arc || !view || reducedMotion(view)) return;
  const target = arc.getAttribute('stroke-dasharray');
  arc.classList.remove('filling'); arc.style.transition = 'none'; arc.setAttribute('stroke-dasharray', '0 100');
  void view.getComputedStyle(arc).strokeDasharray; // commits the empty arc
  arc.style.transition = ''; arc.style.setProperty('--fill-delay', delay + 'ms'); arc.classList.add('filling');
  arc.setAttribute('stroke-dasharray', target);
  view.clearTimeout(arc.fillTimer); arc.fillTimer = view.setTimeout(() => arc.classList.remove('filling'), delay + duration + 100);
}

// Counts a figure up from zero alongside the fill, easing out without
// overshoot (numbers that bounce read as wrong). While it runs, `retarget`
// changes where it ends instead of interrupting it.
export function countTo(node, value, { delay = 0, duration = 520, format = n => String(Math.round(n)) } = {}) {
  const view = node.ownerDocument.defaultView;
  view.cancelAnimationFrame(node.countFrame); node.countFrame = 0; node.countTarget = value;
  if (reducedMotion(view)) { node.textContent = format(value); return; }
  const start = view.performance.now() + delay;
  const tick = now => {
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    node.textContent = format(node.countTarget * (1 - (1 - t) ** 3));
    node.countFrame = t < 1 ? view.requestAnimationFrame(tick) : 0;
  };
  node.textContent = format(0); node.countFrame = view.requestAnimationFrame(tick);
}
export function retarget(node, value) { if (!node.countFrame) return false; node.countTarget = value; return true; }

export function updateContextRing(svg, percent, { soft = 50, hard = 80 } = {}) {
  const known = Number.isFinite(percent), value = known ? Math.max(0, Math.min(100, percent)) : 0;
  svg.querySelector('.ring-value').setAttribute('stroke-dasharray', `${value.toFixed(2)} 100`);
  svg.dataset.level = ringLevel(percent, { soft, hard });
  const [softCut, hardCut] = svg.querySelectorAll('.ring-cut'), zone = svg.querySelector('.ring-zone');
  if (Number.isFinite(soft)) place(softCut, soft);
  if (Number.isFinite(hard)) { place(hardCut, hard); zone.setAttribute('stroke-dasharray', `${(100 - hard).toFixed(2)} 100`); zone.setAttribute('stroke-dashoffset', (-hard).toFixed(2)); }
  if (known) { svg.setAttribute('aria-valuenow', value.toFixed(1)); svg.setAttribute('aria-valuetext', value.toFixed(1) + '%'); }
  else { svg.removeAttribute('aria-valuenow'); svg.setAttribute('aria-valuetext', '未知'); }
}
