// Where the Dynamic Island settles when the user lets go of it, and how it
// gets there. Pure geometry in screen DIPs, so the tests can run it without
// Electron. A dock is { cx, cy, edge }: the compact pill's centre and the work
// area edge it hugs (top, bottom, left, right), or edge null when floating.
export const PILL = 36, GAP = 8, CENTER_DETENT = 64;
// Half the shortest pill along its length, so a docked pill stays on screen.
const HALF_LENGTH = { horizontal: 64, vertical: 32 };
// UIScrollView's normal deceleration: where a flick would come to rest.
const DECELERATION = 0.998;
export const project = velocity => velocity / 1000 * DECELERATION / (1 - DECELERATION);

const clamp = (value, low, high) => Math.max(low, Math.min(value, high));
const bounds = area => ({ left: area.x, top: area.y, right: area.x + area.width, bottom: area.y + area.height });

// Pins a dock to a work area: GAP from its edge, the whole pill on screen. On
// the top edge, a pill released near the middle lands exactly in the middle.
export function normalizeDock({ cx, cy, edge }, area) {
  const b = bounds(area), half = PILL / 2;
  const alongX = [b.left + GAP + HALF_LENGTH.horizontal, b.right - GAP - HALF_LENGTH.horizontal];
  const alongY = [b.top + GAP + HALF_LENGTH.vertical, b.bottom - GAP - HALF_LENGTH.vertical];
  if (edge === 'top' || edge === 'bottom') {
    let x = clamp(cx, ...alongX);
    if (edge === 'top' && Math.abs(x - (b.left + area.width / 2)) <= CENTER_DETENT) x = b.left + area.width / 2;
    return { cx: Math.round(x), cy: edge === 'top' ? b.top + GAP + half : b.bottom - GAP - half, edge };
  }
  if (edge === 'left' || edge === 'right') return { cx: edge === 'left' ? b.left + GAP + half : b.right - GAP - half, cy: Math.round(clamp(cy, ...alongY)), edge };
  return { cx: Math.round(clamp(cx, ...alongX)), cy: Math.round(clamp(cy, b.top + GAP + half, b.bottom - GAP - half)), edge: null };
}

// Held still before letting go: the user placed it, so it floats right there.
// Otherwise the release velocity is projected forward and the island goes to
// the edge nearest that point, so a flick towards an edge lands on it.
export function dockTarget({ cx, cy, vx = 0, vy = 0, hold = false }, area) {
  if (hold) return normalizeDock({ cx, cy, edge: null }, area);
  const b = bounds(area);
  const px = clamp(cx + project(vx), b.left, b.right), py = clamp(cy + project(vy), b.top, b.bottom);
  const distance = { top: py - b.top, bottom: b.bottom - py, left: px - b.left, right: b.right - px };
  const edge = Object.keys(distance).reduce((best, key) => distance[key] < distance[best] ? key : best);
  return normalizeDock({ cx: px, cy: py, edge }, area);
}

export const defaultDock = area => normalizeDock({ cx: area.x + area.width / 2, cy: area.y, edge: 'top' }, area);

// A damped spring from `from` to `to`, starting with the release velocity
// (px/s). Slightly underdamped, so a fast flick overshoots a hair and settles.
export function springAt({ from, to, velocity = 0, response = 0.4, damping = 0.86 }, t) {
  const omega = 2 * Math.PI / response, x0 = from - to;
  const decay = Math.exp(-damping * omega * t), wd = omega * Math.sqrt(1 - damping * damping);
  const a = x0, b = (velocity + damping * omega * x0) / wd;
  const offset = decay * (a * Math.cos(wd * t) + b * Math.sin(wd * t));
  const speed = decay * ((b * wd - damping * omega * a) * Math.cos(wd * t) - (a * wd + damping * omega * b) * Math.sin(wd * t));
  return { value: to + offset, done: Math.abs(offset) < 0.5 && Math.abs(speed) < 12 };
}
