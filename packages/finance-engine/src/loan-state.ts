import { type Dec, money, sum, ZERO } from './decimal.js';
import { fromDay, type IsoDate, toDay } from './dates.js';
import { FinanceEngineError } from './errors.js';
import type { Schedule } from './schedule.js';
import { oneOf, parseMoney, required } from './validate.js';

export const COMPONENTS = ['penalty', 'fee', 'interest', 'principal'] as const;
export type Component = (typeof COMPONENTS)[number];

export const EXCESS_POLICIES = ['not_set', 'hold_as_advance', 'pay_next_instalments'] as const;
/**
 * Excess payment policy (§18.2, Q-45). `not_set` is the state until the company decides: any
 * amount above what is due to date is refused (§18.6, T-11).
 */
export type ExcessPolicy = (typeof EXCESS_POLICIES)[number];

export const INSTALMENT_STATUSES = ['upcoming', 'due_today', 'partially_paid', 'overdue', 'paid'] as const;
export type InstalmentStatus = (typeof INSTALMENT_STATUSES)[number];

export interface Payment {
  readonly date: IsoDate;
  readonly amount: string;
}

export interface LoanStateInput {
  readonly schedule: Schedule;
  /** Payments in the order they were received; those dated after `asOf` are left out. */
  readonly payments: readonly Payment[];
  readonly asOf: IsoDate;
  /** A full order of penalty, fee, interest and principal (Q-40). */
  readonly allocationOrder: readonly Component[];
  readonly excessPolicy: ExcessPolicy;
}

export interface Allocation {
  readonly date: IsoDate;
  readonly amount: string;
  readonly penalty: string;
  readonly fee: string;
  readonly interest: string;
  readonly principal: string;
  readonly advance: string;
}

export interface InstalmentState {
  readonly number: number;
  readonly dueDate: IsoDate;
  readonly principalDue: string;
  readonly interestDue: string;
  readonly principalPaid: string;
  readonly interestPaid: string;
  readonly outstanding: string;
  readonly status: InstalmentStatus;
}

export interface LoanState {
  readonly asOf: IsoDate;
  readonly instalments: readonly InstalmentState[];
  readonly allocations: readonly Allocation[];
  /** Unpaid amount of instalments whose due date has passed (§18.5). */
  readonly overdueAmount: string;
  /** asOf minus the oldest unpaid due date; the day after the due date is day 1 (§18.5). */
  readonly daysOverdue: number;
  /** Unpaid amount of instalments due on or before asOf. */
  readonly dueToDate: string;
  readonly principalLeft: string;
  /** Interest of instalments due on or before asOf, not yet paid. */
  readonly interestDue: string;
  /** Interest of instalments due after asOf, not yet paid. */
  readonly futureInterest: string;
  /** Money held as advance under `hold_as_advance`. The ledger slice decides when it is applied. */
  readonly advance: string;
}

interface Bucket {
  readonly number: number;
  readonly day: number;
  readonly due: Record<'interest' | 'principal', Dec>;
  readonly paid: Record<'interest' | 'principal', Dec>;
}

/**
 * Applies payments to the schedule and works out each instalment's status, the overdue amount and
 * days overdue as of a date (§18.5, Example 4). Each payment pays the dues to its date oldest
 * instalment first, and within an instalment in the policy's component order (Q-40). Under
 * `pay_next_instalments` the rest pays the following instalments the same way.
 * Penalties and fees per instalment arrive with later slices, so those components hold nothing yet.
 */
