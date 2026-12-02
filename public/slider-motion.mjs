// iOS-style slider knob on Apple springs: pressed, it grows into a wide
// capsule the moment the pointer goes down; dragged, it stretches with the
// drag speed and wobbles back when the finger stops; let go, it springs back
// to a dot. The stylesheet scales the knob by --knob-x and --knob-y.
import { Spring } from './spring.mjs';

const PRESS = { duration: 0.32, bounce: 0.35 }, JELLY = { duration: 0.3, bounce: 0.5 };
export function attachSliderMotion(range) {
  if (range.sliderMotion) return range.sliderMotion;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const pressX = new Spring(1, PRESS, 0.0005), pressY = new Spring(1, PRESS, 0.0005), sx = new Spring(1, JELLY, 0.0005), sy = new Spring(1, JELLY, 0.0005);
  let frame = 0, last = 0, speed = 0, lastValue = Number(range.value), lastAt = 0, down = false;
  const write = () => {
    range.style.setProperty('--knob-x', (pressX.value * sx.value).toFixed(4));
    range.style.setProperty('--knob-y', (pressY.value * sy.value).toFixed(4));
  };
  const tick = now => {
    frame = 0;
    const dt = Math.max(0.001, Math.min(0.064, (now - last) / 1000)); last = now;
    // Speed fades quickly once the value stops changing, so the stretch relaxes.
    speed *= Math.exp(-dt * 14);
    const stretch = reduced.matches ? 0 : Math.min(0.3, speed / 2600);
    sx.to(1 + stretch); sy.to(1 - stretch * 0.45);
    const active = [pressX, pressY, sx, sy].map(spring => spring.step(dt)).some(Boolean);
    write();
    if (active || speed > 2) frame = requestAnimationFrame(tick);
  };
  const wake = () => { if (!frame) { last = performance.now(); frame = requestAnimationFrame(tick); } };
  const press = on => {
    down = on; range.classList.toggle('pressing', on);
    const x = on ? 1.45 : 1, y = on ? 1.18 : 1;
    if (reduced.matches) { pressX.jump(x); pressY.jump(y); write(); return; }
    pressX.to(x); pressY.to(y); wake();
  };
  range.addEventListener('pointerdown', () => press(true));
  const release = () => { if (down) { speed = 0; press(false); } };
  window.addEventListener('pointerup', release); range.addEventListener('pointercancel', release); range.addEventListener('lostpointercapture', release);
  range.addEventListener('input', () => {
    const now = performance.now(), value = Number(range.value), span = Number(range.max) - Number(range.min) || 1;
    const pixels = Math.abs(value - lastValue) / span * range.clientWidth, seconds = Math.max(0.008, (now - (lastAt || now)) / 1000);
    speed = speed * 0.5 + (pixels / seconds) * 0.5; lastValue = value; lastAt = now;
    if (down) wake();
  });
  write();
  return (range.sliderMotion = { press });
}
