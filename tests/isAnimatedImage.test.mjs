import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { crc32, deflateSync } from 'node:zlib';

import sharp from 'sharp';

import { isAnimatedImage } from '../src/lib/isAnimatedImage.ts';

const APOLLO =
  '../public/static/images/ui-flickering-with-apollo-client-previous-data-to-the-rescue';
const read = (path) => readFileSync(new URL(path, import.meta.url));

const uint32 = (...values) => {
  const bytes = Buffer.alloc(values.length * 4);
  values.forEach((value, i) => bytes.writeUInt32BE(value, i * 4));
  return bytes;
};
const chunk = (type, ...data) => {
  const body = Buffer.concat([Buffer.from(type), ...data]);
  return Buffer.concat([uint32(body.length - 4), body, uint32(crc32(body))]);
};

/** An 8x8 gray PNG with one frame per shade, and maybe a comment. */
function png(shades, comment) {
  const frames = shades.flatMap((shade, i) => {
    // Each row starts with its filter type, 0.
    const row = Buffer.from([0, ...Array(8).fill(shade)]);
    const pixels = deflateSync(Buffer.concat(Array(8).fill(row)));
    if (shades.length === 1) return [chunk('IDAT', pixels)];
    const order = i === 0 ? 0 : i * 2 - 1;
    return [
      // Order, size, offset, then a delay of 1/10 s.
      chunk(
        'fcTL',
        uint32(order, 8, 8, 0, 0),
        Buffer.from([0, 1, 0, 10, 0, 0]),
      ),
      i === 0
        ? chunk('IDAT', pixels)
        : chunk('fdAT', uint32(order + 1), pixels),
    ];
  });
  return Buffer.concat([
    Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'),
    chunk('IHDR', uint32(8, 8), Buffer.from([8, 0, 0, 0, 0])),
    ...(comment ? [chunk('tEXt', Buffer.from(`Comment\0${comment}`))] : []),
    ...(shades.length > 1 ? [chunk('acTL', uint32(shades.length, 0))] : []),
    ...frames,
    chunk('IEND'),
  ]);
}

test('animated WebP and GIF files are animated', async () => {
  assert.equal(await isAnimatedImage(read(`${APOLLO}/before.webp`)), true);
  assert.equal(await isAnimatedImage(read(`${APOLLO}/banner.gif`)), true);
});

test('PNG files are animated when they have several frames', async () => {
  assert.equal(await isAnimatedImage(png([0, 255])), true);
  assert.equal(await isAnimatedImage(png([0])), false);
});

test('a comment in a PNG does not decide whether it is animated', async () => {
  assert.equal(await isAnimatedImage(png([0, 255], 'IDAT')), true);
  assert.equal(await isAnimatedImage(png([0], 'acTL')), false);
});

test('files with one frame are not animated', async () => {
  for (const format of ['png', 'jpeg', 'webp', 'gif']) {
    const file = await sharp(png([0]))
      .toFormat(format)
      .toBuffer();
    assert.equal(await isAnimatedImage(file), false, format);
  }
  // Resizing without `animated: true` is what turned recordings into stills.
  const resized = await sharp(read(`${APOLLO}/before.webp`))
    .resize({ width: 384 })
    .webp()
    .toBuffer();
  assert.equal(await isAnimatedImage(resized), false);
});
