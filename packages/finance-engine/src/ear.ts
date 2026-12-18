import { D, type Dec, money, ZERO } from './decimal.js';
import { feeAmount, type Fee } from './fees.js';
import type { Schedule } from './schedule.js';
import { parseInteger, parseMoney, required } from './validate.js';

export interface EffectiveRate {
  /** Effective annual rate in percent, to 2 decimals, for example "21.68". */
  readonly annualPercent: string;
  /** The weekly rate found, to 12 decimals. */
  readonly periodRate: string;
  /** Principal less the fee: what the borrower actually keeps. */
  readonly amountReceived: string;
  readonly method: 'periodic_irr';
  /**
   * Always false until the company and its lawyer confirm the legal method (§18.3): Tamil Nadu
   * requires the effective rate to be shown, and RBI defines APR for the lenders it covers.
   */
  readonly methodConfirmed: false;
}

const ITERATIONS = 120;

/**
 * §18.3: finds the weekly rate at which the discounted instalments equal the amount the borrower
 * actually received, then multiplies by the periods per year. Instalments are discounted by their
 * number (week k), not by calendar days (approved Slice 2 assumption 2). A fee paid separately
 * reduces what the borrower keeps exactly as a deducted fee does (assumption 3).
 */
export function effectiveAnnualRate(scheduleValue: Schedule, feeValue: Fee, periodsPerYearValue: number): EffectiveRate {
  const schedule = required(scheduleValue, 'schedule');
  const periodsPerYear = parseInteger(periodsPerYearValue, 'periodsPerYear', 1, 366);
  const principal = parseMoney(schedule.principal, 'schedule.principal', false);
  const received = principal.minus(feeAmount(feeValue, principal));
  const flows = schedule.instalments.map((inst, k) => parseMoney(inst.total, `schedule.instalments[${k}].total`, true));

  const presentValue = (rate: Dec) => {
    const discount = new D(1).div(rate.plus(1));
    let factor = new D(1);
    return flows.reduce<Dec>((acc, flow) => {
      factor = factor.mul(discount);
      return acc.plus(flow.mul(factor));
    }, ZERO);
  };

  // The instalments always add up to at least the principal, so the rate is never below zero.
  let low: Dec = ZERO;
  let high: Dec = new D(1);
  while (presentValue(high).gte(received)) high = high.mul(2);
  for (let step = 0; step < ITERATIONS; step++) {
    const mid = low.plus(high).div(2);
    if (presentValue(mid).gt(received)) low = mid;
    else high = mid;
  }
  const rate = low.plus(high).div(2);
  return {
    annualPercent: rate.mul(periodsPerYear).mul(100).toFixed(2, D.ROUND_HALF_UP),
    periodRate: rate.toFixed(12),
    amountReceived: money(received),
    method: 'periodic_irr',
    methodConfirmed: false,
  };
}
