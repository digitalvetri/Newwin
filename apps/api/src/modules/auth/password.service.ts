import { Inject, Injectable } from '@nestjs/common';
import argon2 from 'argon2';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { CONFIG, type AppConfig } from '../../config/config';
import { AppError } from '../../common/errors';

/** Argon2id hashing and the weak-password rules of §27.4 and §29.2. */
@Injectable()
export class PasswordService {
  private readonly common: ReadonlySet<string>;
  /** A real hash of a random string, verified against when the user does not exist, so timing does not reveal accounts. */
  private dummyHash: Promise<string> | null = null;

  constructor(@Inject(CONFIG) private readonly config: AppConfig) {
    const file = join(__dirname, 'data', 'common-passwords.txt');
    this.common = new Set(readFileSync(file, 'utf8').split('\n').filter(Boolean));
  }

  hash(password: string): Promise<string> {
    return argon2.hash(password, { type: argon2.argon2id, ...this.config.argon2 });
  }

  async verify(hash: string | null, password: string): Promise<boolean> {
    if (!hash || !hash.startsWith('$argon2')) {
      this.dummyHash ??= this.hash(`dummy-${Math.random()}`);
      await argon2.verify(await this.dummyHash, password).catch(() => false);
      return false;
    }
    return argon2.verify(hash, password).catch(() => false);
  }

  /** Throws 422 weak_password with a field message when the password is not acceptable. */
  assertStrong(password: string, context: { phone?: string; email?: string | null; fullName?: string }): void {
    const reasons: string[] = [];
    const lower = password.toLowerCase();
    if (password.length < 12) reasons.push('Use at least 12 characters');
    if (this.common.has(lower)) reasons.push('This password appears in lists of commonly used passwords');
    if (/^(.)\1+$/.test(password)) reasons.push('Do not repeat one character');
    if (context.phone && password.includes(context.phone)) reasons.push('Do not include your phone number');
    if (context.email && lower.includes(context.email.split('@')[0]!.toLowerCase())) reasons.push('Do not include your email name');
    const firstName = context.fullName?.split(/\s+/).find((w) => w.length >= 4);
    if (firstName && lower.includes(firstName.toLowerCase())) reasons.push('Do not include your name');
    if (lower.includes('newwin') || lower.includes('new win')) reasons.push('Do not include the company name');
    if (reasons.length) {
      throw new AppError(422, 'weak_password', { errors: reasons.map((message) => ({ field: 'new_password', message })) });
    }
  }
}
