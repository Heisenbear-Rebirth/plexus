// Slider knob on an Apple spring: it grows the moment the pointer goes down
// and settles back when let go. It stays a solid round knob; the stylesheet
// scales it by --knob-scale.
import { Spring } from './spring.mjs';

const PRESS = { duration: 0.3, bounce: 0.35 }, PRESSED = 1.3;
export function attachSliderMotion(range) {
  if (range.sliderMotion) return range.sliderMotion;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)'), scale = new Spring(1, PRESS, 0.0005);
  let frame = 0, last = 0, down = false;
  const write = () => range.style.setProperty('--knob-scale', scale.value.toFixed(4));
  const tick = now => {
    frame = 0;
    const active = scale.step(Math.max(0.001, Math.min(0.064, (now - last) / 1000))); last = now;
    write(); if (active) frame = requestAnimationFrame(tick);
  };
  const press = on => {
    down = on;
    if (reduced.matches) { scale.jump(on ? PRESSED : 1); write(); return; }
    scale.to(on ? PRESSED : 1);
    if (!frame) { last = performance.now(); frame = requestAnimationFrame(tick); }
  };
  range.addEventListener('pointerdown', () => press(true));
  const release = () => { if (down) press(false); };
  window.addEventListener('pointerup', release); range.addEventListener('pointercancel', release); range.addEventListener('lostpointercapture', release);
  write();
  return (range.sliderMotion = { press });
}
