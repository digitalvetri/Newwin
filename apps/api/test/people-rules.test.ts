import { describe, expect, it } from 'vitest';
import { aadhaarAt } from '../src/common/zod.pipe';
import { looksLikeAadhaar, normalizeIdentifier } from '../src/modules/customers/identifiers';
import { parseIdCard, readDate } from '../src/modules/people/id-card-text';
import { repayment, type RepaymentFacts, type RepaymentRules } from '../src/modules/people/repayment';
import { figuresOf, readStatement } from '../src/modules/people/statement-text';
import { SAMPLE, statementPages } from './dummy-statement';

const RULES: RepaymentRules = { high_ratio_pct: 50, check_ratio_pct: 40, high_bounces: 3, bounce_months: 3, large_cash_deposit: '50000.00', household_yearly_warning: '300000.00' };
const FINE: RepaymentFacts = {
  statement: { average_money_in: '20000.00', loan_payments_monthly: '2000.00', bounced: 0, bounced_recent: 0, name_match: true, may_be_changed: false },
  household_monthly_income: '18000.00', typed_loan_payments: '0.00', bureau_loan_payments: null, crm_loan_payments: '0.00', late_loans: [], bureau_late_loans: null, id_differs: false, this_loan: '4430.00',
};
const st = (o: Partial<NonNullable<RepaymentFacts['statement']>>) => ({ ...FINE.statement!, ...o });

describe('C-05: can this person repay? Every row of the result table', () => {
  const run = (o: Partial<RepaymentFacts>) => repayment({ ...FINE, ...o }, RULES);
  it('looks fine when nothing speaks against it', () => {
    // (2,000 + 4,430) / 20,000 = 32.15%, rounded half up
    expect(run({})).toMatchObject({ result: 'fine', reasons: [], ratio_pct: '32.2', income_from: 'statement', other_loans: '2000.00' });
  });
  it('high risk: more than 50% of the income', () => {
    expect(run({ this_loan: '8000.01' })).toMatchObject({ result: 'high' });
    expect(run({ this_loan: '8000.01' }).reasons[0]).toMatch(/50\.0%|more than 50%/);
    expect(run({ this_loan: '8000.00' }).result).toBe('check');
  });
  it('check carefully: 40% to 50%', () => {
    expect(run({ this_loan: '6000.00' })).toMatchObject({ result: 'check', ratio_pct: '40.0' });
    expect(run({ this_loan: '5999.00' }).result).toBe('fine');
  });
  it('high risk: a loan is late now, here or elsewhere', () => {
    expect(run({ late_loans: [{ loan_no: 'NWL-1', days: 3 }] })).toMatchObject({ result: 'high', reasons: ['Loan NWL-1 is 3 days late now'] });
    expect(run({ bureau_late_loans: 1 })).toMatchObject({ result: 'high', reasons: ['1 loan with other companies is late'] });
    expect(run({ bureau_late_loans: 0 }).result).toBe('fine');
  });
  it('bounced payments: 3 in the last 3 months is high, 1 or 2 is check', () => {
    expect(run({ statement: st({ bounced: 3, bounced_recent: 3 }) }).result).toBe('high');
    expect(run({ statement: st({ bounced: 1, bounced_recent: 1 }) })).toMatchObject({ result: 'check', reasons: ['1 bounced payment'] });
    expect(run({ statement: st({ bounced: 2, bounced_recent: 2 }) }).result).toBe('check');
    // Three in half a year but only two lately.
    expect(run({ statement: st({ bounced: 3, bounced_recent: 2 }) }).result).toBe('check');
  });
  it('check carefully: income not proved, a name that does not match, a statement that may be changed', () => {
    expect(run({ statement: null })).toMatchObject({ result: 'check', income: '18000.00', income_from: 'profile', reasons: ['Income not proved: no bank statement was read'] });
    expect(run({ statement: st({ name_match: false }) }).result).toBe('check');
    expect(run({ statement: st({ may_be_changed: true }) })).toMatchObject({ result: 'check', income_from: 'profile' });
    expect(run({ id_differs: true })).toMatchObject({ result: 'check', reasons: ['The second ID does not match the Aadhaar'] });
  });
  it('counts one loan once: the highest of typed, statement and bureau, never less than typed plus loans here', () => {
    expect(run({ typed_loan_payments: '2500.00', bureau_loan_payments: '1800.00' }).other_loans).toBe('2500.00');
    expect(run({ typed_loan_payments: '1500.00', crm_loan_payments: '1200.00' }).other_loans).toBe('2700.00');
  });
  it('says nothing before any income is known, and never calls a missing score risky', () => {
    expect(run({ statement: null, household_monthly_income: null }).result).toBeNull();
    expect(JSON.stringify(run({ bureau_late_loans: null, bureau_loan_payments: null }))).not.toMatch(/score|history/i);
  });
});

