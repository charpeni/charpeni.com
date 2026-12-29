import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { crc32 } from 'node:zlib';

import sharp from 'sharp';

import { isAnimatedImage } from '../src/lib/isAnimatedImage.ts';

const APOLLO =
  '../public/static/images/ui-flickering-with-apollo-client-previous-data-to-the-rescue';
const read = (path) => readFileSync(new URL(path, import.meta.url));
const still = sharp({
  create: { width: 8, height: 8, channels: 3, background: 'red' },
});

test('animated WebP and GIF files are animated', async () => {
  assert.equal(await isAnimatedImage(read(`${APOLLO}/before.webp`)), true);
  assert.equal(await isAnimatedImage(read(`${APOLLO}/banner.gif`)), true);
});

test('an animated PNG is animated, although sharp sees one frame', async () => {
  const png = await still.clone().png().toBuffer();
  // Two frames, endless loop, right after the signature and the IHDR chunk.
  const body = Buffer.from('acTL\0\0\0\x02\0\0\0\0', 'latin1');
  const chunk = Buffer.alloc(body.length + 8);
  chunk.writeUInt32BE(body.length - 4, 0);
  body.copy(chunk, 4);
  chunk.writeUInt32BE(crc32(body), body.length + 4);
  const animated = Buffer.concat([
    png.subarray(0, 33),
    chunk,
    png.subarray(33),
  ]);
  assert.equal(await isAnimatedImage(animated), true);
});

test('files with one frame are not animated', async () => {
  for (const format of ['png', 'jpeg', 'webp', 'gif']) {
    const file = await still.clone().toFormat(format).toBuffer();
    assert.equal(await isAnimatedImage(file), false, format);
  }
  // Resizing without `animated: true` is what turned recordings into stills.
  const resized = await sharp(read(`${APOLLO}/before.webp`))
    .resize({ width: 384 })
    .webp()
    .toBuffer();
  assert.equal(await isAnimatedImage(resized), false);
});
