import { D, money } from './decimal.js';
import type { LoanState } from './loan-state.js';
import { oneOf, parseMoney, required } from './validate.js';

export const FUTURE_INTEREST_POLICIES = ['drop', 'charge_in_full'] as const;
/**
 * Early repayment policy (§18.2, Q-35). Take legal advice before `charge_in_full`: RBI's conduct
 * rules bar prepayment charges on microfinance loans for the NBFCs they cover (§18.4, Example 5).
 */
export type FutureInterestPolicy = (typeof FUTURE_INTEREST_POLICIES)[number];

export interface ClosureQuote {
  readonly asOf: string;
  readonly principalLeft: string;
  readonly interestDue: string;
  readonly futureInterest: string;
  readonly futureInterestCharged: string;
  readonly advanceCredit: string;
  /** What the borrower pays to close. */
  readonly total: string;
  /** Advance held above what closure needs, to be returned to the borrower. Zero when nothing is owed back. */
  readonly refundDue: string;
}

/** What the borrower pays to close the loan on `state.asOf` (§18.4 Example 5, §18.7, T-12). */
export function closureQuote(stateValue: LoanState, policyValue: FutureInterestPolicy): ClosureQuote {
  const state = required(stateValue, 'state');
  const policy = oneOf(policyValue, 'futureInterestPolicy', FUTURE_INTEREST_POLICIES);
  const principalLeft = parseMoney(state.principalLeft, 'state.principalLeft', true);
  const interestDue = parseMoney(state.interestDue, 'state.interestDue', true);
  const futureInterest = parseMoney(state.futureInterest, 'state.futureInterest', true);
  const advance = parseMoney(state.advance, 'state.advance', true);
  const charged = policy === 'charge_in_full' ? futureInterest : new D(0);
  const net = principalLeft.plus(interestDue).plus(charged).minus(advance);
  return {
    asOf: state.asOf,
    principalLeft: money(principalLeft),
    interestDue: money(interestDue),
    futureInterest: money(futureInterest),
    futureInterestCharged: money(charged),
    advanceCredit: money(advance),
    total: money(D.max(net, 0)),
    refundDue: money(D.max(net.neg(), 0)),
  };
}
