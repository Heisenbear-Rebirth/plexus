// A context-usage ring shared by the management page and the Dynamic Island.
// The arc grows clockwise from twelve o'clock; two small marks show the
// "tidy when idle" and "tidy first" thresholds. Colour follows the level.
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

export function createContextRing(doc = document, label = '上下文占用') {
  const svg = doc.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 44 44'); svg.setAttribute('class', 'context-ring');
  svg.setAttribute('role', 'meter'); svg.setAttribute('aria-label', label);
  svg.setAttribute('aria-valuemin', '0'); svg.setAttribute('aria-valuemax', '100');
  node('circle', { class: 'ring-track', cx: CENTER, cy: CENTER, r: RADIUS, pathLength: 100 }, svg);
  node('circle', { class: 'ring-value', cx: CENTER, cy: CENTER, r: RADIUS, pathLength: 100, 'stroke-dasharray': '0 100' }, svg);
  node('circle', { class: 'ring-tick soft', r: 1.3, cx: CENTER, cy: CENTER - RADIUS }, svg);
  node('circle', { class: 'ring-tick hard', r: 1.3, cx: CENTER, cy: CENTER - RADIUS }, svg);
  return svg;
}

function place(tick, percent) {
  const angle = (percent / 100) * 2 * Math.PI - Math.PI / 2;
  tick.setAttribute('cx', (CENTER + RADIUS * Math.cos(angle)).toFixed(2));
  tick.setAttribute('cy', (CENTER + RADIUS * Math.sin(angle)).toFixed(2));
}

export function updateContextRing(svg, percent, { soft = 50, hard = 80 } = {}) {
  const known = Number.isFinite(percent), value = known ? Math.max(0, Math.min(100, percent)) : 0;
  svg.querySelector('.ring-value').setAttribute('stroke-dasharray', `${value.toFixed(2)} 100`);
  svg.dataset.level = ringLevel(percent, { soft, hard });
  const [softTick, hardTick] = svg.querySelectorAll('.ring-tick');
  place(softTick, soft); place(hardTick, hard);
  if (known) { svg.setAttribute('aria-valuenow', value.toFixed(1)); svg.setAttribute('aria-valuetext', value.toFixed(1) + '%'); }
  else { svg.removeAttribute('aria-valuenow'); svg.setAttribute('aria-valuetext', '未知'); }
}
