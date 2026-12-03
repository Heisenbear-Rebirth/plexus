// Island settings window. Every change is sent to the desktop app at once and
// applies to the island live; the island stays expanded meanwhile as a preview.
import { DEFAULTS, RANGES, TINTS, sanitizeAppearance } from './island-appearance.mjs';
import { attachSliderMotion } from './slider-motion.mjs';
import { attachGlassSegmented } from './glass-segmented.mjs';

const bridge = window.plexusIslandSettings || null;
const $ = id => document.getElementById(id);
const TINT_NAMES = { none: '无', graphite: '石墨', blue: '蓝色', indigo: '靛蓝', purple: '紫色', pink: '粉色', orange: '橙色', green: '绿色', teal: '青色' };
const SLIDERS = [
  { key: 'glassBlur', label: '磨砂', unit: ' px', step: 1, parent: 'glass-sliders' },
  { key: 'glassRefraction', label: '折射', unit: '%', step: 1, parent: 'glass-sliders' },
  { key: 'glassThickness', label: '边缘厚度', unit: ' px', step: 1, parent: 'glass-sliders' },
  { key: 'glassDispersion', label: '色散', unit: '%', step: 1, parent: 'glass-sliders' },
  { key: 'glassSpecular', label: '高光', unit: '%', step: 1, parent: 'glass-sliders' },
  { key: 'glassDim', label: '暗化', unit: '%', step: 1, parent: 'glass-sliders', hint: '背景越亮，会自动再加深一些' },
  { key: 'holdMs', label: '停住多久后不吸附', unit: ' 秒', step: 50, parent: 'hold-row', format: v => (v / 1000).toFixed(2) },
  { key: 'bounce', label: '弹性', unit: '', step: 0.01, parent: 'bounce-row', format: v => v.toFixed(2) },
];
let current = sanitizeAppearance(DEFAULTS), sending = Promise.resolve();
const controls = new Map();

function paint(range) {
  const min = Number(range.min), max = Number(range.max);
  range.style.setProperty('--fraction', String((Number(range.value) - min) / (max - min) || 0));
}
function buildSliders() {
  for (const spec of SLIDERS) {
    const [min, max] = RANGES[spec.key], wrap = document.createElement('div'), top = document.createElement('div');
    wrap.className = 'slider'; top.className = 'slider-top';
    const label = document.createElement('span'); label.className = 'label'; label.textContent = spec.label;
    if (spec.hint) { const small = document.createElement('small'); small.textContent = spec.hint; label.append(small); }
    const value = document.createElement('output'); value.className = 'value';
    const range = document.createElement('input'); range.type = 'range'; range.className = 'range'; range.min = min; range.max = max; range.step = spec.step;
    range.setAttribute('aria-label', spec.label);
    range.addEventListener('input', () => { paint(range); show(spec, value, Number(range.value)); change({ [spec.key]: Number(range.value) }); });
    top.append(label, value); wrap.append(top, range); $(spec.parent).append(wrap);
    attachSliderMotion(range);
    controls.set(spec.key, { range, value, spec });
  }
}
function show(spec, node, number) { node.textContent = (spec.format ? spec.format(number) : String(Math.round(number))) + spec.unit; }
function buildSwatches() {
  for (const [key, hex] of Object.entries(TINTS)) {
    const button = document.createElement('button'); button.type = 'button'; button.className = 'swatch'; button.dataset.value = key;
    button.setAttribute('role', 'radio'); button.setAttribute('aria-label', TINT_NAMES[key]); button.title = TINT_NAMES[key];
    if (hex) button.style.setProperty('--swatch', hex); else button.classList.add('none');
    button.addEventListener('click', () => change({ glassTint: key }));
    $('swatches').append(button);
  }
}

// ——— Sending changes: in order, each applied as soon as the app confirms ———
function change(changes) {
  current = sanitizeAppearance({ ...current, ...changes });
  reflect({ skipSliders: true });
  if (!bridge) return;
  sending = sending.then(() => bridge.set(changes)).then(saved => { if (saved) { current = sanitizeAppearance(saved); reflect({ skipSliders: true }); } }).catch(() => {});
}
function reflect({ skipSliders = false } = {}) {
  for (const group of document.querySelectorAll('.segmented[data-key]')) {
    for (const button of group.querySelectorAll('button')) button.setAttribute('aria-checked', String(current[group.dataset.key] === button.dataset.value));
  }
  for (const button of document.querySelectorAll('#presets button')) button.setAttribute('aria-checked', String(Math.abs(current.bounce - Number(button.dataset.bounce)) < 0.005));
  for (const input of document.querySelectorAll('input.switch[data-key]')) input.checked = current[input.dataset.key] === true;
  for (const button of document.querySelectorAll('.swatch')) button.setAttribute('aria-checked', String(current.glassTint === button.dataset.value));
  for (const [key, { range, value, spec }] of controls) {
    if (!skipSliders || document.activeElement !== range) { range.value = current[key]; paint(range); }
    show(spec, value, current[key]);
  }
  const glass = current.material === 'glass';
  $('glass-group').classList.toggle('collapsed', !glass); $('glass-group').inert = !glass;
  const hold = controls.get('holdMs'); hold.range.disabled = !current.autoSnap; $('hold-row').classList.toggle('disabled', !current.autoSnap);
}
function glassStatus(status) {
  const note = $('glass-status');
  if (status?.ok && status.reason === 'display') { note.hidden = false; note.textContent = '正在用兼容方式读取屏幕：背景变化后，玻璃里的画面会慢一点跟上。'; return; }
  if (!status || status.ok) { note.hidden = true; return; }
  note.hidden = false;
  note.textContent = status.reason === 'webgl' ? '这台电脑的显卡无法绘制液态玻璃，灵动岛会显示为烟熏玻璃。' : '没能读取屏幕画面，灵动岛暂时显示为烟熏玻璃（没有折射和模糊）。';
}

for (const group of document.querySelectorAll('.segmented[data-key]')) {
  group.addEventListener('click', event => { const button = event.target.closest('button'); if (button) change({ [group.dataset.key]: button.dataset.value }); });
}
$('presets').addEventListener('click', event => { const button = event.target.closest('button'); if (button) change({ bounce: Number(button.dataset.bounce) }); });
for (const input of document.querySelectorAll('input.switch[data-key]')) input.addEventListener('change', () => change({ [input.dataset.key]: input.checked }));
$('reset').addEventListener('click', async () => {
  if (!bridge) { current = sanitizeAppearance(DEFAULTS); reflect(); return; }
  const saved = await bridge.reset(); if (saved) { current = sanitizeAppearance(saved); reflect(); }
});

buildSwatches(); buildSliders();
for (const group of document.querySelectorAll('.segmented')) attachGlassSegmented(group);
if (bridge) {
  const initial = await bridge.get().catch(() => null);
  if (initial) { current = sanitizeAppearance(initial.settings); glassStatus(initial.glass); }
  bridge.onChange(value => { current = sanitizeAppearance(value); reflect({ skipSliders: true }); });
  bridge.onGlassStatus(glassStatus);
} else $('unavailable').hidden = false;
reflect();
$('settings').removeAttribute('aria-busy');
