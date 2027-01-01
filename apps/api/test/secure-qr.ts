/**
 * TEST ONLY: DUMMY Aadhaar-style Secure QRs, signed with a key made fresh for each run, so no test
 * needs a real Aadhaar and no private key is ever committed. The layout mirrors src/…/aadhaar-qr.ts.
 */
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync, gzipSync } from 'node:zlib';
import sharp from 'sharp';

export function dummySigner(): { publicPem: string; privatePem: string } {
  const k = generateKeyPairSync('rsa', { modulusLength: 2048, publicKeyEncoding: { type: 'spki', format: 'pem' }, privateKeyEncoding: { type: 'pkcs8', format: 'pem' } });
  return { publicPem: k.publicKey, privatePem: k.privateKey };
}

export const DUMMY_PERSON = {
  referenceId: '432120240615103000123',
  name: 'DUMMY Meena Kumari',
  dob: '15-06-1989',
  gender: 'F',
  careOf: 'W/O: DUMMY Selvam',
  district: 'Coimbatore',
  landmark: 'Near DUMMY Temple',
  house: '12/4 A',
  location: 'Ram Nagar',
  pincode: '641009',
  postOffice: 'Ram Nagar',
  state: 'Tamil Nadu',
  street: 'Gandhi Street',
  subDistrict: 'Coimbatore North',
  vtc: 'Coimbatore',
};

export async function secureQrText(privatePem: string, opts: { fields?: Partial<typeof DUMMY_PERSON>; photo?: boolean; tamper?: boolean; mobile?: string } = {}): Promise<string> {
  const f = { ...DUMMY_PERSON, ...opts.fields };
  // With a mobile, its code follows the photo, repeated as often as the last digit of the number says.
  const times = Math.max(1, Number(f.referenceId[3]));
  let code = opts.mobile ? createHash('sha256').update(opts.mobile).digest() : null;
  for (let i = 1; code && i < times; i++) code = createHash('sha256').update(code.toString('hex')).digest();
  const text = ['V2', code ? '2' : '0', f.referenceId, f.name, f.dob, f.gender, f.careOf, f.district, f.landmark, f.house, f.location, f.pincode, f.postOffice, f.state, f.street, f.subDistrict, f.vtc, '3210'];
  const signed = Buffer.concat([...text.flatMap((t) => [Buffer.from(t, 'latin1'), Buffer.from([0xff])]), ...(opts.photo === false ? [] : [Buffer.from(await syntheticJp2())]), ...(code ? [code] : [])]);
  const signature = sign('sha256', signed, privatePem);
  // One letter of the name changed after signing, as a forger would.
  if (opts.tamper) signed[signed.indexOf('DUMMY') + 1] = 'A'.charCodeAt(0);
  return BigInt(`0x${gzipSync(Buffer.concat([signed, signature])).toString('hex')}`).toString(10);
}

/** The old (before 2018) unsigned QR. The uid is UIDAI's published test number. */
export const OLD_XML_QR = '<?xml version="1.0" encoding="UTF-8"?><PrintLetterBarcodeData uid="999999990019" name="DUMMY Meena Kumari" gender="F" yob="1989"/>';

let writer: Promise<typeof import('zxing-wasm/writer')> | null = null;
export async function qrPng(text: string, scale = 4): Promise<Buffer> {
  writer ??= (async () => {
    const w = await import('zxing-wasm/writer');
    const wasm = readFileSync(join(require.resolve('zxing-wasm/writer'), '..', '..', '..', 'writer', 'zxing_writer.wasm'));
    w.prepareZXingModule({ overrides: { wasmBinary: wasm.buffer.slice(wasm.byteOffset, wasm.byteOffset + wasm.byteLength) as ArrayBuffer } });
    return w;
  })();
  const out = await (await writer).writeBarcode(text, { format: 'QRCode', scale });
  return Buffer.from(await out.image!.arrayBuffer());
}