export function loanState(input: LoanStateInput): LoanState {
  const { schedule, payments, allocationOrder, excessPolicy } = required(input, 'input');
  required(schedule, 'schedule');
  const asOf = toDay(input.asOf, 'asOf');
  const order = checkOrder(allocationOrder);
  const policy = oneOf(excessPolicy, 'excessPolicy', EXCESS_POLICIES);

  const buckets: Bucket[] = schedule.instalments.map((inst, k) => ({
    number: inst.number,
    day: toDay(inst.dueDate, `schedule.instalments[${k}].dueDate`),
    due: {
      interest: parseMoney(inst.interest, `schedule.instalments[${k}].interest`, true),
      principal: parseMoney(inst.principal, `schedule.instalments[${k}].principal`, true),
    },
    paid: { interest: ZERO, principal: ZERO },
  }));
  const owed = (b: Bucket, c: 'interest' | 'principal') => b.due[c].minus(b.paid[c]);
  const outstanding = (b: Bucket) => owed(b, 'interest').plus(owed(b, 'principal'));

  let advance = ZERO;
  const allocations: Allocation[] = [];
  const received = required(payments, 'payments')
    .map((p, k) => ({ day: toDay(p.date, `payments[${k}].date`), amount: parseMoney(p.amount, `payments[${k}].amount`, false) }))
    .filter((p) => p.day <= asOf)
    .sort((a, b) => a.day - b.day);

  for (const payment of received) {
    const split: Record<Component, Dec> = { penalty: ZERO, fee: ZERO, interest: ZERO, principal: ZERO };
    let left = payment.amount;
    const pay = (targets: Bucket[]) => {
      for (const b of targets) {
        for (const component of order) {
          if (component !== 'interest' && component !== 'principal') continue;
          const take = decMin(left, owed(b, component));
          b.paid[component] = b.paid[component].plus(take);
          split[component] = split[component].plus(take);
          left = left.minus(take);
        }
      }
    };
    pay(buckets.filter((b) => b.day <= payment.day));
    if (left.gt(0)) {
      const when = `payment of ${money(payment.amount)} on ${fromDay(payment.day)} is ${money(left)} above`;
      if (policy === 'not_set') {
        throw new FinanceEngineError('excess_payment_refused', 'payments', `${when} what is due to that date, and no excess-payment policy is set (Q-45)`);
      }
      if (policy === 'pay_next_instalments') pay(buckets.filter((b) => b.day > payment.day));
      if (left.gt(sum(buckets.map(outstanding)).minus(advance))) {
        throw new FinanceEngineError('excess_payment_refused', 'payments', `${when} everything owed on the loan`);
      }
    }
    advance = advance.plus(left);
    allocations.push({
      date: fromDay(payment.day),
      amount: money(payment.amount),
      penalty: money(split.penalty),
      fee: money(split.fee),
      interest: money(split.interest),
      principal: money(split.principal),
      advance: money(left),
    });
  }

  const overdue = buckets.filter((b) => b.day < asOf && outstanding(b).gt(0));
  const dueBy = buckets.filter((b) => b.day <= asOf);
  const later = buckets.filter((b) => b.day > asOf);
  return {
    asOf: fromDay(asOf),
    instalments: buckets.map((b) => ({
      number: b.number,
      dueDate: fromDay(b.day),
      principalDue: money(b.due.principal),
      interestDue: money(b.due.interest),
      principalPaid: money(b.paid.principal),
      interestPaid: money(b.paid.interest),
      outstanding: money(outstanding(b)),
      status: statusOf(b, asOf, outstanding(b)),
    })),
    allocations,
    overdueAmount: money(sum(overdue.map(outstanding))),
    daysOverdue: overdue.length === 0 ? 0 : asOf - overdue[0]!.day,
    dueToDate: money(sum(dueBy.map(outstanding))),
    principalLeft: money(sum(buckets.map((b) => owed(b, 'principal')))),
    interestDue: money(sum(dueBy.map((b) => owed(b, 'interest')))),
    futureInterest: money(sum(later.map((b) => owed(b, 'interest')))),
    advance: money(advance),
  };
}

function decMin(a: Dec, b: Dec): Dec {
  return a.lt(b) ? a : b;
}

/** §18.5: calculated when read, never stored. */
function statusOf(b: Bucket, asOf: number, outstanding: Dec): InstalmentStatus {
  if (outstanding.isZero()) return 'paid';
  if (b.day < asOf) return 'overdue';
  if (b.day === asOf) return 'due_today';
  return b.paid.interest.plus(b.paid.principal).gt(0) ? 'partially_paid' : 'upcoming';
}

function checkOrder(value: readonly Component[] | undefined): Component[] {
  const order = required(value, 'allocationOrder').map((c, k) => oneOf(c, `allocationOrder[${k}]`, COMPONENTS));
  if (order.length !== COMPONENTS.length || new Set(order).size !== COMPONENTS.length) {
    throw new FinanceEngineError('invalid_input', 'allocationOrder', 'must list penalty, fee, interest and principal once each');
  }
  return order;
}
