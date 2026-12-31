// The island page of Settings (desktop app only): snapping, springiness and
// the Liquid Glass material. Every change goes to the desktop app at once and
// applies to the island live; while this page shows, the island stays open
// as a preview if that is wanted.
import { DEFAULTS, RANGES, TINTS, sanitizeAppearance } from './island-appearance.mjs';
import { attachSliderMotion } from './slider-motion.mjs';
import { attachGlassSegmented } from './glass-segmented.mjs';

const TINT_NAMES = { none: '无', graphite: '石墨', blue: '蓝色', indigo: '靛蓝', purple: '紫色', pink: '粉色', orange: '橙色', green: '绿色', teal: '青色' };
const SLIDERS = {
  glassBlur: { label: '磨砂', unit: ' px', step: 1 },
  glassRefraction: { label: '折射', unit: '%', step: 1 },
  glassThickness: { label: '边缘厚度', unit: ' px', step: 1 },
  glassDispersion: { label: '色散', unit: '%', step: 1 },
  glassSpecular: { label: '高光', unit: '%', step: 1 },
  glassDim: { label: '暗化', unit: '%', step: 1, hint: '背景越亮，会自动再加深一些' },
  holdMs: { label: '停住多久后不吸附', unit: ' 秒', step: 50, format: v => (v / 1000).toFixed(2) },
  bounce: { label: '弹性', unit: '', step: 0.01, format: v => v.toFixed(2) },
};

