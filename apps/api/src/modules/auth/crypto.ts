import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

/** SHA-256 hex of a high-entropy token. Only this hash is stored (§4.4 Sessions, §24.3 auth_tokens). */
export const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');

export const randomToken = (bytes = 32): string => randomBytes(bytes).toString('base64url');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function hmacBase64Url(key: Buffer, value: string): string {
  return createHmac('sha256', key).update(value).digest('base64url');
}

/**
 * AES-256-GCM field encryption (§29.2 "Encryption at rest"). Layout:
 * [1 byte key_version][12 byte IV][16 byte tag][ciphertext]. The key version lets keys rotate.
 */
export class FieldCipher {
  static readonly KEY_VERSION = 1;

  constructor(private readonly key: Buffer) {
    if (key.length !== 32) throw new Error('field key must be exactly 32 bytes');
  }

  encrypt(plain: string | Buffer, aad: string): Buffer {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    cipher.setAAD(Buffer.from(aad));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return Buffer.concat([Buffer.from([FieldCipher.KEY_VERSION]), iv, cipher.getAuthTag(), body]);
  }

  decrypt(blob: Buffer, aad: string): Buffer {
    if (blob[0] !== FieldCipher.KEY_VERSION) throw new Error(`unknown field key version ${blob[0]}`);
    const decipher = createDecipheriv('aes-256-gcm', this.key, blob.subarray(1, 13));
    decipher.setAAD(Buffer.from(aad));
    decipher.setAuthTag(blob.subarray(13, 29));
    return Buffer.concat([decipher.update(blob.subarray(29)), decipher.final()]);
  }
}
