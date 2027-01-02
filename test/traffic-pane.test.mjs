import test from 'node:test';
import assert from 'node:assert/strict';
import { barName, bytes, tickOf, titleOf, topOf } from '../public/traffic-pane.mjs';

// remote/app/test/traffic_test.dart holds the app to the same words and numbers.
test('amounts are short and counted in thousands', () => {
  const amounts = [0, 1, 960, 1000, 9960, 99940, 99960, 999499, 999500, 1234567, 53.3e6, 999.4e6, 999.5e6, 1.234e9, 20e9, 123.4e9];
  assert.deepEqual(amounts.map(bytes), ['0 KB', '0.1 KB', '1 KB', '1 KB', '10 KB', '99.9 KB', '100 KB', '999 KB', '1 MB', '1.2 MB', '53.3 MB', '999 MB', '1 GB', '1.23 GB', '20 GB', '123 GB']);
});

test('the chart ends at twice a round number, close above its highest bar', () => {
  assert.deepEqual([0, 1000, 2001, 220e6, 300e6, 301e6, 900e6, 1.9e9].map(topOf), [1000, 1000, 3000, 300e6, 300e6, 400e6, 1000e6, 2e9]);
});

test('a range and its bars are named as a calendar does', () => {
  const day = { period: 'day', from: '2026-12-31', to: '2026-12-31', today: '2027-01-01' }, week = { period: 'week', from: '2026-12-28', to: '2027-01-03', today: '2027-01-01' }, month = { period: 'month', from: '2026-12-01', to: '2026-12-31', today: '2027-01-01' };
  assert.deepEqual([day, { ...day, today: '2026-12-31' }, { ...day, today: '2027-01-05' }, week, { ...week, today: '2027-01-04' }, month].map(titleOf), ['昨天 · 12月31日 周四', '今天 · 12月31日 周四', '12月31日 周四', '本周 · 12月28日 – 1月3日', '12月28日 – 1月3日', '2026年12月']);
  assert.deepEqual([barName(day, 9), barName(week, 4), barName(month, 30)], ['9:00 – 10:00', '1月1日 周五', '12月31日 周四']);
  assert.deepEqual([0, 5, 18].map(i => tickOf(day, i)), ['0时', '', '18时']); assert.equal([0, 1, 2, 3, 4, 5, 6].map(i => tickOf(week, i)).join(''), '一二三四五六日'); assert.deepEqual([0, 1, 7, 28].map(i => tickOf(month, i)), ['1', '', '8', '29']);
});
