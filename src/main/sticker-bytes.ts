import { createHash } from 'node:crypto';
import { MAX_STICKER_BYTES } from '../shared/sticker-limits';

// Validation failures are permanent for this observation; filesystem failures
// remain ordinary errors and can be retried by intake.
export class InvalidStickerError extends Error {}

// WhatsApp puts the audio digest in a JSON tail of the first WebP EXIF chunk.
// An invalid link must not turn a sound sticker into an ordinary silent one.
function soundLink(exif: Buffer): string | null | undefined {
  const end = exif.lastIndexOf(0x7d);
  try {
    const metadata = JSON.parse(exif.toString('utf8', exif.lastIndexOf(0, end) + 1, end + 1));
    const hash = metadata?.['sound-sha256'];
    if (hash == null || hash === '') return undefined;
    if (typeof hash !== 'string' || hash.length !== 44) return null;
    const digest = Buffer.from(hash, 'base64');
    return digest.length === 32 && digest.toString('base64') === hash ? hash : null;
  } catch { return exif.includes('"sound-sha256"') ? null : undefined; }
}

// Walk RIFF chunks, including odd-length padding. Searching arbitrary bytes for
// ANIM would mistake compressed static image data for animation metadata.
export function storedSticker(image: string, id: string) {
  if (!/^data:image\/webp;base64,[A-Za-z0-9+/]+=*$/.test(image)) throw new InvalidStickerError('Invalid stored sticker.');
  const bytes = Buffer.from(image.slice(image.indexOf(',') + 1), 'base64');
  return { ...verifyStickerBytes(bytes, id), image };
}

export function verifyStickerBytes(bytes: Buffer, id: string) {
  if (bytes.length < 12 || bytes.length > MAX_STICKER_BYTES || bytes.toString('ascii', 0, 4) !== 'RIFF' || bytes.toString('ascii', 8, 12) !== 'WEBP' || bytes.readUInt32LE(4) + 8 !== bytes.length || createHash('sha256').update(bytes).digest('hex') !== id) throw new InvalidStickerError('Stored sticker bytes do not match their hash.');
  let animated = false;
  let exif: Buffer | undefined;
  for (let offset = 12; offset < bytes.length;) {
    if (offset + 8 > bytes.length) throw new InvalidStickerError('Invalid WebP chunk.');
    const length = bytes.readUInt32LE(offset + 4), end = offset + 8 + length + (length & 1);
    if (end > bytes.length) throw new InvalidStickerError('Invalid WebP chunk.');
    const tag = bytes.toString('latin1', offset, offset + 4);
    animated ||= tag === 'ANIM';
    if (tag === 'EXIF') exif ??= bytes.subarray(offset + 8, offset + 8 + length);
    offset = end;
  }
  return { animated, bytes, soundHash: exif && soundLink(exif) };
}
