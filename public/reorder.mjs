// Long-press to pick a row up and drag it to a new place, as in iOS lists.
// Holding still for a moment lifts the row (it grows a little and casts a
// shadow); the others slide aside as it passes; letting go settles it into the
// gap. Moving before the press completes is an ordinary scroll or click. With
// the keyboard, Alt+Up/Down moves the focused row. The page decides which rows
// can move (pick) and saves the new order (onDrop).
const HOLD_MS = 380, SLOP = 6, EDGE = 36;

export function enableReorder(container, { pick, keyOf, onDrop, onStart = () => {}, onEnd = () => {} }) {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let press = null, drag = null, swallow = false;
  const contentY = clientY => clientY + container.scrollTop;
  const clear = node => { node.style.transform = ''; node.style.transition = ''; node.classList.remove('reorder-lifted', 'reorder-shifting'); };

  function cancelPress() { if (press) { clearTimeout(press.timer); press = null; } }
  function lift() {
    const { item, list, kind, y, id } = press; press = null;
    const rects = list.map(node => { const r = node.getBoundingClientRect(); return { top: contentY(r.top), bottom: contentY(r.bottom), height: r.height }; });
    const index = list.indexOf(item), next = rects[index + 1] || rects[index - 1];
    const gap = next ? Math.max(0, index + 1 < rects.length ? next.top - rects[index].bottom : rects[index].top - next.bottom) : 0;
    drag = { item, list, kind, rects, index, target: index, id, start: contentY(y), lastY: y, room: rects[index].height + gap };
    try { container.setPointerCapture(id); } catch { /* the move handler still sees it */ }
    container.classList.add('reordering'); item.classList.add('reorder-lifted');
    for (const node of list) if (node !== item) node.classList.add('reorder-shifting');
    swallow = true; onStart(kind);
  }
  function follow(clientY) {
    const { item, list, rects, index, room } = drag, dy = contentY(clientY) - drag.start;
    item.style.transform = `translateY(${dy}px)`;
    const center = (rects[index].top + rects[index].bottom) / 2 + dy;
    const target = list.reduce((count, _, i) => i !== index && (rects[i].top + rects[i].bottom) / 2 < center ? count + 1 : count, 0);
    list.forEach((node, i) => {
      if (i === index) return;
      const shift = i < index && i >= target ? room : i > index && i <= target ? -room : 0;
      node.style.transform = shift ? `translateY(${shift}px)` : '';
    });
    drag.target = target;
  }
  // Near the top or bottom edge the list scrolls under the lifted row.
  function edgeScroll() {
    if (!drag) return;
    const box = container.getBoundingClientRect(), y = drag.lastY;
    const speed = y < box.top + EDGE ? -(box.top + EDGE - y) / 3 : y > box.bottom - EDGE ? (y - box.bottom + EDGE) / 3 : 0;
    if (speed) { container.scrollTop += speed; follow(y); requestAnimationFrame(edgeScroll); }
  }
  function finish(commit) {
    const { item, list, rects, index, target, kind } = drag; drag = null;
    const done = () => {
      for (const node of list) clear(node);
      container.classList.remove('reordering');
      if (commit && target !== index) {
        const order = list.slice(); order.splice(index, 1); order.splice(target, 0, item);
        // Move the row in the page now, so nothing jumps while the order is saved.
        const anchor = order[target + 1] || null;
        if (anchor) anchor.before(item); else order[target - 1].after(item);
        void onDrop(order.map(node => keyOf(node, kind)), kind, item);
      }
      onEnd(kind);
    };
    const shift = !commit || target === index ? 0 : target > index ? rects[target].bottom - rects[index].bottom : rects[target].top - rects[index].top;
    if (reduced.matches) { done(); return; }
    if (!commit) for (const node of list) if (node !== item) { node.style.transform = ''; }
    item.style.transition = 'transform 260ms var(--spring, ease-out), scale 240ms var(--spring, ease-out), box-shadow 200ms ease';
    item.style.transform = `translateY(${shift}px)`; item.classList.remove('reorder-lifted');
    setTimeout(done, 270);
  }

  container.addEventListener('pointerdown', event => {
    if (event.button !== 0 || drag || press) return;
    const picked = pick(event.target);
    if (!picked) return;
    press = { ...picked, x: event.clientX, y: event.clientY, id: event.pointerId };
    press.timer = setTimeout(lift, HOLD_MS);
  });
  container.addEventListener('pointermove', event => {
    if (press && event.pointerId === press.id) { if (Math.hypot(event.clientX - press.x, event.clientY - press.y) > SLOP) cancelPress(); return; }
    if (!drag || event.pointerId !== drag.id) return;
    event.preventDefault(); drag.lastY = event.clientY; follow(event.clientY); edgeScroll();
  });
  const release = commit => event => {
    if (press && event.pointerId === press.id) cancelPress();
    if (!drag || event.pointerId !== drag.id) return;
    finish(commit);
    setTimeout(() => { swallow = false; }, 0);
  };
  container.addEventListener('pointerup', release(true));
  container.addEventListener('pointercancel', release(false));
  container.addEventListener('lostpointercapture', event => { if (drag && event.pointerId === drag.id) finish(true); });
  // The click that ends a lift is not a tap on the row.
  container.addEventListener('click', event => { if (swallow) { swallow = false; event.stopPropagation(); event.preventDefault(); } }, true);
  container.addEventListener('contextmenu', event => { if (press || drag) event.preventDefault(); });
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && drag) { event.preventDefault(); finish(false); return; }
    if (!event.altKey || !['ArrowUp', 'ArrowDown'].includes(event.key) || !container.contains(document.activeElement)) return;
    const picked = pick(document.activeElement);
    if (!picked) return;
    const { item, list, kind } = picked, index = list.indexOf(item), target = index + (event.key === 'ArrowUp' ? -1 : 1);
    if (target < 0 || target >= list.length) return;
    event.preventDefault();
    const order = list.slice(); order.splice(index, 1); order.splice(target, 0, item);
    const focused = document.activeElement;
    if (event.key === 'ArrowUp') list[target].before(item); else list[target].after(item);
    focused.focus();
    void onDrop(order.map(node => keyOf(node, kind)), kind, item);
  });
}