describe('C-05: the bank statement (DUMMY, totals worked out by hand)', () => {
  const read = (o = {}) => readStatement(statementPages(o).join('\f'));
  it('reads six months and gives the figures of the hand sheet', () => {
    const r = read();
    expect(r).toMatchObject({ readable: true, problems: [], holder_name: 'DUMMY MEENA RAVI', period_from: '2026-06-01', period_to: '2026-11-30' });
    expect(r.entries).toHaveLength(SAMPLE.entries);
    expect(figuresOf(r, { largeCash: '50000.00', bounceMonths: 3 })).toMatchObject(SAMPLE.figures);
  });
  it('catches a changed amount, a changed balance and a page that does not follow', () => {
    expect(read({ change: (t: string) => t.replace('16,000.00', '26,000.00') }).problems).toContain('entries_do_not_add_up');
    expect(read({ change: (t: string) => t.replace(/Closing Balance\s+[\d,.]+/, 'Closing Balance   99,999.00') }).problems.length).toBeGreaterThan(0);
    const pages = statementPages();
    expect(readStatement([pages[0], pages[2]].join('\f')).problems).toContain('pages_do_not_follow');
  });
  it('reads a statement printed newest first', () => {
    const r = read({ newestFirst: true });
    expect(r.problems).toEqual([]);
    expect(figuresOf(r, { largeCash: '50000.00', bounceMonths: 3 }).average_money_in).toBe(SAMPLE.figures.average_money_in);
  });
  it('says so when there is no text to read', () => {
    expect(readStatement('\f\f')).toMatchObject({ readable: false });
  });
});

