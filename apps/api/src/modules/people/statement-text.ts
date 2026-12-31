import Decimal from 'decimal.js';

/**
 * Reads a bank statement's text (C-05) as poppler lays it out, one printed line per line, pages
 * separated by a form feed. Banks print different columns, so nothing here depends on a bank: each
 * entry's amount is the change in the running balance, and must be printed on the same line. When it
 * is not, or a page does not carry on from the one before, the statement may have been changed.
 */
export interface StatementEntry {
  date: string;
  words: string;
  /** Money in is positive, money out is negative. */
  amount: string;
  balance: string;
}
export type StatementProblem = 'entries_do_not_add_up' | 'pages_do_not_follow' | 'totals_do_not_match' | 'too_short';
export interface StatementReading {
  readable: boolean;
  problems: StatementProblem[];
  holder_name: string | null;
  period_from: string | null;
  period_to: string | null;
  entries: StatementEntry[];
}
export interface MonthFigures { month: string; money_in: string; money_out: string }
export interface StatementFigures {
  months_covered: number;
  months: MonthFigures[];
  average_money_in: string;
  average_balance: string;
  lowest_balance: string;
  bounced: number;
  bounced_recent: number;
  loan_payments_monthly: string;
  large_cash_deposits: { date: string; amount: string }[];
}

const MON = 'jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec';
const DATE_AT_START = new RegExp(`^\\s*(?:\\d{1,5}\\s+)?(\\d{1,2})[\\s/.-](\\d{1,2}|(?:${MON})[a-z]*)[\\s/.-](\\d{4}|\\d{2})(?=\\s|$)`, 'i');
const ANY_DATE = new RegExp(`(\\d{1,2})[\\s/.-](\\d{1,2}|(?:${MON})[a-z]*)[\\s/.-](\\d{4}|\\d{2})`, 'gi');
const MONEY = /(-)?(?:₹|Rs\.?|INR)?\s?(\d{1,3}(?:,\d{2,3})+|\d+)\.(\d{2})(?!\d)\s*(\(?(?:cr|dr)\b\.?\)?)?(-)?/gi;

