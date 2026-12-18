import { describe, expect, it } from 'vitest';
import { MOCK_SCENARIOS, MockVerificationProvider } from '../src/index.js';

const input = { check: 'credit_bureau' as const, attemptReference: '1234567890abcdef', fullName: 'DUMMY', dateOfBirth: '1990-01-01' };

describe('mock verification provider (§8.7)', () => {
  it('labels every result as a mock and never invents a credit score', async () => {
    for (const s of MOCK_SCENARIOS) {
      const r = await new MockVerificationProvider('mock-bureau', () => s).verify(input);
      expect(r.summary).toMatchObject({ mock: true, scenario: s, label: 'MOCK – NOT A REAL CHECK' });
      if (r.credit) expect(r.credit.score).toBeNull();
      if (r.providerReference) expect(r.providerReference).toMatch(/^MOCK-/);
    }
  });

  it('maps a timeout to timeout, never to verified or no match', async () => {
    const r = await new MockVerificationProvider('mock-pan', () => 'timeout').verify({ ...input, check: 'pan' });
    expect(r.outcome).toBe('timeout');
  });
});
