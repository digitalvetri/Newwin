import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { auditAction, auditRecord, knownAction } from '../../web/src/audit-words';

const files = (dir: string): string[] => readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts')).map((f) => join(dir, f));

describe('the Audit log', () => {
  it('has plain words for every action the server writes', () => {
    const codes = new Set<string>();
    for (const f of [...files('src'), ...files('../worker/src')])
      for (const m of readFileSync(f, 'utf8').matchAll(/\baction: ([^\n]*?)(?:, entity|,$|$)/gm))
        for (const c of m[1]!.matchAll(/'([a-z_]+\.[a-z_.]+)'/g)) codes.add(c[1]!);
    expect(codes.size).toBeGreaterThan(100);
    expect([...codes].filter((c) => !knownAction(c))).toEqual([]);
  });
  it('shows an unknown one readable too', () => {
    expect([auditAction('loan.some_step'), auditRecord('loan'), auditRecord('user_session')]).toEqual(['Loan some step', 'Loan', 'Device']);
  });
});
