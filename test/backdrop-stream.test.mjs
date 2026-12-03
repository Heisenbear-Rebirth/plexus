import test from 'node:test';
import assert from 'node:assert/strict';
import { frameParser, MAGIC } from '../desktop/backdrop-stream.mjs';

function frame(sequence, x, y, width, height, step, fill) {
  const columns = Math.floor(width / step), rows = Math.floor(height / step), buffer = Buffer.alloc(32 + columns * rows * 4, fill);
  [MAGIC, sequence, x, y, width, height, step, 0].forEach((value, i) => buffer.writeInt32LE(value | 0, i * 4));
  return buffer;
}

test('frames are cut out of the reader output wherever the chunks split', () => {
  const frames = [], parse = frameParser(f => frames.push(f));
  const stream = Buffer.concat([frame(1, 10, 20, 6, 4, 1, 7), frame(2, 0, 0, 9, 5, 2, 9)]);
  for (let i = 0; i < stream.length; i += 13) parse(stream.subarray(i, i + 13));
  assert.equal(frames.length, 2);
  assert.deepEqual([frames[0].sequence, frames[0].x, frames[0].y, frames[0].columns, frames[0].rows, frames[0].pixels.length, frames[0].pixels[0]], [1, 10, 20, 6, 4, 96, 7]);
  // A halved region: 9 × 5 pixels become 4 × 2 texels.
  assert.deepEqual([frames[1].step, frames[1].columns, frames[1].rows, frames[1].pixels.length, frames[1].pixels[5]], [2, 4, 2, 32, 9]);
});

test('a stream out of step or a frame too large stops the reader', () => {
  assert.throws(() => frameParser(() => {})(Buffer.alloc(40)), /out of step/);
  assert.throws(() => frameParser(() => {}, { maxBytes: 1000 })(frame(1, 0, 0, 100, 100, 1, 0).subarray(0, 32)), /too large/);
  const bad = frame(1, 0, 0, 4, 4, 3, 0);
  assert.throws(() => frameParser(() => {})(bad), /header invalid/);
});
