import { attachGlassSegmented } from './glass-segmented.mjs';

// How much traffic remote control causes, as Screen Time shows an app's use: a
// bar for each hour or day, and beneath it what each kind of device has used.
// The app on phones and Macs draws the same (remote/app/lib/ui/traffic_page.dart).
const KINDS = [['windows', 'Windows'], ['mac', 'Mac'], ['android', 'Android']];
const PERIODS = [['day', '天'], ['week', '周'], ['month', '月']];
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'], HEIGHT = 132;

const date = (text, more = 0) => { const [y, m, d] = text.split('-').map(Number); return new Date(y, m - 1, d + more); };
const name = d => [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
const short = d => `${d.getMonth() + 1}月${d.getDate()}日`;

// Counted in thousands, as phones and Macs do in their own settings.
export function bytes(n) {
  if (!n) return '0 KB';
  const [unit, size] = n >= 999.5e6 ? ['GB', 1e9] : n >= 999.5e3 ? ['MB', 1e6] : ['KB', 1e3], value = Math.max(n / size, 0.1);
  return `${Number(value.toFixed(unit === 'GB' ? (value < 100 ? 2 : 0) : value < 99.95 ? 1 : 0))} ${unit}`;
}
// The top of the chart: twice a round number, so that the line in the middle has one too.
export function topOf(peak) {
  const half = Math.max(peak, 1000) / 2, ten = 10 ** Math.floor(Math.log10(half));
  return 2 * ten * [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10].find(step => step * ten >= half * 0.9999);
}
export function titleOf({ period, from, to, today }) {
  const start = date(from), now = today >= from && today <= to, yesterday = name(date(today, -1)) === from;
  if (period === 'day') return `${now ? '今天 · ' : yesterday ? '昨天 · ' : ''}${short(start)} 周${WEEKDAYS[start.getDay()]}`;
  if (period === 'week') return `${now ? '本周 · ' : ''}${short(start)} – ${short(date(to))}`;
  return `${start.getFullYear()}年${start.getMonth() + 1}月`;
}
// What a bar stands for, and what is written under it.
export const barName = ({ period, from }, i) => { if (period === 'day') return `${i}:00 – ${i + 1}:00`; const d = date(from, i); return `${short(d)} 周${WEEKDAYS[d.getDay()]}`; };
export const tickOf = ({ period, from }, i) => period === 'day' ? (i % 6 ? '' : `${i}时`) : period === 'week' ? WEEKDAYS[date(from, i).getDay()] : i % 7 ? '' : String(i + 1);
const sum = values => values.reduce((a, b) => a + b, 0);

export function mountTraffic(doc, { request }) {
  const make = (tag, className, text) => { const node = doc.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };
  const node = make('section', 'remote-section'), card = make('div', 'settings-group traffic'); node.hidden = true;
  let period = 'week', at, report = null, chosen = null, asked = 0;

  const top = make('div', 'traffic-top'), choice = make('div', 'segmented settings-segmented'); choice.setAttribute('role', 'radiogroup'); choice.setAttribute('aria-label', '时间范围');
  for (const [value, label] of PERIODS) {
    const button = make('button', '', label); button.type = 'button'; button.setAttribute('role', 'radio'); button.setAttribute('aria-checked', String(value === period));
    button.addEventListener('click', () => { if (value === period) return; period = value; for (const b of choice.children) if (b.getAttribute('role') === 'radio') b.setAttribute('aria-checked', String(b === button)); void load(); });
    choice.append(button);
  }
  const arrow = (label, path, days) => {
    const button = make('button', 'icon-button traffic-step'); button.type = 'button'; button.setAttribute('aria-label', label); button.innerHTML = `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${path}"/></svg>`;
    button.addEventListener('click', () => { at = days(report); void load(); }); return button;
  };
  const back = arrow('往前', 'M10 3.5 5.5 8l4.5 4.5', r => name(date(r.from, -1))), on = arrow('往后', 'M6 3.5 10.5 8 6 12.5', r => name(date(r.to, 1)));
  const steps = make('div', 'traffic-steps'); steps.append(back, on); top.append(choice, steps);

  const head = make('div', 'traffic-head'), caption = make('p', 'traffic-caption'), total = make('p', 'traffic-total'), average = make('p', 'traffic-average'); head.setAttribute('aria-live', 'polite'); head.append(caption, total, average);
  const chart = make('div', 'traffic-chart'), plot = make('div', 'traffic-plot'), scale = make('div', 'traffic-scale'), ticks = make('div', 'traffic-ticks'), line = make('div', 'traffic-line');
  plot.tabIndex = 0; plot.setAttribute('role', 'group'); chart.append(plot, scale, ticks);
  const list = make('ul', 'traffic-list'), note = make('p', 'settings-note');
  card.append(top, head, chart, list); node.append(make('h4', 'settings-section-title', '流量'), card, note);

  const choose = index => { if (index === chosen) return; chosen = index; words(); for (const [i, bar] of [...plot.querySelectorAll('.traffic-bar')].entries()) bar.classList.toggle('dimmed', chosen !== null && i !== chosen); };
  const under = event => { const box = plot.getBoundingClientRect(), i = Math.floor((event.clientX - box.left) / box.width * report.bars.length); return report.bars[i] && sum(report.bars[i]) ? i : null; };
  plot.addEventListener('pointermove', event => choose(under(event))); plot.addEventListener('pointerdown', event => choose(under(event))); plot.addEventListener('pointerleave', () => choose(null)); plot.addEventListener('blur', () => choose(null));
  plot.addEventListener('keydown', event => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]; if (event.key === 'Escape' && chosen !== null) { event.stopPropagation(); return choose(null); }
    if (!step) return; event.preventDefault(); choose(Math.min(report.bars.length - 1, Math.max(0, chosen === null ? (step > 0 ? 0 : report.bars.length - 1) : chosen + step)));
  });

  // The figures of the whole range, or of the bar that is pointed at.
  function words() {
    const bar = chosen === null ? null : report.bars[chosen], all = report.totals, values = KINDS.map(([kind], i) => bar ? bar[i] : all[kind].received + all[kind].sent);
    caption.textContent = bar ? barName(report, chosen) : titleOf(report); total.textContent = bytes(sum(values));
    average.textContent = !bar && report.period !== 'day' && report.days ? `日均 ${bytes(sum(values) / report.days)}` : '\u00a0'; average.classList.toggle('keyed', average.textContent !== '\u00a0');
    for (const [i, [kind]] of KINDS.entries()) {
      const row = list.children[i]; row.querySelector('.traffic-value').textContent = bytes(values[i]);
      row.querySelector('small').textContent = bar ? '' : `接收 ${bytes(all[kind].received)} · 发送 ${bytes(all[kind].sent)}`;
    }
  }
  function draw() {
    const { bars } = report, highest = topOf(Math.max(...bars.map(sum))), mean = report.period !== 'day' && report.days ? sum(bars.map(sum)) / report.days : 0;
    plot.style.setProperty('--bars', bars.length); plot.setAttribute('aria-label', '流量图，用左右方向键查看每一' + (report.period === 'day' ? '小时' : '天'));
    plot.replaceChildren(...bars.map(values => {
      const bar = make('span', 'traffic-bar'), all = sum(values), height = all && Math.max(3, all / highest * HEIGHT), fill = make('span', 'traffic-fill'); fill.style.height = height + 'px'; fill.style.gap = (height > 24 ? 2 : height > 9 ? 1 : 0) + 'px';
      for (const [i, value] of values.entries()) if (value) { const part = make('span', 'traffic-' + KINDS[i][0]); part.style.flexGrow = value / all; fill.append(part); }
      bar.append(fill); return bar;
    }), line); line.hidden = !mean; line.style.bottom = mean / highest * HEIGHT + 'px';
    scale.replaceChildren(...[highest, highest / 2, 0].map(value => make('span', '', value ? bytes(value) : '0')));
    ticks.style.setProperty('--bars', bars.length); ticks.replaceChildren(...bars.map((_, i) => make('span', '', tickOf(report, i))));
    back.disabled = !report.first || report.first >= report.from; on.disabled = report.today <= report.to;
    note.textContent = `${report.first ? `从${short(date(report.first))}开始记录。` : '还没有记录。'}按远程控制收发的数据加上网络包头估算。电脑和设备各算各的，所以总量等于服务器收发的流量。`;
  }
  list.append(...KINDS.map(([kind, label]) => { const row = make('li'), copy = make('div'); copy.append(make('strong', '', label), make('small')); row.append(make('i', 'traffic-' + kind), copy, make('span', 'traffic-value')); return row; }));
  attachGlassSegmented(choice);

  // The earlier picture stays until the new one is there.
  async function load() {
    const mine = ++asked; let next; try { next = await request(`/api/remote/traffic?period=${period}${at ? '&at=' + at : ''}`); } catch { return; } // An older service does not count yet.
    if (mine !== asked) return;
    report = next; at = report.today >= report.from && report.today <= report.to ? undefined : report.from; chosen = null; draw(); words();
  }
  return { node, load, show(enabled) { node.hidden = !report || !enabled && !report.first; } };
}
