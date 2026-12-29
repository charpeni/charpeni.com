import sharp from 'sharp';

/**
 * sharp reads an animated PNG as a still one. What makes it animated is an
 * `acTL` chunk with the number of frames, which comes before the pixels. Goes
 * from chunk to chunk (length, type, data, checksum), because a comment in the
 * file can contain the same letters.
 */
function isAnimatedPng(file: Buffer): boolean {
  let start = 8;
  while (start + 12 <= file.length) {
    const type = file.toString('latin1', start + 4, start + 8);
    if (type === 'acTL') return file.readUInt32BE(start + 8) > 1;
    if (type === 'IDAT') return false;
    start += 12 + file.readUInt32BE(start);
  }
  return false;
}

/** Whether an image file has more than one frame, whatever its extension. */
export async function isAnimatedImage(file: Buffer): Promise<boolean> {
  const { format, pages = 1 } = await sharp(file).metadata();
  return format === 'png' ? isAnimatedPng(file) : pages > 1;
}
