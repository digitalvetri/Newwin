import { type Dec, ZERO } from './decimal.js';
import { FinanceEngineError } from './errors.js';
import { checkRounding, roundTo, type Rounding } from './rounding.js';
import { oneOf, parseMoney, parseNumber, required } from './validate.js';

export const FEE_COLLECTIONS = ['deducted', 'paid_separately'] as const;
export type FeeCollection = (typeof FEE_COLLECTIONS)[number];

/** Processing fee policy (§18.2, Q-25): none, fixed or percentage; deducted or paid separately. */
export type Fee =
  | { readonly type: 'none' }
  | { readonly type: 'fixed'; readonly amount: string; readonly collection: FeeCollection }
  | { readonly type: 'percentage'; readonly percent: string; readonly rounding: Rounding; readonly collection: FeeCollection };

export function feeAmount(feeValue: Fee, principal: Dec): Dec {
  const fee = required(feeValue, 'fee');
  const type = oneOf(fee.type, 'fee.type', ['none', 'fixed', 'percentage']);
  if (fee.type === 'none') return ZERO;
  oneOf(fee.collection, 'fee.collection', FEE_COLLECTIONS);
  const amount =
    fee.type === 'fixed'
      ? parseMoney(fee.amount, 'fee.amount', false)
      : roundTo(principal.mul(parseNumber(fee.percent, 'fee.percent')).div(100), checkRounding(fee.rounding, 'fee.rounding'));
  if (amount.gte(principal)) {
    throw new FinanceEngineError('invalid_input', `fee (${type})`, 'must be less than the principal');
  }
  return amount;
}
