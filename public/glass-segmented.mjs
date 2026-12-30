// A segmented control whose selection is a Liquid Glass thumb, as in iOS 26.
// At rest the thumb is the usual raised pill. Pressed, it lifts into a glass
// lens: it grows (taller more than wider), magnifies the labels beneath it,
// bends them at the rim and catches a highlight; it can then be dragged
// across the segments, stretching with its speed, and on release it settles
// on the segment the flick points at. A tap on another segment sends the
// thumb gliding there, lifted into glass for the trip.
//
// The page keeps owning selection: the buttons stay real buttons, a drag ends
// in an ordinary click, and the thumb follows aria-checked / aria-pressed.
import { Spring } from './spring.mjs';

const MOVE = { duration: 0.42, bounce: 0.22 }, LIFT = { duration: 0.32, bounce: 0.35 }, JELLY = { duration: 0.3, bounce: 0.45 };
const LIFTED = { x: 0.12, y: 0.38 };
const SVG = 'http://www.w3.org/2000/svg';
const project = velocity => velocity / 1000 * 0.998 / (1 - 0.998);
// Past either end the thumb follows with growing resistance.
const rubberband = (overshoot, size) => Math.sign(overshoot) * (Math.abs(overshoot) * size * 0.55) / (size + 0.55 * Math.abs(overshoot));
const selected = button => button.getAttribute('aria-checked') === 'true' || button.getAttribute('aria-pressed') === 'true';

// One shared refraction filter: a lens map whose rim pushes samples outward,
// so the edge gathers what lies just beyond it, as a glass bevel does.
function refractionFilter(doc) {
  if (doc.getElementById('glass-seg-refract')) return;
  const width = 120, height = 48, canvas = doc.createElement('canvas'); canvas.width = width; canvas.height = height;
  const context = canvas.getContext('2d'), image = context.createImageData(width, height), radius = height / 2, bevel = height * 0.42;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const px = x + 0.5 - width / 2, py = y + 0.5 - height / 2;
    const qx = Math.abs(px) - (width / 2 - radius), qy = Math.abs(py) - (height / 2 - radius);
    const outside = Math.hypot(Math.max(qx, 0), Math.max(qy, 0)), distance = outside + Math.min(Math.max(qx, qy), 0) - radius;
    let nx = 0, ny = 0;
    if (qx > 0 && qy > 0) { nx = qx / outside; ny = qy / outside; } else if (qx > qy) nx = 1; else ny = 1;
    nx *= Math.sign(px) || 1; ny *= Math.sign(py) || 1;
    const rim = Math.min(1, Math.max(0, 1 + distance / bevel)), bend = 1 - Math.sqrt(Math.max(0, 1 - rim * rim));
    const i = (y * width + x) * 4;
    image.data[i] = Math.round(128 + 127 * nx * bend); image.data[i + 1] = Math.round(128 + 127 * ny * bend); image.data[i + 2] = 128; image.data[i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  const svg = doc.createElementNS(SVG, 'svg'); svg.setAttribute('width', '0'); svg.setAttribute('height', '0'); svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'glass-seg-defs');
  const filter = doc.createElementNS(SVG, 'filter');
  for (const [key, value] of Object.entries({ id: 'glass-seg-refract', x: '-0.25', y: '-0.6', width: '1.5', height: '2.2', primitiveUnits: 'objectBoundingBox', 'color-interpolation-filters': 'sRGB' })) filter.setAttribute(key, value);
  const map = doc.createElementNS(SVG, 'feImage');
  for (const [key, value] of Object.entries({ href: canvas.toDataURL(), x: '0', y: '0', width: '1', height: '1', preserveAspectRatio: 'none', result: 'map' })) map.setAttribute(key, value);
  const displace = doc.createElementNS(SVG, 'feDisplacementMap');
  for (const [key, value] of Object.entries({ in: 'SourceGraphic', in2: 'map', scale: '0.12', xChannelSelector: 'R', yChannelSelector: 'G' })) displace.setAttribute(key, value);
  filter.append(map, displace); svg.append(filter); doc.body.append(svg);
}

