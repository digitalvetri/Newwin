/**
 * The person's photo from an Aadhaar Secure QR: JPEG 2000 to JPEG (decision 0022, ported from the
 * owner's MMGC-app KYC module). Called only after UIDAI's signature on the QR is valid, so the bytes
 * come from UIDAI and not from whoever uploaded the file. Size, box structure and dimensions are
 * still checked before decoding.
 */
import sharp from 'sharp';

/** The photo inside a QR is 1 to 2 KB; anything this large did not come from a QR. */
export const AADHAAR_PHOTO_MAX_BYTES = 64 * 1024;
const MAX_SIDE = 2_000;

interface J2KDecoder {
  getEncodedBuffer(length: number): Uint8Array;
  decode(): void;
  getFrameInfo(): { width: number; height: number; bitsPerSample: number; componentCount: number };
  getDecodedBuffer(): Uint8Array;
  delete(): void;
}
type OpenJpeg = { J2KDecoder: new () => J2KDecoder };
let openjpeg: Promise<OpenJpeg> | null = null;
function library(): Promise<OpenJpeg> {
  // The library has no types. It logs header details to stdout unless print is replaced.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  openjpeg ??= (require('@cornerstonejs/codec-openjpeg') as (o: object) => Promise<OpenJpeg>)({ print() {}, printErr() {} });
  return openjpeg;
}

const bad = (why: string) => new Error(`Aadhaar QR photo cannot be used: ${why}`);

/** A raw J2K codestream (FF 4F) or a JP2 file (codestream in the jp2c box, colour in jp2h/colr). */
function unwrap(bytes: Uint8Array): { codestream: Uint8Array; sycc: boolean } {
  if (bytes[0] === 0xff && bytes[1] === 0x4f) return { codestream: bytes, sycc: false };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const type = (at: number) => String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);
  if (bytes.length < 12 || type(4) !== 'jP  ') throw bad('not JPEG 2000');
  let sycc = false;
  const walk = (start: number, end: number): Uint8Array | null => {
    let at = start;
    while (at + 8 <= end) {
      let len = view.getUint32(at);
      const t = type(at + 4);
      let head = 8;
      if (len === 1) {
        if (at + 16 > end) break;
        len = Number(view.getBigUint64(at + 8));
        head = 16;
      } else if (len === 0) len = end - at;
      if (len < head || at + len > end) throw bad('broken box');
      if (t === 'jp2c') return bytes.subarray(at + head, at + len);
      if (t === 'jp2h') walk(at + head, at + len);
      if (t === 'colr' && bytes[at + head] === 1 && len - head >= 7) sycc = view.getUint32(at + head + 3) === 18;
      at += len;
    }
    return null;
  };
  const codestream = walk(0, bytes.length);
  if (!codestream || codestream[0] !== 0xff || codestream[1] !== 0x4f) throw bad('no codestream');
  return { codestream, sycc };
}

/** Image size from the SIZ marker, which must directly follow SOC. Null when malformed. */
function readSize(c: Uint8Array): { width: number; height: number } | null {
  if (c.length < 42 || c[2] !== 0xff || c[3] !== 0x51) return null;
  const v = new DataView(c.buffer, c.byteOffset, c.byteLength);
  const width = v.getUint32(8) - v.getUint32(16);
  const height = v.getUint32(12) - v.getUint32(20);
  return width > 0 && height > 0 ? { width, height } : null;
}

const clamp = (n: number) => (n < 0 ? 0 : n > 255 ? 255 : Math.round(n));

export async function aadhaarPhotoToJpeg(jp2: Uint8Array): Promise<Buffer> {
  if (jp2.length < 12 || jp2.length > AADHAAR_PHOTO_MAX_BYTES) throw bad('size');
  const { codestream, sycc } = unwrap(jp2);
  const size = readSize(codestream);
  if (!size || size.width > MAX_SIDE || size.height > MAX_SIDE) throw bad('dimensions');
  const decoder = new (await library()).J2KDecoder();
  try {
    decoder.getEncodedBuffer(codestream.length).set(codestream);
    decoder.decode();
    const { width, height, bitsPerSample, componentCount } = decoder.getFrameInfo();
    if (width !== size.width || height !== size.height || ![1, 3, 4].includes(componentCount) || bitsPerSample > 16) throw bad('unexpected format');
    const decoded = decoder.getDecodedBuffer();
    const count = width * height * componentCount;
    const samples = new Uint8Array(count);
    if (bitsPerSample <= 8) samples.set(decoded.subarray(0, count));
    else {
      const wide = new DataView(decoded.buffer, decoded.byteOffset, count * 2);
      for (let i = 0; i < count; i++) samples[i] = wide.getUint16(i * 2, true) >> (bitsPerSample - 8);
    }
    const channels = componentCount === 1 ? 1 : 3;
    const pixels = Buffer.alloc(width * height * channels);
    if (channels === 1) pixels.set(samples);
    else {
      for (let p = 0, s = 0; p < pixels.length; p += 3, s += componentCount) {
        const [a, b, c] = [samples[s]!, samples[s + 1]!, samples[s + 2]!];
        pixels[p] = sycc ? clamp(a + 1.402 * (c - 128)) : a;
        pixels[p + 1] = sycc ? clamp(a - 0.344136 * (b - 128) - 0.714136 * (c - 128)) : b;
        pixels[p + 2] = sycc ? clamp(a + 1.772 * (b - 128)) : c;
      }
    }
    return await sharp(pixels, { raw: { width, height, channels } }).jpeg({ quality: 88 }).toBuffer();
  } finally {
    decoder.delete();
  }
}
