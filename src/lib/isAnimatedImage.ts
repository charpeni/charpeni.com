import sharp from 'sharp';

/** Whether an image file has more than one frame, whatever its extension. */
export async function isAnimatedImage(file: Buffer): Promise<boolean> {
  const { format, pages = 1 } = await sharp(file).metadata();
  // sharp reads an animated PNG as a still one. What makes it animated is an
  // `acTL` chunk, which has to come before the pixels.
  if (format === 'png') {
    return file.subarray(0, file.indexOf('IDAT')).includes('acTL');
  }
  return pages > 1;
}
