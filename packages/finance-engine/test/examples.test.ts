import { describe, expect, it } from 'vitest';
import { buildSchedule } from '../src/index.js';
import { dummyTerms, NO_HOLIDAYS } from './fixtures.js';

// The two 10-week tables of §18.4, copied from the spec: principal, interest, instalment, principal left.
const EXAMPLE_1 = `
999.92 23.08 1023.00 9000.08
999.92 23.08 1023.00 8000.16
999.92 23.08 1023.00 7000.24
999.92 23.08 1023.00 6000.32
999.92 23.08 1023.00 5000.40
999.92 23.08 1023.00 4000.48
999.92 23.08 1023.00 3000.56
999.92 23.08 1023.00 2000.64
999.92 23.08 1023.00 1000.72
1000.72 23.05 1023.77 0.00`;
const EXAMPLE_2 = `
989.92 23.08 1013.00 9010.08
992.21 20.79 1013.00 8017.87
994.50 18.50 1013.00 7023.37
996.79 16.21 1013.00 6026.58
999.09 13.91 1013.00 5027.49
1001.40 11.60 1013.00 4026.09
1003.71 9.29 1013.00 3022.38
1006.03 6.97 1013.00 2016.35
1008.35 4.65 1013.00 1008.00
1008.00 2.33 1010.33 0.00`;
const DATES = ['2027-01-11', '2027-01-18', '2027-01-25', '2027-02-01', '2027-02-08', '2027-02-15', '2027-02-22', '2027-03-01', '2027-03-08', '2027-03-15'];

describe('§18.4 worked examples, line by line', () => {
  it.each([
    ['Example 1: flat', 'flat', EXAMPLE_1, ['10000.00', '230.77', '10230.77']],
    ['Example 2: reducing', 'reducing', EXAMPLE_2, ['10000.00', '127.33', '10127.33']],
  ] as const)('%s', (_, method, table, totals) => {
    const s = buildSchedule(dummyTerms({ method }), NO_HOLIDAYS);
    const lines = s.instalments.map((i) => [i.principal, i.interest, i.total, i.principalLeft].join(' '));
    expect(lines).toEqual(table.trim().split('\n'));
    expect(s.instalments.map((i) => i.dueDate)).toEqual(DATES);
    expect([s.principal, s.totalInterest, s.totalPayable]).toEqual(totals);
  });
});
