import assert from 'node:assert/strict';
import test from 'node:test';

import { pixelPaths } from '../src/utils/pixelArt.ts';

test('pixelPaths draws one path per color, from horizontal runs', () => {
  assert.deepEqual(
    pixelPaths({ rows: ['aab', '.a.'], colors: { a: 'red', b: 'blue' } }),
    [
      { fill: 'red', d: 'M0 0h2v1h-2zM1 1h1v1h-1z' },
      { fill: 'blue', d: 'M2 0h1v1h-1z' },
    ],
  );
});
