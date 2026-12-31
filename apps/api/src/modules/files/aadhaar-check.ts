import { Inject, Injectable } from '@nestjs/common';
import { execFile } from 'node:child_process';
import { CONFIG, type AppConfig } from '../../config/config';
import { AppError } from '../../common/errors';
import { log } from '../../common/logger';
import { looksLikeAadhaar } from '../customers/identifiers';

const OTHER_CARD = /driving licen[cs]e|ration|family card|smart card|civil supplies|election commission|elector|income tax|permanent account|passport|republic of india/i;

/**
 * Finds an Aadhaar-like number in OCR text: a run of 12 digits, or two 4-digit groups next to each
 * other (the printed "1234 5678 9012" layout, where OCR may drop or misread one group). A masked
 * card ("XXXX XXXX 9012", or black boxes) shows at most one 4-digit group, so it passes. A year
 * at the end of a printed date is not counted as a group.
 * Returns how many matches were found, never the digits themselves (CLAUDE.md rule 5).
 */
export function countAadhaarLike(text: string): number {
  // Another card (C-05) may carry a long number of its own: there, only a number that fits Aadhaar's
  // check digit counts. The words must name the card, and none may name the Aadhaar.
  if (OTHER_CARD.test(text) && !/aadha+r|unique identification|uidai|enrol/i.test(text)) {
    return (text.match(/(?<!\d)\d{4}[ \t.\-–]*\d{4}[ \t.\-–]*\d{4}(?!\d)/g) ?? []).filter((n) => looksLikeAadhaar(n.replace(/\D/g, ''))).length;
  }
  const runs = text.match(/\d{12}/g)?.length ?? 0;
  // A group that ends a date ("01/01/1990 0124") is not the start of a number.
  const groups = text.match(/(?<![\d/.\-])\d{4}[ \t.\-–]+\d{4}(?!\d)/g)?.length ?? 0;
  return runs + groups;
}

/**
 * The server-side masking check (§8.3, §27.11 "Aadhaar images must pass the masking check").
 * Runs Tesseract inside the API container on the re-encoded image. If OCR cannot run, the upload
 * is refused with masking_check_failed: an image is never accepted unchecked (rule 8).
 */
@Injectable()
export class AadhaarMaskCheck {
  constructor(@Inject(CONFIG) private readonly config: AppConfig) {}

  async assertMasked(image: Buffer, requestId: string): Promise<void> {
    let text: string;
    try {
      text = await this.ocr(image);
    } catch (err) {
      log.error('aadhaar masking check could not run', { request_id: requestId, error: (err as Error).message });
      throw new AppError(422, 'masking_check_failed');
    }
    const hits = countAadhaarLike(text);
    if (hits > 0) {
      log.warn('upload refused: unmasked Aadhaar-like number in image', { request_id: requestId, matches: hits });
      throw new AppError(422, 'unmasked_aadhaar');
    }
  }

  private ocr(image: Buffer): Promise<string> {
    return new Promise((resolve, reject) => {
      // psm 11: sparse text, which finds the number on a card photo without layout analysis.
      const child = execFile(
        this.config.ocr.command,
        ['stdin', 'stdout', '--psm', '11', '-l', 'eng'],
        { timeout: this.config.ocr.timeoutMs, maxBuffer: 4 * 1024 * 1024, encoding: 'utf8' },
        (err, stdout) => (err ? reject(err) : resolve(stdout)),
      );
      child.stdin?.on('error', reject);
      child.stdin?.end(image);
    });
  }
}
