import { D, money, sum } from './decimal.js';
import { FinanceEngineError } from './errors.js';
import type { WorkingCalendar } from './holidays.js';
import { buildSchedule, type Schedule } from './schedule.js';
import type { LoanTerms } from './terms.js';
import { required } from './validate.js';

export interface GroupMember {
  readonly memberId: string;
  readonly terms: LoanTerms;
}

export interface GroupSchedules {
  readonly members: readonly { readonly memberId: string; readonly schedule: Schedule }[];
  readonly totals: { readonly principal: string; readonly interest: string; readonly payable: string };
}

/** One schedule per member of a group; the group totals are their sum (T-17). */
export function groupSchedules(membersValue: readonly GroupMember[], calendar: WorkingCalendar): GroupSchedules {
  const members = required(membersValue, 'members');
  const ids = members.map((m, k) => required(m.memberId, `members[${k}].memberId`));
  if (members.length === 0 || new Set(ids).size !== ids.length) {
    throw new FinanceEngineError('invalid_input', 'members', 'must be a non-empty list with each memberId once');
  }
  const schedules = members.map((m) => ({ memberId: m.memberId, schedule: buildSchedule(m.terms, calendar) }));
  const total = (pick: (s: Schedule) => string) => money(sum(schedules.map((m) => new D(pick(m.schedule)))));
  return {
    members: schedules,
    totals: { principal: total((s) => s.principal), interest: total((s) => s.totalInterest), payable: total((s) => s.totalPayable) },
  };
}
