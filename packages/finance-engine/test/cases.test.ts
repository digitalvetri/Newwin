import { describe, expect, it } from 'vitest';
import { CASES } from './cases.js';

describe('§33.2 financial test cases', () => {
  it('covers T-01 to T-12 and T-16 to T-18', () => {
    expect(CASES.map((c) => c.id)).toEqual(['T-01', 'T-02', 'T-03', 'T-04', 'T-05', 'T-06', 'T-07', 'T-08', 'T-09', 'T-10', 'T-11', 'T-12', 'T-16', 'T-17', 'T-18']);
  });

  for (const c of CASES) {
    it(`${c.id} ${c.title}`, () => {
      for (const row of c.run()) expect(row.actual, `${c.id}: ${row.check}`).toBe(row.expected);
    });
  }
});
