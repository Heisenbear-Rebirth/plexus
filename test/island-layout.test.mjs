import test from 'node:test';
import assert from 'node:assert/strict';
import { islandRect, growthOf, orientationOf, previewLayout, dragTracker, HOLD_MS } from '../public/island-layout.mjs';
import { dockTarget, normalizeDock, defaultDock, springAt, project, PILL, GAP } from '../desktop/island-dock.mjs';

// A 1920×1040 work area below a 40 px top bar, like a taskbar on top.
const screenArea = { x: 0, y: 40, width: 1920, height: 1040 };
// The island window (880×1000) centred on the pill; the work area in its coordinates.
const windowArea = (cx, cy) => ({ left: screenArea.x - (cx - 440), top: screenArea.y - (cy - 500), right: screenArea.x + screenArea.width - (cx - 440), bottom: screenArea.y + screenArea.height - (cy - 500) });
const anchor = { x: 440, y: 500 };
const list = { w: 400, h: 470 };

test('docked left or right the pill stands upright, and larger layers open away from the edge', () => {
  assert.equal(orientationOf('left'), 'vertical'); assert.equal(orientationOf('top'), 'horizontal'); assert.equal(orientationOf(null), 'horizontal');
  const area = windowArea(GAP + PILL / 2, 600);
  assert.equal(growthOf('left', anchor, area), 'right');
  const pill = islandRect({ mode: 'compact', edge: 'left', anchor, area, size: { w: PILL, h: 64 } });
  assert.deepEqual(pill, { x: 440 - PILL / 2, y: 468, w: PILL, h: 64 });
  const panel = islandRect({ mode: 'expanded', edge: 'left', anchor, area, size: list });
  assert.equal(panel.x, pill.x, 'the list starts at the pill\'s docked side');
  assert.equal(panel.y + panel.h / 2, anchor.y, 'and is centred on the pill');
  const right = islandRect({ mode: 'expanded', edge: 'right', anchor, area: windowArea(1920 - GAP - PILL / 2, 600), size: list });
  assert.equal(right.x + right.w, anchor.x + PILL / 2);
});

test('the list never leaves the work area: near the right edge or the bottom it shifts back on screen', () => {
  // Docked on the bottom edge near the right corner.
  const cx = 1880, cy = screenArea.y + screenArea.height - GAP - PILL / 2, area = windowArea(cx, cy);
  assert.equal(growthOf('bottom', anchor, area), 'up');
  const panel = islandRect({ mode: 'expanded', edge: 'bottom', anchor, area, size: list });
  assert.ok(panel.x + panel.w <= area.right - 8, 'inside the right edge');
  assert.equal(panel.y + panel.h, anchor.y + PILL / 2, 'opens upwards from the pill');
  assert.ok(panel.y >= area.top + 8);
  // Docked left near the bottom: the list moves up instead of running off.
  const low = windowArea(GAP + PILL / 2, 1050), side = islandRect({ mode: 'expanded', edge: 'left', anchor, area: low, size: list });
  assert.equal(side.y + side.h, low.bottom - 8);
  // Floating in the lower half opens upwards.
  assert.equal(growthOf(null, anchor, windowArea(900, 900)), 'up');
  assert.equal(growthOf(null, anchor, windowArea(900, 200)), 'down');
});

test('a drag released on the move carries its velocity; held still first, it is a hold', () => {
  // Moving right at 1 px/ms, released right away.
  const flick = dragTracker(0, 0, 0); for (let t = 16; t <= 160; t += 16) flick.move(t, 0, t);
  const fast = flick.release(165);
  assert.equal(fast.hold, false); assert.ok(Math.abs(fast.vx - 1000) < 1 && fast.vy === 0);
  // Stopped 200 ms before letting go: no velocity, not yet a hold.
  assert.deepEqual(flick.release(360), { vx: 0, vy: 0, hold: false });
  // Still for the hold time: the user placed it.
  assert.deepEqual(flick.release(160 + HOLD_MS), { vx: 0, vy: 0, hold: true });
  // Jitter of a few pixels while holding does not restart the hold.
  const steady = dragTracker(0, 0, 0); steady.move(100, 0, 50); steady.move(102, 1, 300); steady.move(99, -1, 500);
  assert.equal(steady.release(50 + HOLD_MS).hold, true);
  // Creeping slowly is still moving.
  const creep = dragTracker(0, 0, 0); for (let t = 0; t <= 1000; t += 50) creep.move(t / 25, 0, t);
  assert.equal(creep.release(1000).hold, false);
});

