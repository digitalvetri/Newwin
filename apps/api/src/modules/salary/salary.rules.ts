import type { SalaryLine } from '@newwin/contracts';
import { Decimal } from 'decimal.js';
import { sql } from 'kysely';
import { conflict } from '../../common/errors';
import type { Executor } from '../../db/database';
import type { AttendanceDay } from '../attendance/attendance.service';

/** One writer at a time for everything a salary is worked out from. Held to the end of the transaction. */
export const salaryLock = (trx: Executor) => sql`SELECT pg_advisory_xact_lock(hashtext('newwin salary'))`.execute(trx);

/** The days behind a paid salary stay as they were paid (C-31: "locks the month"). */
export async function refusePaidDay(trx: Executor, userId: string, day: string) {
  await salaryLock(trx);
  const paid = await trx.selectFrom('salary_lines').select('id').where('user_id', '=', userId).where('month', '=', `${day.slice(0, 7)}-01`).executeTakeFirst();
  if (paid) throw conflict('salary_paid');
}

export interface Days { paid: number; leave: number; absent: number; to_check: string[] }

/**
 * Paid days of one person in one month. Weekly offs and holidays are paid; half a day is half paid
 * and half absent. Leave is paid only when the Admin said so for this person. Days before the person
 * joined, or after a person who left was last seen, are neither paid nor absent.
 */
export function countDays(days: readonly AttendanceDay[], o: { joined: string; last: string | null; leavePaid: boolean }): Days {
  const n: Days = { paid: 0, leave: 0, absent: 0, to_check: [] };
  for (const d of days) {
    if (d.date < o.joined && d.status === 'none') continue;
    if (o.last !== null && d.date > o.last) continue;
    if (d.status === 'present' || d.status === 'worked' || d.status === 'weekly_off' || d.status === 'holiday') n.paid += 1;
    else if (d.status === 'half_day') { n.paid += 0.5; n.absent += 0.5; }
    else if (d.status === 'absent') n.absent += 1;
    else if (d.status === 'leave') { n.leave += 1; if (o.leavePaid) n.paid += 1; }
    else n.to_check.push(d.date);
  }
  return n;
}

/** The Admin's own number of paid days (C-31): leave stays as it was, and what is then neither paid nor leave is absent. */
export function withPaidDays(d: Days, set: number, leavePaid: boolean): Days {
  const all = d.paid + d.absent + (leavePaid ? 0 : d.leave) + d.to_check.length;
  const rest = Math.max(0, all - set);
  const leave = leavePaid ? Math.min(d.leave, set) : Math.min(d.leave, rest);
  return { paid: set, leave, absent: leavePaid ? rest : rest - leave, to_check: [] };
}

export interface Rate { monthly_salary: string; allowances: string; deductions: string; pf: string | null; esi: string | null; professional_tax: string | null }
type Money = Pick<SalaryLine, 'monthly_salary' | 'salary' | 'allowances' | 'correction' | 'advance' | 'deductions' | 'pf' | 'esi' | 'professional_tax' | 'net_pay'>;

/**
 * The one place that works out a salary. Salary for paid days = monthly salary x paid days / days in
 * the month, to a whole rupee. Without an amount set by hand, as much of the open advance is taken
 * back as the pay allows. The database checks the same sum again when the month is paid.
 */
export function workOut(rate: Rate, o: { paidDays: number; daysInMonth: number; correction: string; advanceOpen: string; advance: string | null }): Money & { below_zero: boolean } {
  const salary = new Decimal(rate.monthly_salary).times(o.paidDays).div(o.daysInMonth).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const pay = salary.plus(rate.allowances).plus(o.correction).minus(rate.deductions).minus(rate.pf ?? 0).minus(rate.esi ?? 0).minus(rate.professional_tax ?? 0);
  const advance = Decimal.min(o.advance ?? Decimal.max(pay, 0), o.advanceOpen);
  const net = pay.minus(advance);
  const f = (v: Decimal.Value | null) => new Decimal(v ?? 0).toFixed(2);
  return {
    monthly_salary: f(rate.monthly_salary), salary: f(salary), allowances: f(rate.allowances), correction: f(o.correction), advance: f(advance), deductions: f(rate.deductions),
    pf: f(rate.pf), esi: f(rate.esi), professional_tax: f(rate.professional_tax), net_pay: f(net), below_zero: net.isNegative() && !net.isZero(),
  };
}