export function mountIslandSettings(container, bridge) {
  const doc = container.ownerDocument;
  const make = (tag, className, text) => { const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  let current = sanitizeAppearance(DEFAULTS), sending = Promise.resolve(), shown = false;
  const controls = { segmented: [], switches: [], sliders: new Map(), swatches: [] };

  // ——— Building blocks, in the management page's own controls ———
  const section = (id, title) => { const node = make('section', 'settings-section'); node.id = id; node.append(make('h4', 'settings-section-title', title)); container.append(node); return node; };
  const group = parent => { const node = make('div', 'settings-group'); parent.append(node); return node; };
  const row = (parent, title, hint) => {
    const node = make('div', 'setting-row'), copy = make('div'); copy.append(make('strong', '', title)); if (hint) copy.append(make('p', '', hint));
    node.append(copy); parent.append(node); return node;
  };
  const segmented = (parent, key, label, options) => {
    const node = make('div', 'segmented settings-segmented'); node.setAttribute('role', 'radiogroup'); node.setAttribute('aria-label', label); node.dataset.key = key;
    for (const [value, text] of options) { const b = make('button', '', text); b.type = 'button'; b.setAttribute('role', 'radio'); b.dataset.value = value; node.append(b); }
    node.addEventListener('click', event => { const b = event.target.closest('button'); if (b?.dataset.value) change({ [key]: key === 'bounce' ? Number(b.dataset.value) : b.dataset.value }); });
    parent.append(node); controls.segmented.push(node); return node;
  };
  const toggle = (parent, key, label) => {
    const node = make('button', 'switch'); node.type = 'button'; node.setAttribute('role', 'switch'); node.setAttribute('aria-label', label); node.dataset.key = key;
    node.addEventListener('click', () => change({ [key]: !current[key] }));
    parent.append(node); controls.switches.push(node); return node;
  };
  const slider = (parent, key) => {
    const spec = SLIDERS[key], [min, max] = RANGES[key], wrap = make('div', 'settings-slider'), top = make('div', 'settings-slider-top');
    const label = make('span', 'settings-slider-label', spec.label); if (spec.hint) label.append(make('small', '', spec.hint));
    const value = make('output', 'settings-slider-value'), range = make('input', 'threshold-range');
    range.type = 'range'; range.min = min; range.max = max; range.step = spec.step; range.setAttribute('aria-label', spec.label);
    range.addEventListener('input', () => { paint(range); show(spec, value, Number(range.value)); change({ [key]: Number(range.value) }); });
    top.append(label, value); wrap.append(top, range); parent.append(wrap); attachSliderMotion(range);
    controls.sliders.set(key, { range, value, spec, wrap });
  };
  const note = (parent, text, className = 'settings-note') => { const node = make('p', className, text); parent.append(node); return node; };
  const paint = range => range.style.setProperty('--fraction', String((Number(range.value) - Number(range.min)) / (Number(range.max) - Number(range.min)) || 0));
  const show = (spec, node, number) => { node.textContent = (spec.format ? spec.format(number) : String(Math.round(number))) + spec.unit; };

  // ——— The page ———
  // The island as a whole, on or off. An older desktop app has no switch here
  // (only the tray's).
  let visible = true;
  const showSection = section('island-show', ''), showRow = row(group(showSection), '显示灵动岛', '关闭后灵动岛不再显示，也不再读取屏幕；托盘菜单里也可以打开或关闭');
  const showSwitch = make('button', 'switch'); showSwitch.type = 'button'; showSwitch.setAttribute('role', 'switch'); showSwitch.setAttribute('aria-label', '显示灵动岛');
  showRow.append(showSwitch); showSection.querySelector('.settings-section-title').remove();
  showSection.hidden = typeof bridge.setVisible !== 'function';
  showSwitch.addEventListener('click', async () => {
    visible = !visible; reflect({ keepFocused: true });
    const saved = await bridge.setVisible(visible).catch(() => null);
    if (typeof saved === 'boolean') { visible = saved; reflect({ keepFocused: true }); }
  });
  const lookSection = section('island-look', '外观'), look = group(lookSection);
  segmented(row(look, '材质'), 'material', '材质', [['classic', '经典'], ['glass', '液态玻璃']]);
  toggle(row(look, '设置时保持灵动岛展开', '方便边调边看'), 'previewWhileEditing', '设置时保持灵动岛展开');

  const glassSection = section('island-glass', '液态玻璃'), glass = group(glassSection);
  segmented(row(glass, '样式', '着色更不透明、对比更高，和 iOS 26.1 一样'), 'glassVariant', '玻璃样式', [['clear', '清透'], ['tinted', '着色']]);
  const swatchRow = row(glass, '颜色'), swatches = make('div', 'swatches'); swatches.setAttribute('role', 'radiogroup'); swatches.setAttribute('aria-label', '玻璃颜色');
  for (const [key, hex] of Object.entries(TINTS)) {
    const b = make('button', 'swatch'); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-label', TINT_NAMES[key]); b.title = TINT_NAMES[key]; b.dataset.value = key;
    if (hex) b.style.setProperty('--swatch', hex); else b.classList.add('none');
    b.addEventListener('click', () => change({ glassTint: key })); swatches.append(b); controls.swatches.push(b);
  }
  swatchRow.append(swatches);
  toggle(row(glass, '高光跟随指针', '按下时玻璃会微微鼓起'), 'glassInteractive', '高光跟随指针');
  segmented(row(glass, '背景刷新', '背景变化时，玻璃跟上的快慢'), 'glassRefresh', '背景刷新', [['live', '实时'], ['balanced', '均衡'], ['saver', '省电']]);
  const sliders = group(glassSection);
  for (const key of ['glassBlur', 'glassRefraction', 'glassThickness', 'glassDispersion', 'glassSpecular', 'glassDim']) slider(sliders, key);
  note(glassSection, '液态玻璃要读取灵动岛后面的屏幕画面，用来计算折射和模糊。画面只在本机内存里用于绘制，不保存、不上传；开启期间，截图和录屏里不会出现灵动岛。背景不变时几乎不占资源；背景一直在变（比如后面在播视频）时，“实时”会多用一些 CPU，可改用“均衡”或“省电”。');
  const status = note(glassSection, '', 'settings-note warn fold'); status.hidden = true;

  const snapSection = section('island-snap', '吸附'), snap = group(snapSection);
  toggle(row(snap, '松手时吸附到屏幕边缘'), 'autoSnap', '松手时吸附到屏幕边缘');
  slider(snap, 'holdMs');
  note(snapSection, '拖动时停住这么久，灵动岛会“落下”，恢复原来的大小；这时松手，它就留在原地，不吸附到边缘。');

  const motionSection = section('island-motion', '动画'), motion = group(motionSection);
  segmented(row(motion, '预设'), 'bounce', '动画预设', [['0', '平滑'], ['0.15', '灵敏'], ['0.3', '弹性']]);
  slider(motion, 'bounce');
  note(motionSection, '采用 Apple 的弹簧公式：用时长和弹性描述弹簧，阻尼比 = 1 − 弹性。弹性为 0 时不过冲；Apple 建议界面元素不超过 0.4 左右。');

  const actions = make('div', 'settings-actions'), reset = make('button', 'text-button', '恢复灵动岛的默认设置'); reset.type = 'button';
  reset.addEventListener('click', async () => { const saved = await bridge.reset().catch(() => null); if (saved) { current = sanitizeAppearance(saved); reflect(); } });
  actions.append(reset); container.append(actions);
  for (const node of controls.segmented) attachGlassSegmented(node);

  // ——— Keeping controls and settings in step ———
  function change(changes) {
    current = sanitizeAppearance({ ...current, ...changes }); reflect({ keepFocused: true });
    if ('previewWhileEditing' in changes) bridge.preview(shown && current.previewWhileEditing);
    sending = sending.then(() => bridge.set(changes)).then(saved => { if (saved) { current = sanitizeAppearance(saved); reflect({ keepFocused: true }); } }).catch(() => {});
  }
  function reflect({ keepFocused = false } = {}) {
    for (const node of controls.segmented) for (const b of node.querySelectorAll('button')) {
      const value = node.dataset.key === 'bounce' ? Math.abs(current.bounce - Number(b.dataset.value)) < 0.005 : current[node.dataset.key] === b.dataset.value;
      b.setAttribute('aria-checked', String(value));
    }
    for (const node of controls.switches) node.setAttribute('aria-checked', String(current[node.dataset.key] === true));
    for (const b of controls.swatches) b.setAttribute('aria-checked', String(current.glassTint === b.dataset.value));
    for (const [key, { range, value, spec }] of controls.sliders) {
      if (!keepFocused || doc.activeElement !== range) { range.value = current[key]; paint(range); }
      show(spec, value, current[key]);
    }
    showSwitch.setAttribute('aria-checked', String(visible));
    const isGlass = current.material === 'glass';
    for (const node of [lookSection, snapSection, motionSection]) { node.classList.toggle('dimmed', !visible); node.inert = !visible; }
    glassSection.classList.toggle('dimmed', !visible || !isGlass); glassSection.inert = !visible || !isGlass;
    const hold = controls.sliders.get('holdMs'); hold.range.disabled = !current.autoSnap; hold.wrap.classList.toggle('dimmed', !current.autoSnap);
  }
  function glassStatus(value) {
    if (value?.ok && value.reason === 'display') { status.hidden = false; status.textContent = '正在用兼容方式读取屏幕：背景变化后，玻璃里的画面会慢一点跟上。'; return; }
    if (!value || value.ok) { status.hidden = true; return; }
    status.hidden = false;
    status.textContent = value.reason === 'webgl' ? '这台电脑的显卡无法绘制液态玻璃，灵动岛会显示为烟熏玻璃。' : '没能读取屏幕画面，灵动岛暂时显示为烟熏玻璃（没有折射和模糊）。';
  }
  bridge.onChange(value => { current = sanitizeAppearance(value); reflect({ keepFocused: true }); });
  bridge.onGlassStatus(glassStatus);
  bridge.onVisible?.(on => { visible = on; reflect({ keepFocused: true }); });
  reflect();
  return {
    // Called when the page is shown or hidden.
    async visible(on) {
      shown = on;
      if (on) { const initial = await bridge.get().catch(() => null); if (initial) { current = sanitizeAppearance(initial.settings); if (typeof initial.visible === 'boolean') visible = initial.visible; glassStatus(initial.glass); reflect(); } }
      bridge.preview(on && current.previewWhileEditing);
    },
  };
}
