/**
 * A DUMMY bank statement of six months, 1 June to 30 November 2026, and its hand sheet.
 *
 * Hand sheet (each month: wage in 16,000; UPI from a customer in 2,000; EMI out 2,000; shop out 14,000):
 *   income            6 × 18,000 = 1,08,000
 *   not income        July: 25,000 loan money in; August: 3,000 from the person's own account;
 *                     September: 500 refund
 *   large cash        October: 60,000 cash in (counts as income: 1,68,000 / 6 = 28,000.00)
 *   other loans       6 × 2,000 but October's came back   -> 5 × 2,000 / 6 = 1,666.67
 *   bounced           October: 2,000 out, 2,000 in again, fee 590 -> 1
 *   lowest balance    20 June: 1,000 + 16,000 − 2,000 + 2,000 − 14,000 = 3,000
 */
interface Row { d: string; words: string; out?: number; in?: number }

const rows: Row[] = [];
for (const [i, m] of ['06', '07', '08', '09', '10', '11'].entries()) {
  rows.push({ d: `02/${m}/2026`, words: 'BY SALARY DUMMY TEXTILES', in: 16000 });
  rows.push({ d: `05/${m}/2026`, words: 'NACH DR DUMMY FINANCE EMI', out: 2000 });
  if (m === '10') {
    rows.push({ d: '05/10/2026', words: 'NACH RETURN DUMMY FINANCE', in: 2000 });
    rows.push({ d: '06/10/2026', words: 'ACH RETURN CHARGES GST', out: 590 });
    rows.push({ d: '12/10/2026', words: 'CASH DEPOSIT CDM', in: 60000 });
  }
  if (m === '07') rows.push({ d: '10/07/2026', words: 'NEFT DUMMY MICROFIN LOAN DISBURSEMENT', in: 25000 });
  if (m === '08') rows.push({ d: '10/08/2026', words: 'IMPS DUMMY MEENA RAVI', in: 3000 });
  if (m === '09') rows.push({ d: '10/09/2026', words: 'UPI REFUND DUMMY STORE', in: 500 });
  rows.push({ d: `15/${m}/2026`, words: 'UPI FROM DUMMY CUSTOMER', in: 2000 });
  rows.push({ d: `20/${m}/2026`, words: 'UPI TO DUMMY SHOP', out: 14000 + i });
}

const money = (n: number) => n.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const OPENING = 1000;

export function statementPages(o: { change?: (t: string) => string; newestFirst?: boolean; name?: string; from?: number } = {}): string[] {
  const used = rows.filter((r) => Number(r.d.slice(3, 5)) >= (o.from ?? 6));
  let bal = OPENING;
  const lines = used.map((r) => {
    bal += (r.in ?? 0) - (r.out ?? 0);
    return { text: `${r.d}  ${r.words.padEnd(40)}${(r.out ? money(r.out) : '').padStart(14)}${(r.in ? money(r.in) : '').padStart(14)}${money(bal).padStart(16)}`, after: bal };
  });
  const head = ['DUMMY BANK, NOT A REAL STATEMENT', `Account Holder Name : ${o.name ?? 'DUMMY MEENA RAVI'}`, 'Account No : XXXXXX0001', `Statement period : 01/${String(o.from ?? 6).padStart(2, '0')}/2026 to 30/11/2026`, 'Date        Particulars                                     Withdrawal       Deposit         Balance'];
  if (o.newestFirst) {
    const all = [...lines].reverse();
    const text = [[...head, ...all.slice(0, 15).map((l) => l.text)], [...all.slice(15).map((l) => l.text), `Opening Balance ${money(OPENING)}`]];
    return text.map((p) => p.join('\n'));
  }
  const PER = 13;
  const pages: string[] = [];
  let start = OPENING;
  for (let i = 0; i < lines.length; i += PER) {
    const part = lines.slice(i, i + PER);
    const end = part.at(-1)!.after;
    pages.push([...(i === 0 ? head : head.slice(4)), `            Opening Balance ${money(start).padStart(50)}`, ...part.map((l) => l.text), `            Closing Balance ${money(end).padStart(50)}`, `Page ${pages.length + 1}`].join('\n'));
    start = end;
  }
  return o.change ? o.change(pages.join('\f')).split('\f') : pages;
}

export const SAMPLE = {
  entries: rows.length,
  figures: {
    months_covered: 6,
    average_money_in: '28000.00', // (6 × 18,000 + 60,000) / 6
    lowest_balance: '3000.00', // 1,000 + 16,000 − 2,000 + 2,000 − 14,000 on 20 June
    bounced: 1,
    bounced_recent: 1,
    loan_payments_monthly: '1666.67', // 5 × 2,000 / 6
    large_cash_deposits: [{ date: '2026-10-12', amount: '60000.00' }],
  },
} as const;
