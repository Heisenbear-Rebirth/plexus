// Where the island's shape sits inside its window. The desktop app keeps the
// compact pill's centre (the anchor) at the middle of a window much larger
// than the shape, and tells the page which screen edge the pill is docked to
// and where the display's work area lies in window coordinates. Larger layers
// grow away from that edge and are kept inside the work area, so the island
// never spills off a screen edge. Pure functions, shared with the tests.
export const PILL = 36, MARGIN = 8;

export const orientationOf = edge => edge === 'left' || edge === 'right' ? 'vertical' : 'horizontal';

// Which way the alert and the list open from the pill. A floating island
// opens towards the larger half of the screen.
export function growthOf(edge, anchor, area) {
  if (edge === 'top') return 'down';
  if (edge === 'bottom') return 'up';
  if (edge === 'left') return 'right';
  if (edge === 'right') return 'left';
  return !area || anchor.y <= (area.top + area.bottom) / 2 ? 'down' : 'up';
}

// A box that does not fit keeps its leading edge on screen.
const fit = (value, low, high) => Math.max(low, Math.min(value, high));

// `size` is the layer's measured size. Returns the shape's rectangle in window
// coordinates. The compact pill is centred on the anchor; the other layers
// share the pill's docked side and are centred on it along the edge. Without
// an area (mid-drag, when the last one no longer matches the window) nothing
// is clamped.
export function islandRect({ mode, edge, anchor, area, size }) {
  const { w, h } = size, half = PILL / 2;
  let x = anchor.x - w / 2, y = anchor.y - h / 2;
  if (mode !== 'compact') {
    const grow = growthOf(edge, anchor, area);
    if (grow === 'down') y = anchor.y - half;
    else if (grow === 'up') y = anchor.y + half - h;
    else if (grow === 'right') x = anchor.x - half;
    else x = anchor.x + half - w;
  }
  if (!area) return { x: Math.round(x), y: Math.round(y), w, h };
  return {
    x: Math.round(fit(x, area.left + MARGIN, area.right - MARGIN - w)),
    y: Math.round(fit(y, area.top + MARGIN, area.bottom - MARGIN - h)), w, h,
  };
}

// Follows a drag in screen coordinates. Letting go after holding still for
// HOLD_MS means "leave it here"; otherwise the release velocity over the last
// 100 ms is passed on, and is zero if the pointer had already stopped.
export const HOLD_MS = 550, STILL_PX = 4;
export function dragTracker(x, y, t, holdMs = HOLD_MS) {
  const samples = [{ x, y, t }];
  let still = { x, y, t };
  return {
    move(x, y, t) {
      samples.push({ x, y, t });
      while (samples.length > 2 && t - samples[0].t > 120) samples.shift();
      if (Math.hypot(x - still.x, y - still.y) > STILL_PX) still = { x, y, t };
    },
    stillSince: () => still.t,
    release(t) {
      if (t - still.t >= holdMs) return { vx: 0, vy: 0, hold: true };
      const recent = samples.filter(s => t - s.t <= 100), first = recent[0], last = recent[recent.length - 1];
      if (recent.length < 2 || t - last.t > 50 || last.t === first.t) return { vx: 0, vy: 0, hold: false };
      const seconds = (last.t - first.t) / 1000;
      return { vx: (last.x - first.x) / seconds, vy: (last.y - first.y) / seconds, hold: false };
    },
  };
}

// Without the desktop app (the page opened in a browser) the viewport stands
// in for the work area; `?edge=` previews the other docks.
export function previewLayout(edge, width, height) {
  const half = PILL / 2 + MARGIN, area = { left: 0, top: 0, right: width, bottom: height };
  if (edge === 'float') return { edge: null, anchor: { x: width / 2, y: height / 3 }, area };
  const docked = ['bottom', 'left', 'right'].includes(edge) ? edge : 'top';
  const anchor = { top: { x: width / 2, y: half }, bottom: { x: width / 2, y: height - half },
    left: { x: half, y: height / 2 }, right: { x: width - half, y: height / 2 } }[docked];
  return { edge: docked, anchor, area };
}
