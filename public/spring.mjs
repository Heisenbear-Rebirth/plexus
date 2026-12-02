// Apple's spring model (WWDC23 "Animate with springs"). A spring is described
// by a perceptual duration and a bounce, which map to physics as
//   mass = 1
//   stiffness = (2π ÷ duration)²
//   damping = 4π × (1 − bounce) ÷ duration        (bounce ≥ 0)
//   damping = 4π ÷ (duration × (1 + bounce))      (bounce < 0)
// so the damping ratio is 1 − bounce and duration is WWDC18's "response".
// Bounce 0 is smooth; Apple suggests staying at or below about 0.4 for UI.
export function springParams({ duration = 0.5, bounce = 0 } = {}) {
  const stiffness = (2 * Math.PI / duration) ** 2;
  const damping = bounce >= 0 ? 4 * Math.PI * (1 - bounce) / duration : 4 * Math.PI / (duration * (1 + bounce));
  return { mass: 1, stiffness, damping };
}

// Exact state `t` seconds on, for a spring `offset` away from its target and
// moving at `velocity` (towards positive offset). Returns the new offset and velocity.
export function springStep({ mass = 1, stiffness, damping }, offset, velocity, t) {
  const w0 = Math.sqrt(stiffness / mass), zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 0.9999) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta), decay = Math.exp(-zeta * w0 * t);
    const a = offset, b = (velocity + zeta * w0 * offset) / wd, cos = Math.cos(wd * t), sin = Math.sin(wd * t);
    return { offset: decay * (a * cos + b * sin), velocity: decay * ((b * wd - zeta * w0 * a) * cos - (a * wd + zeta * w0 * b) * sin) };
  }
  if (zeta <= 1.0001) {
    const decay = Math.exp(-w0 * t), b = velocity + w0 * offset;
    return { offset: (offset + b * t) * decay, velocity: (b - w0 * (offset + b * t)) * decay };
  }
  const root = w0 * Math.sqrt(zeta * zeta - 1), r1 = -zeta * w0 + root, r2 = -zeta * w0 - root;
  const c2 = (velocity - r1 * offset) / (r2 - r1), c1 = offset - c2;
  return { offset: c1 * Math.exp(r1 * t) + c2 * Math.exp(r2 * t), velocity: c1 * r1 * Math.exp(r1 * t) + c2 * r2 * Math.exp(r2 * t) };
}

// One animated value. Changing the target keeps the current value and
// velocity, so an interrupted motion turns around without a seam.
// `precision` is how close counts as settled, in the value's own units.
export class Spring {
  constructor(value = 0, spec = {}, precision = 0.01) { this.value = value; this.target = value; this.velocity = 0; this.precision = precision; this.configure(spec); }
  configure(spec) { this.params = springParams(spec); return this; }
  to(target, spec) { if (spec) this.configure(spec); this.target = target; return this; }
  jump(value) { this.value = this.target = value; this.velocity = 0; return this; }
  // Kicks the value with extra velocity (units per second), as a flick does.
  kick(velocity) { this.velocity += velocity; return this; }
  get settled() { return Math.abs(this.value - this.target) < this.precision && Math.abs(this.velocity) < this.precision * 5; }
  step(seconds) {
    if (this.settled) { this.value = this.target; this.velocity = 0; return false; }
    const next = springStep(this.params, this.value - this.target, this.velocity, Math.min(seconds, 0.064));
    this.value = this.target + next.offset; this.velocity = next.velocity;
    return true;
  }
}

// The same spring as a CSS easing, for transitions that need no velocity
// hand-off: `linear()` stops sampled until the spring settles, and the time
// that takes. Unit step response from rest.
export function springEasing(spec, { tolerance = 0.001, maxSeconds = 2.5 } = {}) {
  const params = springParams(spec), frame = 1 / 60;
  let settle = maxSeconds;
  for (let t = 0; t <= maxSeconds; t += frame) {
    const s = springStep(params, -1, 0, t);
    if (Math.abs(s.offset) < tolerance && Math.abs(s.velocity) < tolerance * 10 && t > 0) { settle = t; break; }
  }
  const count = Math.max(12, Math.min(90, Math.round(settle / frame))), stops = [];
  for (let i = 0; i <= count; i++) stops.push(i === count ? 1 : Math.round((1 + springStep(params, -1, 0, settle * i / count).offset) * 10000) / 10000);
  return { easing: `linear(${stops.join(', ')})`, duration: Math.round(settle * 1000) };
}
