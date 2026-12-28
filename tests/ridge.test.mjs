import assert from 'node:assert/strict';
import test from 'node:test';

import { paintRidge, RANGE_MONTHS, splitRanges } from '../src/utils/ridge.ts';

const WIDE = 480;
const months = Array.from({ length: 141 }, (_, i) => i + 1);

function paint(cols, rows, data) {
  const px = new Uint32Array(cols * rows);
  paintRidge(px, cols, rows, data);
  return px;
}
/** First painted row of a column, ignoring the sun's own color. */
function crestAt(px, cols, rows, x) {
  const ink =
    px[(rows - 1) * cols + px.slice((rows - 1) * cols).findIndex(Boolean)];
  for (let y = 0; y < rows; y++) if (px[y * cols + x] === ink) return y;
  return rows;
}

test('the latest month always closes the front range', () => {
  for (const length of [141, 144, 145, 200]) {
    const data = Array.from({ length }, (_, i) => i + 1);
    const [, , front] = splitRanges(data, WIDE);
    assert.equal(front.length, RANGE_MONTHS);
    assert.equal(front.at(-1), length, `${length} months`);
  }
});

test('ranges are consecutive, back to front', () => {
  const ranges = splitRanges(months, WIDE);
  assert.deepEqual(
    ranges.map((range) => [range[0], range.at(-1)]),
    [
      [1, 45],
      [46, 93],
      [94, 141],
    ],
  );
});

test('narrow screens keep only the latest months of each range', () => {
  const ranges = splitRanges(months, 130);
  assert.deepEqual(
    ranges.map((range) => [range.length, range.at(-1)]),
    [
      [16, 45],
      [16, 93],
      [16, 141],
    ],
  );
});

test('short histories leave the back ranges empty', () => {
  assert.deepEqual(splitRanges([5, 6], WIDE), [[], [], [5, 6]]);
  assert.deepEqual(splitRanges([], WIDE), [[], [], []]);
});

test('busier months stand taller', () => {
  const rows = 300;
  const rising = paint(
    WIDE,
    rows,
    Array.from({ length: 48 }, (_, i) => i * 10),
  );
  assert.ok(
    crestAt(rising, WIDE, rows, WIDE - 1) < crestAt(rising, WIDE, rows, 5) - 50,
  );
});

test('every range is on screen', () => {
  const rows = 300;
  const before = paint(WIDE, rows, months);
  for (const index of [23, 69, 117]) {
    const after = paint(WIDE, rows, months.with(index, 0));
    const changed = after.filter((color, i) => color !== before[i]).length;
    assert.ok(changed > 50, `month ${index} changed ${changed} cells`);
  }
});

test('paints at any size, even without data', () => {
  for (const [cols, rows] of [
    [1, 1],
    [130, 281],
    [1147, 480],
  ]) {
    assert.ok(paint(cols, rows, months).some(Boolean), `${cols}x${rows}`);
  }
  assert.ok(paint(WIDE, 300, []).some(Boolean), 'no data still has a sun');
});
