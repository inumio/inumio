import sharp from 'sharp';

export interface ForwardableImage {
  bytes: Uint8Array;
  mime: string;
}

/**
 * Make one vision image safe for the engine. The measured Qwen engine reads
 * PNG, JPEG and GIF data URLs but answers HTTP 400 "Failed to load image or audio file"
 * for WebP, which used to poison every later turn in a room because the bad URL stayed
 * in history. Convert WebP here, keeping transparency as PNG when it fits and falling
 * back to JPEG under the same byte cap. Non-WebP images are passed through unchanged;
 * an unreadable WebP is skipped rather than being allowed to fail the whole reply.
 */
export async function forwardableVisionImage(
  bytes: Uint8Array,
  mime: string,
  maxBytes: number,
): Promise<ForwardableImage | undefined> {
  if (mime.toLowerCase() !== 'image/webp') return { bytes, mime };
  try {
    const source = Buffer.from(bytes);
    const metadata = await sharp(source, { animated: false }).metadata();
    if (!metadata.width || !metadata.height) return undefined;

    if (metadata.hasAlpha) {
      const png = await sharp(source, { animated: false }).png().toBuffer();
      if (png.length <= maxBytes) return { bytes: png, mime: 'image/png' };
    }

    for (const quality of [90, 82, 74, 66, 58]) {
      const jpeg = await sharp(source, { animated: false })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality })
        .toBuffer();
      if (jpeg.length <= maxBytes) return { bytes: jpeg, mime: 'image/jpeg' };
    }
    return undefined;
  } catch {
    return undefined;
  }
}