function iso(d: string, m: string, y: string): string | null {
  const month = /^\d/.test(m) ? Number(m) : MON.split('|').indexOf(m.slice(0, 3).toLowerCase()) + 1;
  const v = `${y.length === 2 ? `20${y}` : y}-${String(month).padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== v ? null : v;
}

interface Money { value: Decimal; mark: 'cr' | 'dr' | null }
function moneys(line: string): Money[] {
  return [...line.matchAll(MONEY)].map((m) => {
    const mark = m[4] ? (/dr/i.test(m[4]) ? 'dr' : 'cr') : null;
    const v = new Decimal(`${m[2]!.replace(/,/g, '')}.${m[3]}`);
    return { value: m[1] || m[5] || mark === 'dr' ? v.neg() : v, mark };
  });
}

const OPENING = /opening\s+balance|balance\s+(?:b\/f|brought\s+forward)|brought\s+forward|\bb\/f\b/i;
const CLOSING = /closing\s+balance|balance\s+(?:c\/f|carried\s+forward)|carried\s+forward|\bc\/f\b/i;
const lastMoney = (line: string) => moneys(line).at(-1)?.value ?? null;

export function readStatement(text: string): StatementReading {
  const problems = new Set<StatementProblem>();
  const pages = text.split('\f').filter((p) => p.trim());
  const rows: { page: number; date: string; words: string; monies: Money[] }[] = [];
  const opening: (Decimal | null)[] = [];
  const closing: (Decimal | null)[] = [];
  let holder: string | null = null;
  let from: string | null = null;
  let to: string | null = null;
  let totals: { out: Decimal; in: Decimal } | null = null;

  pages.forEach((page, p) => {
    opening[p] = null;
    closing[p] = null;
    let current: (typeof rows)[number] | null = null;
    for (const line of page.split('\n')) {
      if (!line.trim()) { current = null; continue; }
      if (!holder) {
        const m = /(?:account\s+holder(?:'?s)?(?:\s+name)?|customer\s+name|account\s+name|name\s+of\s+(?:the\s+)?account\s+holder|^\s*name)\s*[:\-]\s*((?:Mr|Mrs|Ms|Smt|Miss|Shri|Sri)?\.?\s*[A-Za-z][A-Za-z .']{2,80}?)(?:\s{2,}|$)/i.exec(line);
        if (m) holder = m[1]!.replace(/^(?:Mr|Mrs|Ms|Smt|Miss|Shri|Sri)\.?\s+/i, '').trim();
      }
      if (!from && /period|from|statement\s+of|between/i.test(line)) {
        const d = [...line.matchAll(ANY_DATE)].map((m) => iso(m[1]!, m[2]!, m[3]!)).filter((x): x is string => x !== null);
        if (d.length >= 2 && d[0]! < d[1]!) [from, to] = [d[0]!, d[1]!];
      }
      if (OPENING.test(line)) { opening[p] ??= lastMoney(line); current = null; continue; }
      if (CLOSING.test(line)) { closing[p] = lastMoney(line) ?? closing[p]!; current = null; continue; }
      const t = /total/i.test(line) ? moneys(line) : [];
      if (t.length >= 2) { totals = { out: t[0]!.value.abs(), in: t[1]!.value.abs() }; current = null; continue; }
      const m = DATE_AT_START.exec(line);
      const date = m ? iso(m[1]!, m[2]!, m[3]!) : null;
      const found = moneys(line);
      if (date && found.length >= 2) {
        const words = line.slice(m![0].length).replace(MONEY, ' ').replace(ANY_DATE, ' ').replace(/\s+/g, ' ').trim();
        current = { page: p, date, words, monies: found };
        rows.push(current);
      } else if (current && !found.length && !/^\s*page\b/i.test(line)) {
        current.words = `${current.words} ${line.trim().replace(/\s+/g, ' ')}`.slice(0, 300);
      }
    }
  });
  const none = { holder_name: holder, period_from: from, period_to: to, entries: [] };
  if (rows.length < 2) return { readable: false, problems: [], ...none };

  // Some banks print the newest first.
  const newestFirst = rows[0]!.date > rows.at(-1)!.date;
  const ordered = newestFirst ? [...rows].reverse() : rows;
  if (ordered.some((r, i) => i > 0 && r.date < ordered[i - 1]!.date)) problems.add('entries_do_not_add_up');

  const firstOpening = newestFirst ? [...opening].reverse().find((o) => o !== null) ?? null : opening.find((o) => o !== null) ?? null;
  const entries: StatementEntry[] = [];
  let balance: Decimal | null = firstOpening;
  let page = ordered[0]!.page;
  for (const r of ordered) {
    const after: Decimal = r.monies.at(-1)!.value;
    const printed = r.monies.slice(0, -1);
    if (r.page !== page) {
      const [before, start] = newestFirst ? [null, null] : [closing[page], opening[r.page]];
      if ((before && balance && !before.eq(balance)) || (start && balance && !start.eq(balance))) problems.add('pages_do_not_follow');
      page = r.page;
    }
    let amount: Decimal;
    if (balance === null) {
      // No opening balance printed: the first entry's own amount, its direction from the mark or the words.
      const a = printed.find((x) => !x.value.isZero());
      const isOut = a?.mark ? a.mark === 'dr' : /\bto\b|withdraw|debit|\bdr\b/i.test(r.words);
      amount = (a?.value.abs() ?? new Decimal(0)).mul(isOut ? -1 : 1);
    } else {
      amount = after.minus(balance);
      if (!printed.some((x) => x.value.abs().eq(amount.abs()))) problems.add('entries_do_not_add_up');
    }
    entries.push({ date: r.date, words: r.words, amount: amount.toFixed(2), balance: after.toFixed(2) });
    balance = after;
  }
  const end = newestFirst ? closing.find((c) => c != null) : [...closing].reverse().find((c) => c != null);
  if (end && balance && !end.eq(balance)) problems.add('entries_do_not_add_up');
  if (totals) {
    const t = totals as { out: Decimal; in: Decimal };
    const sum = (sign: 1 | -1) => entries.reduce((x, e) => (new Decimal(e.amount).mul(sign).gt(0) ? x.plus(new Decimal(e.amount).abs()) : x), new Decimal(0));
    const pair = [sum(-1), sum(1)];
    if (!(pair[0]!.eq(t.out) && pair[1]!.eq(t.in)) && !(pair[1]!.eq(t.out) && pair[0]!.eq(t.in))) problems.add('totals_do_not_match');
  }
  return { readable: true, problems: [...problems], holder_name: holder, period_from: from ?? entries[0]!.date, period_to: to ?? entries.at(-1)!.date, entries };
}

const BOUNCE = /bounce|dishono|unpaid|insufficient|insuff|(?:ach|ecs|nach|chq|cheque|emi|si|mandate)[\s\-/]*(?:d[\s\-/]*)?(?:rtn|return|ret\b|fail)|(?:rtn|return|ret\b)[\s\-/]*(?:chg|charge|chrg|chq|cheque|ach|ecs|nach|emi)/i;
const FEE = /chg|charge|chrg|fee|gst|penal/i;
const LOAN_OUT = /\bemi\b|\bloan\b|\bnach\b|\bach\b|\becs\b|finance|fincorp|finserv|micro\s?fin|\bmfi\b/i;
const NOT_LOAN = /\bsip\b|mutual|insurance|\blic\b|premium/i;
const LOAN_IN = /\bloan\b|disburs|\bdisb\b|fincorp|finserv|micro\s?fin|\bmfi\b/i;
const REFUND = /refund|reversal|\brev\b|\brvsl?\b|cashback|return/i;
const OWN = /\bself\b|own\s*(?:a\/?c|account)|sweep|fd\s+(?:closure|maturity)/i;
const TRANSFER = /upi|imps|neft|rtgs|transfer|\btrf\b|\btfr\b/i;
const CASH = /cash|\bcdm\b|by\s+cash|csh\s?dep/i;

const letters = (s: string) => s.toUpperCase().replace(/[^A-Z ]/g, ' ').split(/\s+/).filter((w) => w.length > 2);
/** A transfer from an account in the same name is the person's own money, not income. */
const sameName = (words: string, holder: string | null) => {
  const h = letters(holder ?? '');
  const w = new Set(letters(words));
  return h.length > 0 && h.every((x) => w.has(x));
};

const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

/** The figures of C-05. Every sum is exact; averages are rounded once, at the end. */
export function figuresOf(r: StatementReading, opts: { largeCash: string; bounceMonths: number }): StatementFigures {
  const from = r.period_from!;
  const to = r.period_to!;
  const days = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
  const monthsCovered = Math.max(1, Math.round(days / 30.4375));
  const months = new Map<string, { in: Decimal; out: Decimal }>();
  for (let m = from.slice(0, 7); m <= to.slice(0, 7); m = addDays(`${m}-28`, 7).slice(0, 7)) months.set(m, { in: new Decimal(0), out: new Decimal(0) });

  // A payment that came back shows as money out, the same money in again, and often a fee: one bounce.
  const bounces = new Set<string>();
  const feeDays = new Set<string>();
  for (const e of r.entries) {
    if (!BOUNCE.test(e.words)) continue;
    if (FEE.test(e.words)) feeDays.add(e.date);
    else bounces.add(`${e.date.slice(0, 7)}|${new Decimal(e.amount).abs().toFixed(2)}`);
  }
  for (const d of feeDays) if (![...bounces].some((b) => b.startsWith(d.slice(0, 7)))) bounces.add(`${d.slice(0, 7)}|fee`);
  const since = addDays(to, -Math.round(opts.bounceMonths * 30.4375));
  const recent = [...bounces].filter((b) => r.entries.some((e) => BOUNCE.test(e.words) && e.date > since && b.startsWith(e.date.slice(0, 7)))).length;
  const cameBack = new Set([...bounces].map((b) => b.split('|')[1]));

  let income = new Decimal(0);
  let loans = new Decimal(0);
  const large: { date: string; amount: string }[] = [];
  let lowest: Decimal | null = null;
  for (const e of r.entries) {
    const a = new Decimal(e.amount);
    const m = months.get(e.date.slice(0, 7));
    const b = new Decimal(e.balance);
    if (lowest === null || b.lt(lowest)) lowest = b;
    if (a.gt(0)) {
      const notIncome = BOUNCE.test(e.words) || REFUND.test(e.words) || LOAN_IN.test(e.words) || OWN.test(e.words) || (TRANSFER.test(e.words) && sameName(e.words, r.holder_name));
      if (!notIncome) {
        income = income.plus(a);
        if (m) m.in = m.in.plus(a);
      }
      if (CASH.test(e.words) && a.gte(opts.largeCash)) large.push({ date: e.date, amount: a.toFixed(2) });
    } else if (a.lt(0)) {
      if (m) m.out = m.out.plus(a.abs());
      const back = cameBack.has(a.abs().toFixed(2)) && [...bounces].some((x) => x === `${e.date.slice(0, 7)}|${a.abs().toFixed(2)}`);
      if (LOAN_OUT.test(e.words) && !NOT_LOAN.test(e.words) && !FEE.test(e.words) && !BOUNCE.test(e.words) && !back) loans = loans.plus(a.abs());
    }
  }

  // The balance at the end of every day of the period.
  let sum = new Decimal(0);
  let i = 0;
  const first = r.entries[0]!;
  let balance = new Decimal(first.balance).minus(first.amount);
  for (let d = 0; d < days; d++) {
    const day = addDays(from, d);
    while (i < r.entries.length && r.entries[i]!.date <= day) balance = new Decimal(r.entries[i++]!.balance);
    sum = sum.plus(balance);
  }
  return {
    months_covered: monthsCovered,
    months: [...months].map(([month, v]) => ({ month, money_in: v.in.toFixed(2), money_out: v.out.toFixed(2) })),
    average_money_in: income.div(monthsCovered).toFixed(2),
    average_balance: sum.div(days).toFixed(2),
    lowest_balance: (lowest ?? new Decimal(0)).toFixed(2),
    bounced: bounces.size,
    bounced_recent: recent,
    loan_payments_monthly: loans.div(monthsCovered).toFixed(2),
    large_cash_deposits: large,
  };
}
