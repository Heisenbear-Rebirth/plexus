// A QR code (ISO/IEC 18004), byte mode, error correction level M, as a square
// matrix of booleans. Written here so the page needs no outside script.
const ECC = [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28];
const BLOCKS = [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21];
const EXP = new Uint8Array(512), LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) { EXP[i] = EXP[i + 255] = x; LOG[x] = i; x <<= 1; if (x & 256) x ^= 0x11d; }
const multiply = (a, b) => a && b ? EXP[LOG[a] + LOG[b]] : 0;

function divisor(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i++) { const next = new Array(poly.length + 1).fill(0); poly.forEach((c, j) => { next[j] ^= c; next[j + 1] ^= multiply(c, EXP[i]); }); poly = next; }
  return poly.slice(1);
}
function remainder(data, poly) {
  const out = new Array(poly.length).fill(0);
  for (const byte of data) { const factor = byte ^ out.shift(); out.push(0); poly.forEach((c, i) => { out[i] ^= multiply(c, factor); }); }
  return out;
}
const alignment = version => {
  if (version === 1) return [];
  const count = Math.floor(version / 7) + 2, size = version * 4 + 17, step = Math.ceil((size - 13) / (count * 2 - 2)) * 2, out = [6];
  for (let position = size - 7; out.length < count; position -= step) out.splice(1, 0, position);
  return out;
};
function capacity(version) {
  let bits = (16 * version + 128) * version + 64;
  if (version >= 2) { const n = Math.floor(version / 7) + 2; bits -= (25 * n - 10) * n - 55; if (version >= 7) bits -= 36; }
  return Math.floor(bits / 8);
}

export function qrMatrix(text) {
  const bytes = [...new TextEncoder().encode(text)];
  let version = 1; const room = v => capacity(v) - ECC[v] * BLOCKS[v];
  while (version <= 25 && bytes.length > room(version) - (version < 10 ? 2 : 3)) version++;
  if (version > 25) throw new Error('Too much text for a QR code.');
  // Length and data, padded to the version's size.
  const bits = [], put = (value, length) => { for (let i = length - 1; i >= 0; i--) bits.push(value >>> i & 1); };
  put(4, 4); put(bytes.length, version < 10 ? 8 : 16); bytes.forEach(b => put(b, 8)); put(0, Math.min(4, room(version) * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data = []; for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(''), 2));
  for (let pad = 0xec; data.length < room(version); pad ^= 0xec ^ 0x11) data.push(pad);
  // Blocks with their correction bytes, interleaved.
  const total = capacity(version), count = BLOCKS[version], ecc = ECC[version], short = count - total % count, length = Math.floor(total / count) - ecc, poly = divisor(ecc), blocks = [];
  for (let i = 0, at = 0; i < count; i++) { const size = length + (i < short ? 0 : 1), part = data.slice(at, at += size); blocks.push([part, remainder(part, poly)]); }
  const stream = [];
  for (let i = 0; i <= length; i++) for (const [part] of blocks) if (i < part.length) stream.push(part[i]);
  for (let i = 0; i < ecc; i++) for (const [, part] of blocks) stream.push(part[i]);

  const size = version * 4 + 17, grid = Array.from({ length: size }, () => new Array(size).fill(false)), fixed = Array.from({ length: size }, () => new Array(size).fill(false));
  const set = (x, y, dark) => { if (x >= 0 && y >= 0 && x < size && y < size) { grid[y][x] = dark; fixed[y][x] = true; } };
  for (let i = 0; i < size; i++) { set(6, i, i % 2 === 0); set(i, 6, i % 2 === 0); }
  for (const [cx, cy] of [[3, 3], [size - 4, 3], [3, size - 4]]) for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const d = Math.max(Math.abs(dx), Math.abs(dy)); set(cx + dx, cy + dy, d !== 2 && d !== 4); }
  const marks = alignment(version), last = marks.length - 1;
  marks.forEach((cx, i) => marks.forEach((cy, j) => { if (i === 0 && j === 0 || i === 0 && j === last || i === last && j === 0) return;
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) set(cx + dx, cy + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1); }));
  const format = mask => {
    let rest = mask; for (let i = 0; i < 10; i++) rest = rest << 1 ^ (rest >>> 9) * 0x537;
    const code = (mask << 10 | rest) ^ 0x5412, bit = i => (code >>> i & 1) === 1; // Level M is 00.
    for (let i = 0; i <= 5; i++) set(8, i, bit(i));
    set(8, 7, bit(6)); set(8, 8, bit(7)); set(7, 8, bit(8));
    for (let i = 9; i < 15; i++) set(14 - i, 8, bit(i));
    for (let i = 0; i < 8; i++) set(size - 1 - i, 8, bit(i));
    for (let i = 8; i < 15; i++) set(8, size - 15 + i, bit(i));
    set(8, size - 8, true);
  };
  format(0);
  if (version >= 7) { let rest = version; for (let i = 0; i < 12; i++) rest = rest << 1 ^ (rest >>> 11) * 0x1f25;
    const code = version << 12 | rest; for (let i = 0; i < 18; i++) { const dark = (code >>> i & 1) === 1, a = size - 11 + i % 3, b = Math.floor(i / 3); set(a, b, dark); set(b, a, dark); } }
  let index = 0;
  for (let right = size - 1; right >= 1; right -= 2) { if (right === 6) right = 5;
    for (let step = 0; step < size; step++) for (let j = 0; j < 2; j++) { const x = right - j, y = (right + 1 & 2) === 0 ? size - 1 - step : step;
      if (!fixed[y][x] && index < stream.length * 8) { grid[y][x] = (stream[index >>> 3] >>> 7 - (index & 7) & 1) === 1; index++; } } }
  // The mask that leaves the fewest confusing patterns.
  const masks = [(x, y) => (x + y) % 2, (x, y) => y % 2, x => x % 3, (x, y) => (x + y) % 3, (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2,
    (x, y) => x * y % 2 + x * y % 3, (x, y) => (x * y % 2 + x * y % 3) % 2, (x, y) => ((x + y) % 2 + x * y % 3) % 2];
  const apply = mask => { for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) if (!fixed[y][x] && masks[mask](x, y) === 0) grid[y][x] = !grid[y][x]; };
  let best = 0, lowest = Infinity;
  for (let mask = 0; mask < 8; mask++) { apply(mask); format(mask); const score = penalty(grid, size); if (score < lowest) { lowest = score; best = mask; } apply(mask); }
  apply(best); format(best); return grid;
}
function penalty(grid, size) {
  let score = 0, dark = 0;
  for (const read of [(a, b) => grid[a][b], (a, b) => grid[b][a]]) for (let a = 0; a < size; a++) {
    let run = 1, line = '';
    for (let b = 0; b < size; b++) { line += read(a, b) ? '1' : '0'; if (b && line[b] === line[b - 1]) { if (++run === 5) score += 3; else if (run > 5) score++; } else run = 1; }
    for (const pattern of ['10111010000', '00001011101']) for (let at = line.indexOf(pattern); at >= 0; at = line.indexOf(pattern, at + 1)) score += 40;
  }
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) { if (grid[y][x]) dark++;
    if (x && y && grid[y][x] === grid[y][x - 1] && grid[y][x] === grid[y - 1][x] && grid[y][x] === grid[y - 1][x - 1]) score += 3; }
  return score + Math.floor(Math.abs(dark * 20 - size * size * 10) / (size * size)) * 10;
}