describe('C-05: words on ID cards (DUMMY)', () => {
  it('PAN, with and without labels, and with O read for 0', () => {
    expect(parseIdCard('pan', "INCOME TAX DEPARTMENT\nPermanent Account Number\nDUMPA1234F\nName\nDUMMY MEENA RAVI\nFather's Name\nDUMMY MURUGAN\nDate of Birth\n05/08/1990")).toEqual({ number: 'DUMPA1234F', name_on_card: 'DUMMY MEENA RAVI', relative_name: 'DUMMY MURUGAN', date_of_birth: '1990-08-05' });
    expect(parseIdCard('pan', 'INCOME TAX DEPARTMENT\nDUMMY MEENA RAVI\nDUMMY MURUGAN\n05/08/1990\nPermanent Account Number\nDUMPA12O4F')).toMatchObject({ number: 'DUMPA1204F', name_on_card: 'DUMMY MEENA RAVI', relative_name: 'DUMMY MURUGAN' });
  });
  it('Voter ID with an age and an address', () => {
    expect(parseIdCard('voter_id', "ELECTION COMMISSION OF INDIA\nDUM1234567\nElector's Name : DUMMY MEENA RAVI\nHusband's Name : DUMMY RAVI\nAge as on 1.1.2026 : 35\nAddress : 12, DUMMY STREET, SARAVANAMPATTI, COIMBATORE\n641035")).toEqual({ number: 'DUM1234567', name_on_card: 'DUMMY MEENA RAVI', relative_name: 'DUMMY RAVI', age_on_card: 35, address: '12, DUMMY STREET, SARAVANAMPATTI, COIMBATORE, 641035' });
  });
  it('driving licence with the date it is valid until', () => {
    expect(parseIdCard('driving_licence', 'INDIAN UNION DRIVING LICENCE\nTN37 20110001234\nName : DUMMY MEENA RAVI\nDate of Birth : 05-08-1990\nValid Till : 04-08-2035\nAddress : 12 DUMMY STREET\nCOIMBATORE 641035')).toEqual({ number: 'TN3720110001234', name_on_card: 'DUMMY MEENA RAVI', date_of_birth: '1990-08-05', valid_until: '2035-08-04', address: '12 DUMMY STREET, COIMBATORE 641035' });
  });
  it('ration card with the family', () => {
    const r = parseIdCard('ration_card', 'FAMILY CARD\nCard No : 333/W/0001234\nHead of Family : DUMMY RAVI\nAddress : 12 DUMMY STREET, COIMBATORE 641035\nMembers\n1 DUMMY RAVI Head 42\n2 DUMMY MEENA RAVI Wife 36\n3 DUMMY ARUN Son 12');
    expect(r).toMatchObject({ number: '333/W/0001234', name_on_card: 'DUMMY RAVI' });
    expect(r.family).toEqual([{ full_name: 'DUMMY RAVI', relationship: 'Head', age: 42 }, { full_name: 'DUMMY MEENA RAVI', relationship: 'Wife', age: 36 }, { full_name: 'DUMMY ARUN', relationship: 'Son', age: 12 }]);
  });
  it('passport from its two bottom lines, only when their check digits are right', () => {
    const mrz = 'P<INDRAVI<<DUMMY<MEENA<<<<<<<<<<<<<<<<<<<<<<\nZ1234567<1IND9008054F3508046<<<<<<<<<<<<<<<0';
    const r = parseIdCard('passport', mrz);
    expect(r).toMatchObject({ name_on_card: 'DUMMY MEENA RAVI', number: 'Z1234567', date_of_birth: '1990-08-05', valid_until: '2035-08-04' });
    expect(parseIdCard('passport', mrz.replace('9008054', '9108054')).date_of_birth).toBeUndefined();
  });
  it('dates that do not exist are left out', () => {
    expect(readDate('31/02/2020')).toBeNull();
    expect(readDate('05-AUG-1990')).toBe('1990-08-05');
  });
  it('an Aadhaar number typed into another box is refused', () => {
    // 2222 2222 2222 fails the check digit; the last digit that passes makes a made-up number.
    const made = [...'0123456789'].map((d) => `22222222222${d}`).find(looksLikeAadhaar)!;
    expect(() => normalizeIdentifier('ration_card', made)).toThrow(/Aadhaar/i);
  });
});

it('finds a full Aadhaar number however it is typed, and lets other numbers pass', () => {
  // DUMMY: made to fit the check digit, nobody's number.
  for (const v of ['2341 2341 2346', '234123412346', 'AADHAAR234123412346', 'UID-234123412346', '2341  2341  2346', '2341.2341.2346', '2341–2341–2346', '234123412346-copy', 'in 2024 2341 2341 2346']) {
    expect(aadhaarAt({ note: v }), v).toBe('note');
    expect(aadhaarAt({ address: { door_number: v } }), v).toBe('address.door_number');
  }
  const mobile = [...'0123456789'].map((d) => `91987654321${d}`).find(looksLikeAadhaar)!;
  for (const v of [`+${mobile}`, '234123412346.50', '1234567890123456', 'e7b0f3a2-1111-4222-8333-234123412346', '12/4 New Street']) expect(aadhaarAt({ note: v }), v).toBeNull();
  // Boxes that hold another long number have checks of their own.
  expect(aadhaarAt({ account_number: '234123412346', transaction_reference: '234123412346' })).toBeNull();
});
