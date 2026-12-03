import test from 'node:test';
import assert from 'node:assert/strict';
import { springParams, springStep, Spring, springEasing } from '../public/spring.mjs';
import { springAt } from '../desktop/island-dock.mjs';
import { sanitizeAppearance, glassUniforms, DEFAULTS } from '../public/island-appearance.mjs';
import { dragTracker } from '../public/island-layout.mjs';

test('springs follow Apple\'s duration and bounce formula', () => {
  const { mass, stiffness, damping } = springParams({ duration: 0.5, bounce: 0.3 });
  assert.equal(mass, 1);
  assert.ok(Math.abs(stiffness - (2 * Math.PI / 0.5) ** 2) < 1e-9);
  assert.ok(Math.abs(damping - 4 * Math.PI * 0.7 / 0.5) < 1e-9);
  // The damping ratio is 1 − bounce.
  for (const bounce of [0, 0.15, 0.3, 0.6]) {
    const p = springParams({ duration: 0.4, bounce });
    assert.ok(Math.abs(p.damping / (2 * Math.sqrt(p.stiffness)) - (1 - bounce)) < 1e-9);
  }
  const flattened = springParams({ duration: 0.5, bounce: -0.5 });
  assert.ok(Math.abs(flattened.damping - 4 * Math.PI / (0.5 * 0.5)) < 1e-9);
});

test('the exact solution matches a fine numerical integration in all three regimes', () => {
  for (const bounce of [0.35, 0, -0.4]) {
    const params = springParams({ duration: 0.5, bounce });
    let x = -1, v = 300; const dt = 1e-5;
    for (let t = 0; t < 0.3; t += dt) { const a = (-params.stiffness * x - params.damping * v) / params.mass; v += a * dt; x += v * dt; }
    const exact = springStep(params, -1, 300, 0.3);
    assert.ok(Math.abs(exact.offset - x) < 2e-3, `bounce ${bounce}: ${exact.offset} vs ${x}`);
  }
});

test('overshoot grows with bounce; bounce 0 never overshoots', () => {
  const peak = bounce => { let max = 0; for (let t = 0; t < 2; t += 0.002) max = Math.max(max, 1 + springStep(springParams({ duration: 0.5, bounce }), -1, 0, t).offset); return max; };
  assert.ok(peak(0) <= 1 + 1e-9);
  const zeta = 0.7, expected = 1 + Math.exp(-zeta * Math.PI / Math.sqrt(1 - zeta * zeta));
  assert.ok(Math.abs(peak(0.3) - expected) < 2e-3, 'bounce 0.3 overshoots about 4.6 %');
  assert.ok(peak(0.5) > peak(0.3));
});

test('retargeting mid-flight keeps the velocity, so a motion turns around without a seam', () => {
  const spring = new Spring(0, { duration: 0.5, bounce: 0.3 }).to(100);
  for (let i = 0; i < 6; i++) spring.step(1 / 60);
  const before = spring.velocity;
  spring.to(-50);
  assert.equal(spring.velocity, before, 'velocity is untouched by the new target');
  spring.step(1 / 60);
  assert.ok(spring.velocity > 0 && spring.velocity < before, 'it decelerates before reversing, never jumps');
  for (let i = 0; i < 240; i++) spring.step(1 / 60);
  assert.equal(spring.value, -50); assert.equal(spring.settled, true);
});

test('CSS easing samples the same spring until it settles', () => {
  const { easing, duration } = springEasing({ duration: 0.5, bounce: 0.3 });
  const stops = easing.slice(7, -1).split(',').map(Number);
  assert.equal(stops[0], 0); assert.equal(stops.at(-1), 1);
  assert.ok(Math.max(...stops) > 1.04 && Math.max(...stops) < 1.05);
  assert.ok(duration > 600 && duration < 1400, `settles in ${duration} ms`);
  assert.ok(Math.max(...springEasing({ duration: 0.5, bounce: 0 }).easing.slice(7, -1).split(',').map(Number)) <= 1);
});

test('the window glide uses the same spring as the page', () => {
  for (const bounce of [0, 0.3, 0.6]) for (const t of [0.05, 0.2, 0.5]) {
    const glide = springAt({ from: 0, to: 200, velocity: 900, duration: 0.45, bounce }, t);
    const page = springStep(springParams({ duration: 0.45, bounce }), -200, 900, t);
    assert.ok(Math.abs(glide.value - (200 + page.offset)) < 1e-6, `bounce ${bounce} at ${t}s`);
  }
});

test('island settings are clamped to their ranges and unknown values fall back', () => {
  assert.deepEqual(sanitizeAppearance({}), { ...DEFAULTS });
  const s = sanitizeAppearance({ holdMs: 99999, bounce: -1, material: 'glass', glassVariant: 'mirror', glassTint: 'blue', glassBlur: '7', autoSnap: 'no', extra: 1 });
  assert.equal(s.holdMs, 2000); assert.equal(s.bounce, 0); assert.equal(s.material, 'glass'); assert.equal(s.glassVariant, 'clear');
  assert.equal(s.glassTint, 'blue'); assert.equal(s.glassBlur, 7); assert.equal(s.autoSnap, true); assert.equal('extra' in s, false);
  assert.equal(sanitizeAppearance({ glassRefresh: 'turbo' }).glassRefresh, 'live'); assert.equal(sanitizeAppearance({ glassRefresh: 'saver' }).glassRefresh, 'saver');
  // Tinted is the more opaque, higher-contrast choice.
  const clear = glassUniforms({ glassTint: 'blue' }), tinted = glassUniforms({ glassTint: 'blue', glassVariant: 'tinted' });
  assert.ok(tinted.dim > clear.dim && tinted.blur > clear.blur && tinted.tintAmount > clear.tintAmount);
  assert.deepEqual(glassUniforms({}).tint, [0, 0, 0]); assert.equal(glassUniforms({}).tintAmount, 0);
});

test('the hold time is a setting', () => {
  const quick = dragTracker(0, 0, 0, 300); quick.move(50, 0, 20);
  assert.equal(quick.release(330).hold, true);
  const slow = dragTracker(0, 0, 0, 1500); slow.move(50, 0, 20);
  assert.equal(slow.release(330).hold, false); assert.equal(slow.release(1530).hold, true);
});
