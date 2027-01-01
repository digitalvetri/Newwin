import type { Executor } from '../db/database';
import type { SettingsService } from '../modules/settings/settings.service';
import { todayIst } from './dates';
import { invalid } from './errors';

/** Completed years on a day. A birthday counts from the day itself; 29 February counts from 1 March in other years. */
export function completedYears(dob: string, on: string): number {
  return Number(on.slice(0, 4)) - Number(dob.slice(0, 4)) - (on.slice(5) < dob.slice(5) ? 1 : 0);
}

export const minimumAge = (settings: SettingsService, db?: Executor) => settings.get<number>('minimum_customer_age_years', db);

/** F-19: the one age rule. Null when the person is old enough; there is no upper limit. */
export function tooYoung(dob: string, minimum: number): string | null {
  return completedYears(dob.slice(0, 10), todayIst()) >= minimum ? null : `The person must be at least ${minimum} years old today`;
}

export async function assertOldEnough(settings: SettingsService, dob: string, db?: Executor) {
  const problem = tooYoung(dob, await minimumAge(settings, db));
  if (problem) throw invalid('date_of_birth', problem);
}
