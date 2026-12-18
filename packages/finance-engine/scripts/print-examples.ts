/** Prints the §18.4 worked examples as the engine calculates them. DUMMY ASSUMPTIONS, not company policy. */
import { buildSchedule, effectiveAnnualRate, type Schedule } from '../src/index.js';
import { dummyTerms, NO_HOLIDAYS } from '../test/fixtures.js';
import { ddmmyyyy, inr, table } from './format.js';

const out = (text: string) => process.stdout.write(`${text}\n`);

function print(title: string, s: Schedule) {
  out(`\n${title}`);
  out(`Total interest ${inr(s.totalInterest)}. Regular instalment ${inr(s.regularInstalment)}.\n`);
  const rows = s.instalments.map((i) => [String(i.number), ddmmyyyy(i.dueDate), inr(i.principal), inr(i.interest), inr(i.total), inr(i.principalLeft)]);
  rows.push(['Total', '', inr(s.principal), inr(s.totalInterest), inr(s.totalPayable), '']);
  out(table(['Week', 'Due date', 'Principal', 'Interest', 'Instalment', 'Principal left'], rows, [2, 3, 4, 5]));
}

out('DUMMY ASSUMPTIONS, not company policy: ₹10,000 principal, 12% a year, 52 periods a year, instalments to the');
out('nearest ₹1, interest to the nearest paisa, no fees, first due 11-01-2027 (§18.4).');
print('Example 1: Flat, 10 weeks', buildSchedule(dummyTerms({ method: 'flat' }), NO_HOLIDAYS));
print('Example 2: Reducing balance, 10 weeks', buildSchedule(dummyTerms({ method: 'reducing' }), NO_HOLIDAYS));

out('\nExample 3: Why the method matters (effective annual rate; legal method still to be confirmed)\n');
const ex3 = [
  ['Flat, 10 weeks', 'flat', 10, { type: 'none' }],
  ['Reducing, 10 weeks', 'reducing', 10, { type: 'none' }],
  ['Flat, 50 weeks', 'flat', 50, { type: 'none' }],
  ['Reducing, 50 weeks', 'reducing', 50, { type: 'none' }],
  ['Flat, 10 weeks, ₹100 fee deducted', 'flat', 10, { type: 'fixed', amount: '100.00', collection: 'deducted' }],
] as const;
out(
  table(
    ['Dummy loan of ₹10,000 at "12%"', 'Regular instalment', 'Total interest', 'Effective annual rate'],
    ex3.map(([label, method, weeks, fee]) => {
      const s = buildSchedule(dummyTerms({ method, weeks }), NO_HOLIDAYS);
      return [label, inr(s.regularInstalment), inr(s.totalInterest), `${effectiveAnnualRate(s, fee, 52).annualPercent}%`];
    }),
    [1, 2, 3],
  ),
);