/** A DUMMY card back with the QR and a printed number, like a phone photo of a card. */
export async function cardBack(qr: string, number = '2345 6789 4321', scale = 4): Promise<Buffer> {
  const img = await qrPng(qr, scale);
  const side = (await sharp(img).metadata()).width!;
  const [w, h] = [side + 900, side + 300];
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" fill="#fafaf5"/><text x="40" y="80" font-family="DejaVu Sans" font-size="36">DUMMY TEST CARD BACK</text><text x="40" y="${h - 60}" font-family="DejaVu Sans" font-weight="bold" font-size="48">${number}</text></svg>`;
  return sharp(Buffer.from(svg)).composite([{ input: img, left: 850, top: 100 }]).png().toBuffer();
}

type Lib = { J2KEncoder: new () => J2KEncoder };
interface J2KEncoder {
  getDecodedBuffer(info: { width: number; height: number; bitsPerSample: number; componentCount: number; isSigned: boolean; isUsingColorSpace: boolean }): Uint8Array;
  setQuality(lossless: boolean, quality: number): void;
  encode(): void;
  getEncodedBuffer(): Uint8Array;
}
let encoderLib: Promise<Lib> | null = null;

/**
 * A small synthetic JPEG 2000 codestream (a colour gradient), like the photo inside a Secure QR.
 */
export async function syntheticJp2(opts: { width?: number; height?: number } = {}): Promise<Uint8Array> {
  const width = opts.width ?? 48;
  const height = opts.height ?? 60;
  encoderLib ??= (require('@cornerstonejs/codec-openjpeg') as (m: object) => Promise<Lib>)({ print() {}, printErr() {} });
  const lib = await encoderLib;
  const enc = new lib.J2KEncoder();
  const raw = enc.getDecodedBuffer({ width, height, bitsPerSample: 8, componentCount: 3, isSigned: false, isUsingColorSpace: false });
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3;
      raw[i] = (x * 5) & 0xff;
      raw[i + 1] = (y * 4) & 0xff;
      raw[i + 2] = 128;
    }
  }
  enc.setQuality(false, 0);
  enc.encode();
  return new Uint8Array(enc.getEncodedBuffer());
}

/** A DUMMY A4 e-Aadhaar page: the same QR twice, at about its real printed size (28 mm), as a PDF. */
export async function eAadhaarPdf(qr: string): Promise<Buffer> {
  const [w, h] = [4960, 7016]; // A4 at 600 dpi
  const img = await sharp(await qrPng(qr, 2)).resize(670, 670, { kernel: 'nearest' }).png().toBuffer();
  const page = await sharp({ create: { width: w, height: h, channels: 3, background: '#ffffff' } })
    .composite([{ input: img, left: 1630, top: 2920 }, { input: img, left: 3840, top: 4540 }])
    .greyscale()
    .raw()
    .toBuffer();
  const data = deflateSync(page);
  const content = Buffer.from('q 595 0 0 842 0 0 cm /I Do Q');
  const objects: Buffer[] = [
    Buffer.from('<</Type/Catalog/Pages 2 0 R>>'),
    Buffer.from('<</Type/Pages/Kids[3 0 R]/Count 1>>'),
    Buffer.from('<</Type/Page/Parent 2 0 R/MediaBox[0 0 595 842]/Contents 4 0 R/Resources<</XObject<</I 5 0 R>>>>>>'),
    Buffer.concat([Buffer.from(`<</Length ${content.length}>>stream\n`), content, Buffer.from('\nendstream')]),
    Buffer.concat([Buffer.from(`<</Type/XObject/Subtype/Image/Width ${w}/Height ${h}/ColorSpace/DeviceGray/BitsPerComponent 8/Filter/FlateDecode/Length ${data.length}>>stream\n`), data, Buffer.from('\nendstream')]),
  ];
  let out = Buffer.from('%PDF-1.4\n');
  const at: number[] = [];
  objects.forEach((o, i) => {
    at.push(out.length);
    out = Buffer.concat([out, Buffer.from(`${i + 1} 0 obj\n`), o, Buffer.from('\nendobj\n')]);
  });
  const xref = out.length;
  return Buffer.concat([out, Buffer.from(`xref\n0 6\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('')}trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`)]);
}
