/** Prints §33.2 T-01 to T-12 and T-16 to T-18: actual against expected. Exits 1 on any mismatch. */
import { CASES } from '../test/cases.js';
import { table } from './format.js';

let failed = 0;
const rows: string[][] = [];
for (const c of CASES) {
  for (const row of c.run()) {
    const ok = row.actual === row.expected;
    if (!ok) failed += 1;
    rows.push([c.id, row.check, row.expected, row.actual, ok ? 'PASS' : 'FAIL']);
  }
}
process.stdout.write(`${table(['ID', 'Check', 'Expected', 'Actual', 'Result'], rows)}\n\n`);
process.stdout.write(`${rows.length} checks in ${CASES.length} cases: ${rows.length - failed} passed, ${failed} failed. Inputs are DUMMY (§18.4).\n`);
process.exitCode = failed === 0 ? 0 : 1;