export function attachGlassSegmented(group) {
  if (group.glassSegmented) return group.glassSegmented;
  const doc = group.ownerDocument, reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const buttons = () => [...group.querySelectorAll(':scope > button')];
  refractionFilter(doc);
  group.classList.add('glass-seg');
  // thumb: the raised pill (solid), and a clipped glass body: a base the colour of
  // the track that hides the real labels, the magnified label copy bent by the
  // refraction filter, and the rim highlight.
  const part = name => { const node = doc.createElement('span'); node.className = name; return node; };
  const thumb = part('seg-thumb'), solid = part('seg-solid'), clip = part('seg-clip'), base = part('seg-base'), refract = part('seg-refract'), lens = part('seg-lens'), rim = part('seg-rim');
  thumb.setAttribute('aria-hidden', 'true'); refract.append(lens); clip.append(base, refract); thumb.append(solid, clip, rim); group.append(thumb);

  const x = new Spring(0, MOVE, 0.05), w = new Spring(0, MOVE, 0.05), lift = new Spring(0, LIFT, 0.001), sx = new Spring(1, JELLY, 0.0005), sy = new Spring(1, JELLY, 0.0005);
  let frame = 0, last = 0, placed = false, drag = null, travelling = false, swallow = false;

  // The lens holds a copy of the labels, aligned with the real ones; the
  // thumb's own scale magnifies it.
  function copyLabels() {
    lens.replaceChildren(...buttons().map(button => {
      const label = doc.createElement('span'); label.className = 'seg-lens-label'; label.textContent = button.textContent;
      const style = getComputedStyle(button); label.style.font = style.font; label.style.letterSpacing = style.letterSpacing;
      label.style.left = button.offsetLeft + 'px'; label.style.top = '0px'; // The thumb already sits at the buttons' top.
      label.style.width = button.offsetWidth + 'px'; label.style.height = button.offsetHeight + 'px';
      return label;
    }));
    lens.style.width = group.clientWidth + 'px'; lens.style.height = group.clientHeight + 'px';
  }
  function write() {
    const scaleX = 1 + LIFTED.x * lift.value, scaleY = 1 + LIFTED.y * lift.value;
    const amount = Math.max(0, Math.min(1, lift.value));
    thumb.style.setProperty('--lift', amount.toFixed(3)); thumb.classList.toggle('lifted', amount > 0.02);
    thumb.style.width = Math.max(0, w.value) + 'px';
    thumb.style.transform = `translateX(${x.value}px) scale(${(scaleX * sx.value).toFixed(4)}, ${(scaleY * sy.value).toFixed(4)})`;
    lens.style.transform = `translateX(${-x.value}px)`;
  }
  function tick(now) {
    frame = 0;
    const dt = Math.max(0.001, Math.min(0.064, (now - last) / 1000)); last = now;
    if (!drag) { const speed = Math.abs(x.velocity); sx.to(1 + Math.min(0.18, speed / 4000)); sy.to(1 - Math.min(0.08, speed / 9000)); }
    const active = [x, w, lift, sx, sy].map(spring => spring.step(dt)).some(Boolean);
    // A tap's trip ends: the glass settles back into the pill.
    if (travelling && Math.abs(x.value - x.target) < 3) { travelling = false; if (!drag) lift.to(0); }
    write();
    if (active || drag) frame = requestAnimationFrame(tick);
  }
  const wake = () => { if (!frame) { last = performance.now(); frame = requestAnimationFrame(tick); } };

  function targetOf(index) { const button = buttons()[index]; return button ? { x: button.offsetLeft, w: button.offsetWidth, top: button.offsetTop, h: button.offsetHeight } : null; }
  function selectedIndex() { return buttons().findIndex(selected); }
  // Follows the page's selection.
  function sync() {
    const index = selectedIndex(), target = targetOf(index);
    thumb.hidden = !target; if (!target) return;
    thumb.style.top = target.top + 'px'; thumb.style.height = target.h + 'px';
    if (!placed || reduced.matches || !group.offsetWidth) { x.jump(target.x); w.jump(target.w); lift.jump(0); placed = Boolean(group.offsetWidth); write(); return; }
    if (Math.abs(x.value - target.x) > 4 && !drag) { travelling = true; lift.to(0.55); }
    x.to(target.x); w.to(target.w); wake();
  }

  group.addEventListener('pointerdown', event => {
    if (event.button !== 0 || reduced.matches) return;
    const box = group.getBoundingClientRect(), px = event.clientX - box.left;
    if (px < x.value || px > x.value + w.value) return;
    drag = { id: event.pointerId, grab: px - x.value, start: event.clientX, moved: false, samples: [{ x: x.value, t: performance.now() }] };
    group.setPointerCapture(event.pointerId); lift.to(1); wake();
  });
  group.addEventListener('pointermove', event => {
    if (!drag || event.pointerId !== drag.id) return;
    if (!drag.moved && Math.abs(event.clientX - drag.start) < 3) return;
    drag.moved = true;
    const box = group.getBoundingClientRect(), max = group.clientWidth - w.value - 2, raw = event.clientX - box.left - drag.grab;
    const position = raw < 2 ? 2 + rubberband(raw - 2, group.clientWidth) : raw > max ? max + rubberband(raw - max, group.clientWidth) : raw;
    const now = performance.now(); drag.samples.push({ x: position, t: now }); while (drag.samples.length > 2 && now - drag.samples[0].t > 100) drag.samples.shift();
    const first = drag.samples[0], velocity = now > first.t ? (position - first.x) / ((now - first.t) / 1000) : 0;
    x.value = x.target = position; x.velocity = velocity;
    sx.to(1 + Math.min(0.18, Math.abs(velocity) / 4000)); sy.to(1 - Math.min(0.08, Math.abs(velocity) / 9000));
    wake();
  });
  function release(event) {
    if (!drag || event.pointerId !== drag.id) return;
    const moved = drag.moved; drag = null;
    if (moved) {
      // Settle on the segment nearest where the flick would come to rest.
      const resting = x.value + project(x.velocity) + w.value / 2, list = buttons();
      let best = 0; list.forEach((button, i) => { if (Math.abs(button.offsetLeft + button.offsetWidth / 2 - resting) < Math.abs(list[best].offsetLeft + list[best].offsetWidth / 2 - resting)) best = i; });
      // The click the browser sends for this release is swallowed once.
      swallow = true; setTimeout(() => { swallow = false; }, 0);
      if (best !== selectedIndex()) list[best].click();
      sync();
    }
    lift.to(0); wake();
  }
  group.addEventListener('pointerup', release); group.addEventListener('pointercancel', release);
  // The click that ends a drag is the thumb's own, not a tap on a segment.
  group.addEventListener('click', event => { if (swallow && event.isTrusted) { swallow = false; event.stopPropagation(); event.preventDefault(); } }, true);

  const observer = new MutationObserver(records => {
    if (records.some(record => record.type !== 'attributes')) copyLabels();
    sync();
  });
  for (const button of buttons()) observer.observe(button, { attributes: true, attributeFilter: ['aria-checked', 'aria-pressed'], childList: true, characterData: true, subtree: true });
  new ResizeObserver(() => { copyLabels(); placed = false; sync(); }).observe(group);
  copyLabels(); sync();
  return (group.glassSegmented = { sync });
}
