// Splits the backdrop reader's stdout (native/PlexusBackdrop.cs) into frames:
// a 32-byte little-endian header — "PXBD", sequence, x, y, width, height,
// step, 0 — and (width/step) × (height/step) BGRA pixels. Chunks are kept as
// they arrive and joined once per frame. Pure, for the tests.
export const MAGIC = 0x44425850;
export function frameParser(onFrame, { maxBytes = 64 * 1024 * 1024 } = {}) {
  let chunks = [], total = 0, header = null;
  const take = length => {
    const joined = chunks.length === 1 ? chunks[0] : Buffer.concat(chunks, total);
    chunks = joined.length > length ? [joined.subarray(length)] : []; total -= length;
    return joined.subarray(0, length);
  };
  const peek = length => { if (chunks[0].length < length) chunks = [Buffer.concat(chunks, total)]; return chunks[0]; };
  return chunk => {
    chunks.push(chunk); total += chunk.length;
    for (;;) {
      if (!header) {
        if (total < 32) return;
        const head = peek(32);
        if (head.readUInt32LE(0) !== MAGIC) throw new Error('backdrop stream out of step');
        const [sequence, x, y, width, height, step] = [1, 2, 3, 4, 5, 6].map(i => head.readInt32LE(i * 4));
        if (width <= 0 || height <= 0 || !(step === 1 || step === 2)) throw new Error('backdrop frame header invalid');
        const columns = Math.floor(width / step), rows = Math.floor(height / step), size = 32 + columns * rows * 4;
        if (size > maxBytes) throw new Error('backdrop frame too large');
        header = { sequence, x, y, width, height, step, columns, rows, size };
      }
      if (total < header.size) return;
      const frame = take(header.size), { size, ...fields } = header; header = null;
      onFrame({ ...fields, pixels: frame.subarray(32) });
    }
  };
}
