import { Inject, Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import sharp from 'sharp';
import { CONFIG, type AppConfig } from '../../config/config';
import { AppError } from '../../common/errors';
import { log } from '../../common/logger';
import { AadhaarMaskCheck } from '../files/aadhaar-check';
import { aadhaarPhotoToJpeg } from './aadhaar-photo';
import { loadUidaiCertificates, readAadhaarQr, type AadhaarQrData } from './aadhaar-qr';

/**
 * Turns an uploaded Aadhaar (photo or e-Aadhaar PDF) into a masked image that is safe to store
 * (CLAUDE.md rule 5, decision 0011). Everything happens in memory: the original upload and the PDF
 * are never written to disk.
 *
 * 1. A PDF is rendered to an image with poppler's pdftoppm, reading stdin and writing stdout.
 * 2. QR codes are found with zxing and blacked out, because an Aadhaar QR can hold the number.
 * 3. Tesseract finds the printed number; every 4-digit group of it except the last is blacked out.
 * 4. The result goes through the existing masking check. If any Aadhaar-like number can still be
 *    read, the upload is refused and nothing is stored.
 */

export type ProcessedImage = {
  /** JPEG with the QR and the first eight digits blacked out. */
  masked: Buffer;
  /** A QR code was found on this image (before it was blacked out). */
  qrFound: boolean;
  /** Last four digits of the number, when the full 4-4-4 layout was read. */
  last4: string | null;
};

type Box = { left: number; top: number; width: number; height: number };
type Word = Box & { text: string; line: string };

/** A QR's corners as shares of the upright image, so they fit a copy of any size. */
type Share = { left: number; top: number; width: number; height: number };

/**
 * What the Secure QR said (decision 0022). `data` and `photo` exist only for a genuine QR and stay in
 * memory: the caller stores the last four digits, the outcome and the photo, never the QR's text.
 */
export type QrMeaning =
  | { status: 'genuine'; isTest: boolean; data: AadhaarQrData; photo: Buffer | null; mobileHash: string | null }
  | { status: 'not_genuine' | 'old_format' | 'unreadable' | 'not_aadhaar' | 'none' };
export type QrReading = { boxes: Share[] } & QrMeaning;

const MAX_SIDE_PX = 2400;
const PDF_DPI = 200;
/** A Secure QR on an e-Aadhaar is about 3 cm wide with over 100 squares a side: 200 dpi is too coarse. */
const PDF_QR_DPI = 450;
const MAX_PIXELS = 60_000_000;

/** pdftoppm writes its errors to stderr; a wrong or missing password says so there. */
export function isPasswordError(stderr: string): boolean {
  return /password/i.test(stderr);
}

/**
 * Picks the boxes to black out from OCR words: on one line, a run of two or more 4-digit groups is
 * an Aadhaar number (or a 16-digit VID). All groups except the last are masked; with only two
 * groups read, both are masked because the missing one may be the last. A 12-digit or 16-digit
 * word is masked except its last quarter. Returns the last four digits only for a 4-4-4 run.
 */
export function planMask(words: Word[]): { boxes: Box[]; last4: string | null } {
  const boxes: Box[] = [];
  let last4: string | null = null;
  const byLine = new Map<string, Word[]>();
  for (const w of words) {
    const list = byLine.get(w.line) ?? [];
    list.push(w);
    byLine.set(w.line, list);
  }
  for (const line of byLine.values()) {
    line.sort((a, b) => a.left - b.left);
    let run: Word[] = [];
    const flush = () => {
      if (run.length >= 3) {
        boxes.push(...run.slice(0, -1));
        if (run.length === 3) last4 = run[2]!.text;
      } else if (run.length === 2) {
        boxes.push(...run);
      }
      run = [];
    };
    for (const w of line) {
      if (/^\d{4}$/.test(w.text)) {
        run.push(w);
        continue;
      }
      flush();
      if (/^\d{12}$|^\d{16}$/.test(w.text)) {
        const keep = Math.round(w.width / 4);
        boxes.push({ left: w.left, top: w.top, width: w.width - keep, height: w.height });
        if (w.text.length === 12) last4 = w.text.slice(-4);
      }
    }
    flush();
  }
  return { boxes, last4 };
}

/** Parses `tesseract ... tsv` output into words with their line key. */
export function parseTsv(tsv: string): Word[] {
  const words: Word[] = [];
  for (const row of tsv.split('\n').slice(1)) {
    const c = row.split('\t');
    if (c.length < 12 || c[0] !== '5') continue;
    const text = (c[11] ?? '').trim();
    if (!text) continue;
    words.push({
      line: `${c[1]}-${c[2]}-${c[3]}-${c[4]}`,
      left: Number(c[6]),
      top: Number(c[7]),
      width: Number(c[8]),
      height: Number(c[9]),
      text,
    });
  }
  return words;
}

type Corner = { x: number; y: number };
function boxOf(p: { topLeft: Corner; topRight: Corner; bottomLeft: Corner; bottomRight: Corner }): Box {
  const xs = [p.topLeft.x, p.topRight.x, p.bottomLeft.x, p.bottomRight.x];
  const ys = [p.topLeft.y, p.topRight.y, p.bottomLeft.y, p.bottomRight.y];
  const left = Math.min(...xs);
  const top = Math.min(...ys);
  return { left, top, width: Math.max(...xs) - left, height: Math.max(...ys) - top };
}

type ZxingReader = typeof import('zxing-wasm/reader');
let zxing: Promise<ZxingReader> | null = null;

/** Loads the zxing reader with its wasm read from disk: no network fetch, ever. */
function reader(): Promise<ZxingReader> {
  zxing ??= (async () => {
    const mod = (await import('zxing-wasm/reader')) as ZxingReader;
    const wasmPath = join(dirname(require.resolve('zxing-wasm/reader')), '..', '..', 'reader', 'zxing_reader.wasm');
    const bin = readFileSync(wasmPath);
    mod.prepareZXingModule({ overrides: { wasmBinary: bin.buffer.slice(bin.byteOffset, bin.byteOffset + bin.byteLength) as ArrayBuffer } });
    return mod;
  })();
  return zxing;
}

const isSecure = (t: string) => /^\d{100,}$/.test(t.trim());
const isOldXml = (t: string) => t.includes('PrintLetterBarcodeData');

@Injectable()
export class AadhaarImageProcessor {
  /** Read once at start-up: a missing certificate stops the API instead of failing genuine cards later. */
  private readonly uidai = loadUidaiCertificates();

  constructor(
    @Inject(CONFIG) private readonly config: AppConfig,
    private readonly maskCheck: AadhaarMaskCheck,
  ) {}

  /**
   * Finds the Aadhaar QR in the original upload and checks UIDAI's signature. The stored image is
   * shrunk and its QR blacked out, so this is the only moment it can be read.
   */
  async readQr(file: Buffer, part: 'front' | 'back' | 'pdf', password: string | undefined, requestId: string): Promise<QrReading> {
    const image = part === 'pdf' ? await this.renderPdf(file, password, requestId, PDF_QR_DPI) : file;
    const { text, boxes } = await this.scanQr(image, requestId);
    return { ...(await this.readQrText(text, requestId)), boxes };
  }

  /** The text of a QR, from a picture or straight from the camera (C-04). It is never stored or logged. */
  async readQrText(text: string | null, requestId: string): Promise<QrMeaning> {
    if (text === null) return { status: 'none' };
    if (!isSecure(text) && !isOldXml(text)) return { status: 'not_aadhaar' };
    const r = readAadhaarQr(text, this.uidai);
    if (!r.ok) {
      // `step` names a place in the layout, never what the QR holds.
      log.warn('aadhaar QR not usable', { request_id: requestId, reason: r.reason, step: r.step });
      return { status: r.reason === 'OLD_XML_QR' ? 'old_format' : r.reason === 'NOT_SECURE_QR' ? 'not_aadhaar' : 'unreadable' };
    }
    let isTest = false;
    if (r.signature !== 'VALID') {
      const pem = this.config.env === 'production' ? null : this.config.aadhaarQr.testSignerPem;
      const test = pem ? readAadhaarQr(text, [pem]) : null;
      if (!test?.ok || test.signature !== 'VALID') return { status: 'not_genuine' };
      isTest = true;
    }
    let photo: Buffer | null = null;
    if (r.decoded.photoJp2) {
      try {
        photo = await aadhaarPhotoToJpeg(r.decoded.photoJp2);
      } catch (err) {
        // The details still count; without a photo to compare, an admin checks the card.
        log.warn('aadhaar QR photo could not be opened', { request_id: requestId, error: (err as Error).message });
      }
    }
    return { status: 'genuine', isTest, data: r.decoded.data, photo, mobileHash: r.decoded.mobileHashHex };
  }

  /** Tries the image at several sizes until an Aadhaar QR is read. Returns every QR position seen. */
  private async scanQr(image: Buffer, requestId: string): Promise<{ text: string | null; boxes: Share[] }> {
    const boxes: Share[] = [];
    let other: string | null = null;
    try {
      const open = () => sharp(image, { failOn: 'error', limitInputPixels: MAX_PIXELS }).rotate().flatten({ background: '#ffffff' });
      const meta = await sharp(image, { limitInputPixels: MAX_PIXELS }).metadata();
      const side = Math.max(meta.width ?? 0, meta.height ?? 0);
      const fit = (s: number) => open().resize(s, s, { fit: 'inside', withoutEnlargement: true });
      const passes = [
        () => fit(MAX_SIDE_PX),
        () => fit(MAX_SIDE_PX).greyscale().normalise(),
        ...(side > MAX_SIDE_PX ? [() => fit(6000).greyscale()] : []),
        ...(side > 1400 ? [() => fit(1200).greyscale().normalise()] : []),
      ];
      const z = await reader();
      for (const pass of passes) {
        const { data, info } = await pass().toColourspace('srgb').ensureAlpha().raw().toBuffer({ resolveWithObject: true });
        const found = await z.readBarcodes({ data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height, colorSpace: 'srgb' } as unknown as ImageData, {
          formats: ['QRCode'],
          tryHarder: true,
          tryRotate: true,
          tryDownscale: true,
          maxNumberOfSymbols: 4,
        });
        for (const r of found) {
          const b = boxOf(r.position);
          boxes.push({ left: b.left / info.width, top: b.top / info.height, width: b.width / info.width, height: b.height / info.height });
        }
        const texts = found.filter((r) => r.isValid && r.text).map((r) => r.text);
        const text = texts.find(isSecure) ?? texts.find(isOldXml);
        if (text) return { text, boxes };
        other ??= texts[0] ?? null;
      }
      return { text: other, boxes };
    } catch (err) {
      log.warn('aadhaar image cannot be searched for a QR', { request_id: requestId, error: (err as Error).message });
      throw new AppError(422, 'file_unusable', { detail: 'The image cannot be read. Take the photo again' });
    }
  }

  /** Renders page 1 of an e-Aadhaar PDF (front and back are on one page). */
  async renderPdf(pdf: Buffer, password: string | undefined, requestId: string, dpi: number = PDF_DPI): Promise<Buffer> {
    const args = ['-png', '-r', String(dpi), '-f', '1', '-l', '1', '-singlefile'];
    // The password is an argument of a child process inside the API container. It is never
    // logged and never stored.
    if (password) args.push('-upw', password);
    args.push('-');
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.config.pdfRender.command,
        args,
        { timeout: this.config.pdfRender.timeoutMs, maxBuffer: 64 * 1024 * 1024, encoding: 'buffer' },
        (err, stdout, stderr) => {
          if (!err && stdout.length > 0) return resolve(stdout);
          const msg = stderr.toString('utf8');
          if (isPasswordError(msg)) return reject(new AppError(422, 'wrong_pdf_password'));
          log.warn('e-Aadhaar PDF could not be rendered', { request_id: requestId, error: err?.message ?? 'empty output' });
          reject(new AppError(422, 'file_unusable', { detail: 'The PDF cannot be read. Download the e-Aadhaar again' }));
        },
      );
      child.stdin?.on('error', (e) => log.warn('pdf render stdin closed early', { request_id: requestId, error: e.message }));
      child.stdin?.end(pdf);
    });
  }

  /** `seen`: QR positions found in the original upload; they are blacked out too. */
  async process(image: Buffer, requestId: string, seen: Share[] = []): Promise<ProcessedImage> {
    let base: Buffer;
    try {
      base = await sharp(image, { failOn: 'error', limitInputPixels: 50_000_000 })
        .rotate()
        .resize(MAX_SIDE_PX, MAX_SIDE_PX, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 90 })
        .toBuffer();
    } catch (err) {
      log.warn('aadhaar image cannot be decoded', { request_id: requestId, error: (err as Error).message });
      throw new AppError(422, 'file_unusable', { detail: 'The image cannot be read. Take the photo again' });
    }
    const meta = await sharp(base).metadata();
    const W = meta.width!;
    const H = meta.height!;

    const qrBoxes = [...(await this.findQr(base, requestId)), ...seen.map((b) => ({ left: b.left * W, top: b.top * H, width: b.width * W, height: b.height * H }))];
    let words: Word[];
    try {
      words = parseTsv(await this.ocrTsv(base));
    } catch (err) {
      log.error('aadhaar OCR could not run', { request_id: requestId, error: (err as Error).message });
      throw new AppError(422, 'masking_check_failed');
    }
    const plan = planMask(words);

    const pad = (b: Box, p: number): Box => {
      const left = Math.max(0, Math.floor(b.left - p));
      const top = Math.max(0, Math.floor(b.top - p));
      return { left, top, width: Math.min(W - left, Math.ceil(b.width + 2 * p)), height: Math.min(H - top, Math.ceil(b.height + 2 * p)) };
    };
    const blacks = [
      ...qrBoxes.map((b) => pad(b, Math.max(b.width, b.height) * 0.08)),
      ...plan.boxes.map((b) => pad(b, Math.max(2, b.height * 0.15))),
    ].filter((b) => b.width > 0 && b.height > 0);

    const masked = blacks.length
      ? await sharp(base)
          .composite(blacks.map((b) => ({ input: { create: { width: b.width, height: b.height, channels: 3 as const, background: '#000000' } }, left: b.left, top: b.top })))
          .jpeg({ quality: 85, mozjpeg: true })
          .toBuffer()
      : base;

    // Safety net: the stored image must not show a readable number (refuses with 422 otherwise).
    await this.maskCheck.assertMasked(masked, requestId);
    return { masked, qrFound: qrBoxes.length > 0, last4: plan.last4 };
  }

  /**
   * OCR text of one Aadhaar side, for reading the printed details (decision 0012). The text holds
   * the full number: the caller parses it in memory and never stores or logs it.
   */
  async readText(image: Buffer, requestId: string): Promise<string> {
    let base: Buffer;
    try {
      base = await sharp(image, { failOn: 'error', limitInputPixels: 50_000_000 })
        .rotate()
        .resize(MAX_SIDE_PX, MAX_SIDE_PX, { fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .grayscale()
        .png()
        .toBuffer();
    } catch (err) {
      log.warn('aadhaar image cannot be decoded', { request_id: requestId, error: (err as Error).message });
      throw new AppError(422, 'file_unusable', { detail: 'The image cannot be read. Take the photo again' });
    }
    try {
      return await this.ocrPlain(base);
    } catch (err) {
      log.error('aadhaar OCR could not run', { request_id: requestId, error: (err as Error).message });
      throw new AppError(503, 'ocr_unavailable');
    }
  }

  private ocrPlain(image: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      // psm 4: one column of text of varying sizes, which keeps each printed line together.
      const child = execFile(this.config.ocr.command, ['stdin', 'stdout', '--psm', '4', '-l', 'eng'], { timeout: this.config.ocr.timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
      child.stdin?.on('error', reject);
      child.stdin?.end(image);
    });
  }

  /** Positions of QR codes only. The QR content is not kept: it can hold the full number. */
  private async findQr(jpeg: Buffer, requestId: string): Promise<Box[]> {
    try {
      const { data, info } = await sharp(jpeg).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
      const z = await reader();
      const found = await z.readBarcodes({ data: new Uint8ClampedArray(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height, colorSpace: 'srgb' } as unknown as ImageData, {
        formats: ['QRCode'],
        tryHarder: true,
        maxNumberOfSymbols: 4,
      });
      return found.map((r) => boxOf(r.position));
    } catch (err) {
      // A QR that cannot be searched for could stay visible: refuse rather than store (rule 8).
      log.error('QR search could not run', { request_id: requestId, error: (err as Error).message });
      throw new AppError(422, 'masking_check_failed');
    }
  }

  private ocrTsv(image: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      const child = execFile(
        this.config.ocr.command,
        ['stdin', 'stdout', '--psm', '11', '-l', 'eng', 'tsv'],
        { timeout: this.config.ocr.timeoutMs, maxBuffer: 8 * 1024 * 1024, encoding: 'utf8' },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      );
      child.stdin?.on('error', reject);
      child.stdin?.end(image);
    });
  }
}