test('a browser preview stands in for the desktop layout', () => {
  assert.deepEqual(previewLayout('left', 800, 600).anchor, { x: 26, y: 300 });
  assert.equal(previewLayout('nonsense', 800, 600).edge, 'top');
  assert.equal(previewLayout('float', 800, 600).edge, null);
});

test('letting go snaps to the edge the flick points at; holding still floats right there', () => {
  // Released near the middle-left, no velocity: nearest edge is the left one.
  assert.deepEqual(dockTarget({ cx: 150, cy: 500 }, screenArea), { cx: GAP + PILL / 2, cy: 500, edge: 'left' });
  // The same point flicked right at speed lands on the right edge.
  assert.equal(dockTarget({ cx: 150, cy: 500, vx: 4000 }, screenArea).edge, 'right');
  assert.ok(Math.abs(project(1000) - 499) < 1, 'UIScrollView normal deceleration');
  // Held still before release: stays put, horizontal and floating.
  assert.deepEqual(dockTarget({ cx: 150, cy: 500, vx: 4000, hold: true }, screenArea), { cx: 150, cy: 500, edge: null });
  // Near the bottom edge it docks there, above the bottom of the work area.
  assert.deepEqual(dockTarget({ cx: 700, cy: 1060 }, screenArea), { cx: 700, cy: 1080 - GAP - PILL / 2, edge: 'bottom' });
});

test('a docked pill stays fully on screen, and the top edge has a centre detent', () => {
  assert.deepEqual(defaultDock(screenArea), { cx: 960, cy: 40 + GAP + PILL / 2, edge: 'top' });
  assert.equal(normalizeDock({ cx: 1000, cy: 0, edge: 'top' }, screenArea).cx, 960, 'near the middle lands in the middle');
  assert.equal(normalizeDock({ cx: 1300, cy: 0, edge: 'top' }, screenArea).cx, 1300);
  assert.ok(normalizeDock({ cx: 1919, cy: 0, edge: 'top' }, screenArea).cx <= 1920 - GAP - 64, 'not past the corner');
  assert.ok(normalizeDock({ cx: 0, cy: 41, edge: 'left' }, screenArea).cy >= 40 + GAP + 32);
  // A floating pill dragged half off screen comes back on.
  assert.deepEqual(normalizeDock({ cx: -50, cy: 2000, edge: null }, screenArea), { cx: GAP + 64, cy: 1080 - GAP - PILL / 2, edge: null });
});

test('the glide spring starts at the release velocity and settles on the target', () => {
  const start = springAt({ from: 0, to: 100, velocity: 800 }, 0);
  assert.equal(start.value, 0); assert.equal(start.done, false);
  const early = springAt({ from: 0, to: 100, velocity: 800 }, 0.001);
  assert.ok(Math.abs(early.value - 0.8) < 0.2, 'moves off at the release speed');
  const end = springAt({ from: 0, to: 100, velocity: 800 }, 1.2);
  assert.ok(Math.abs(end.value - 100) < 0.5 && end.done);
  let peak = 0; for (let t = 0; t < 1.2; t += 0.004) peak = Math.max(peak, springAt({ from: 0, to: 100 }, t).value);
  assert.ok(peak > 104 && peak < 105.5, 'bounce 0.3 by default: about 4.6 % overshoot');
  let smooth = 0; for (let t = 0; t < 1.2; t += 0.004) smooth = Math.max(smooth, springAt({ from: 0, to: 100, bounce: 0 }, t).value);
  assert.ok(smooth <= 100.0001, 'bounce 0 never overshoots');
});
