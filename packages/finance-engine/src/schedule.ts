import { D, type Dec, money, sum } from './decimal.js';
import { dueDay, fromDay, type IsoDate } from './dates.js';
import { FinanceEngineError } from './errors.js';
import { checkCalendar, shiftDueDates, type WorkingCalendar } from './holidays.js';
import { roundTo } from './rounding.js';
import { checkTerms, type LoanTerms, type Method } from './terms.js';

export interface Instalment {
  readonly number: number;
  /** The date before any holiday shift. */
  readonly originalDueDate: IsoDate;
  readonly dueDate: IsoDate;
  readonly principal: string;
  readonly interest: string;
  readonly total: string;
  readonly principalLeft: string;
}

export interface Schedule {
  readonly method: Method;
  readonly principal: string;
  readonly totalInterest: string;
  readonly totalPayable: string;
  /** The rounded instalment of every payment but the last; for a single instalment, the whole amount. */
  readonly regularInstalment: string;
  readonly instalments: readonly Instalment[];
}

interface Part {
  principal: Dec;
  interest: Dec;
}

/**
 * Builds a repayment schedule from frozen loan terms (§18.1, §18.3). The same inputs always give the
 * same schedule. The last instalment takes whatever principal and interest remain, so the totals
 * always equal the principal and the total interest exactly.
 */
export function buildSchedule(termsValue: LoanTerms, calendarValue: WorkingCalendar): Schedule {
  const t = checkTerms(termsValue);
  const calendar = checkCalendar(calendarValue);
  const parts = t.method === 'flat' ? flatParts(t) : reducingParts(t);

  let left = t.principal;
  const lefts = parts.map((p) => (left = left.minus(p.principal)));
  if (parts.some((p, k) => p.principal.isNegative() || p.interest.isNegative() || lefts[k]!.isNegative())) {
    throw new FinanceEngineError(
      'rounding_unfit',
      'instalmentRounding',
      'this rounding would make a principal or interest part negative for this loan; use a smaller unit',
    );
  }

  const original = parts.map((_, k) => (t.givenDay === null ? dueDay(t.firstDueDay, t.periodsPerYear, k) : dueDay(t.givenDay, t.periodsPerYear, k + 1)));
  const shifted = shiftDueDates(original, t.holidayRule, calendar);
  const instalments = parts.map((p, k) => ({
    number: k + 1,
    originalDueDate: fromDay(original[k]!),
    dueDate: fromDay(shifted[k]!),
    principal: money(p.principal),
    interest: money(p.interest),
    total: money(p.principal.plus(p.interest)),
    principalLeft: money(lefts[k]!),
  }));
  const totalInterest = sum(parts.map((p) => p.interest));
  return {
    method: t.method,
    principal: money(t.principal),
    totalInterest: money(totalInterest),
    totalPayable: money(t.principal.plus(totalInterest)),
    regularInstalment: instalments[0]!.total,
    instalments,
  };
}

type Checked = ReturnType<typeof checkTerms>;

/** §18.3 Flat: total interest P×r×n÷m; equal rounded instalments; equal interest parts. */
function flatParts(t: Checked): Part[] {
  const totalInterest = roundTo(t.principal.mul(t.rate).div(100).mul(t.weeks).div(t.periodsPerYear), t.totalInterestRounding ?? t.interestRounding);
  const regular = roundTo(t.principal.plus(totalInterest).div(t.weeks), t.instalmentRounding);
  // A rounded total is shared out downwards, so the last week takes what is left and is never below zero.
  const interestPart = roundTo(totalInterest.div(t.weeks), t.totalInterestRounding ? { unit: t.interestRounding.unit, mode: D.ROUND_DOWN } : t.interestRounding);
  const parts: Part[] = [];
  for (let k = 1; k < t.weeks; k++) {
    parts.push({ principal: regular.minus(interestPart), interest: interestPart });
  }
  return withLast(parts, t.principal, totalInterest.minus(sum(parts.map((p) => p.interest))));
}

/** §18.3 Reducing balance: E = P×i÷(1−(1+i)^−n), interest on the opening balance each week. */
function reducingParts(t: Checked): Part[] {
  const i = t.rate.div(100).div(t.periodsPerYear);
  const exact = i.isZero() ? t.principal.div(t.weeks) : t.principal.mul(i).div(new D(1).minus(i.plus(1).pow(-t.weeks)));
  const regular = roundTo(exact, t.instalmentRounding);
  // Divide last, so a week whose interest is exactly half a unit stays exact and rounds by policy.
  const weekInterest = (opening: Dec) => roundTo(opening.mul(t.rate).div(100 * t.periodsPerYear), t.interestRounding);
  const parts: Part[] = [];
  let opening = t.principal;
  for (let k = 1; k < t.weeks; k++) {
    const interest = weekInterest(opening);
    parts.push({ principal: regular.minus(interest), interest });
    opening = opening.minus(regular.minus(interest));
  }
  return withLast(parts, t.principal, weekInterest(opening));
}

/** The last instalment takes the principal still left, plus the interest given for it. */
function withLast(parts: Part[], principal: Dec, lastInterest: Dec): Part[] {
  return [...parts, { principal: principal.minus(sum(parts.map((p) => p.principal))), interest: lastInterest }];
}
