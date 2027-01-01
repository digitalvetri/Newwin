import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * The Secure QR holds the registered mobile only as a SHA-256 code, repeated as often as the last
 * digit of the Aadhaar number says (0 and 1: once). UIDAI's paper does not say whether the repeats
 * run over the letters or the bytes of the code, so either counts: a wrong "does not match" would
 * accuse an honest person.
 */
export function mobileMatches(mobile: string, hashHex: string, aadhaarLast4: string): boolean {
  const times = Math.max(1, Number(aadhaarLast4.at(-1)));
  const want = Buffer.from(hashHex, 'hex');
  const sha = (v: string | Buffer) => createHash('sha256').update(v).digest();
  let bytes = sha(mobile);
  let text = bytes.toString('hex');
  for (let i = 1; i < times; i++) {
    bytes = sha(bytes);
    text = sha(text).toString('hex');
  }
  return [bytes, Buffer.from(text, 'hex')].some((b) => b.length === want.length && timingSafeEqual(b, want));
}
