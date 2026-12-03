import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const styles = await readFile(new URL('../public/styles.css', import.meta.url), 'utf8');
const island = await readFile(new URL('../public/island.css', import.meta.url), 'utf8');
const settings = await readFile(new URL('../public/island-settings.css', import.meta.url), 'utf8');

// A damped spring's step response, the curve the linear() lists sample.
function spring(zeta, response, t) {
  const w = 2 * Math.PI / response, wd = w * Math.sqrt(1 - zeta * zeta);
  return 1 - Math.exp(-zeta * w * t) * (Math.cos(wd * t) + zeta * w / wd * Math.sin(wd * t));
}
function points(css, name) {
  const match = new RegExp(`${name}:\\s*linear\\(([^)]*)\\)`).exec(css);
  assert.ok(match, `${name} is defined`);
  return match[1].split(',').map(Number);
}

test('the ring fill uses the spring its comment names', () => {
  for (const [css, label] of [[styles, 'styles.css'], [island, 'island.css']]) {
    const fill = points(css, '--spring-fill');
    // 1000 ms sampled at 41 points: damping 0.58, response 0.55 s.
    fill.slice(0, -1).forEach((value, i) => assert.ok(Math.abs(value - spring(0.58, 0.55, i / 40)) < 1e-3, `${label} fill point ${i}`));
    assert.ok(Math.max(...fill) > 1.1 && Math.max(...fill) < 1.12, 'about 11 % overshoot');
    assert.match(css, /\.ring-value\.filling\s*\{[^}]*var\(--spring-fill\)[^}]*var\(--fill-delay/);
  }
});

test('slider knobs stay round and opaque, scaled evenly by the spring', () => {
  for (const [css, name] of [[styles, 'threshold-range'], [settings, 'range']]) {
    assert.match(css, new RegExp(`\\.${name}::-webkit-slider-thumb\\s*\\{[^}]*border-radius:\\s*50%[^}]*background:\\s*#fff;[^}]*transform:\\s*scale\\(var\\(--knob-scale, 1\\)\\)`));
    assert.doesNotMatch(css, /pressing::-webkit-slider-thumb|--knob-x|--knob-y/);
    assert.match(css, new RegExp(`\\.${name}::-webkit-slider-runnable-track\\s*\\{[^}]*var\\(--filled\\)`));
  }
});

test('no selector list mixes engine-specific pseudo-elements, which would drop the whole rule', () => {
  for (const css of [styles, island, settings]) {
    for (const [, selector] of css.matchAll(/([^{}]+)\{/g)) {
      assert.ok(!(/::-webkit-/.test(selector) && /::-moz-/.test(selector)), `mixed selector: ${selector.trim()}`);
    }
  }
});
