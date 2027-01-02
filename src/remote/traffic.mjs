// How much network traffic remote control causes, by the hour. All of it passes
// this computer, so it is counted here alone and every device shows the same.
export const KINDS = ['windows', 'mac', 'android'];
const HOUR = 3600000, DAY = 86400000, UNSAVED = 4 * 1024 * 1024;

// A message as the network carries it: with the headers of WebSocket and TLS, and those of each packet.
export const wire = bytes => bytes + 30 + 52 * Math.ceil((bytes + 30) / 1400);

const day = (date, more = 0) => new Date(date.getFullYear(), date.getMonth(), date.getDate() + more);
const name = date => [String(date.getFullYear()).padStart(4, '0'), date.getMonth() + 1, date.getDate()].map(n => String(n).padStart(2, '0')).join('-');
function parse(text) {
  const [, y, m, d] = /^(\d{4})-(\d\d)-(\d\d)$/.exec(text) ?? [], date = new Date(Number(y), Number(m) - 1, Number(d));
  if (!y || name(date) !== text) throw new Error('日期无效。'); return date;
}

export class Traffic {
  // `kindOf(device)` says what a paired device is, as far as it is known by then.
  constructor({ store, kindOf, now = Date.now }) { Object.assign(this, { store, kindOf, now }); this.hour = 0; this.size = 0; this.pending = new Map(); }
  // What one end received and sent; without a device it is this computer. Pings alone come
  // twice a minute, so this is written when the hour is over, not each time.
  count(device, received, sent) {
    const hour = Math.floor(this.now() / HOUR); if (hour !== this.hour) { this.save(); this.hour = hour; }
    const sum = this.pending.get(device) ?? [0, 0], more = [received && wire(received), sent && wire(sent)];
    this.pending.set(device, [sum[0] + more[0], sum[1] + more[1]]);
    if ((this.size += more[0] + more[1]) > UNSAVED) this.save();
  }
  save() {
    if (!this.pending.size) return;
    try { this.store.addTraffic([...this.pending].map(([device, sum]) => [this.hour, device === null ? 'windows' : this.kindOf(device), ...sum])); this.pending.clear(); this.size = 0; }
    catch { /* The next attempt has it too. */ }
  }
  // The day, week (from Monday) or month around a date: a bar for each hour or day,
  // with the bytes of each kind, and how many days of it there are records for.
  report({ period, at } = {}) {
    if (!['day', 'week', 'month'].includes(period)) throw new Error('统计范围无效。');
    this.save();
    const today = day(new Date(this.now())), wanted = at === undefined ? today : new Date(Math.min(parse(at), today));
    const start = period === 'day' ? wanted : period === 'week' ? day(wanted, -((wanted.getDay() + 6) % 7)) : new Date(wanted.getFullYear(), wanted.getMonth(), 1);
    const end = period === 'day' ? day(start, 1) : period === 'week' ? day(start, 7) : new Date(start.getFullYear(), start.getMonth() + 1, 1);
    const days = (a, b) => Math.round((b - a) / DAY), bars = Array.from({ length: period === 'day' ? 24 : days(start, end) }, () => KINDS.map(() => 0));
    const totals = Object.fromEntries(KINDS.map(kind => [kind, { received: 0, sent: 0 }]));
    for (const { hour, kind, received, sent } of this.store.trafficBetween(Math.floor(start / HOUR), Math.ceil(end / HOUR))) {
      const time = new Date(hour * HOUR), bar = bars[period === 'day' ? time.getHours() : days(start, day(time))]; if (!bar || !totals[kind]) continue;
      bar[KINDS.indexOf(kind)] += received + sent; totals[kind].received += received; totals[kind].sent += sent;
    }
    const since = this.store.firstTraffic(), first = since === null ? null : day(new Date(since * HOUR)), from = first && first > start ? first : start, to = day(today, 1) < end ? day(today, 1) : end;
    return { period, from: name(start), to: name(day(end, -1)), today: name(today), first: first && name(first), days: first ? Math.max(1, days(from, to)) : 0, bars, totals };
  }
}
