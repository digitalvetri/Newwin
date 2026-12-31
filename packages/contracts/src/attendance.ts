import { z } from 'zod';
import { isoDate } from './dates.js';

/** Attendance (NEWWIN_FINAL C-13). */
const place = {
  latitude: z.number().min(-90).max(90),
  longitude: z.number().min(-180).max(180),
  accuracy_m: z.number().min(0).max(100_000),
};
/** The place is sent only with this one press, and only when the phone gives it. */
export const checkRequest = z.strictObject({ place: z.strictObject(place).nullable().default(null) });

export const ATTENDANCE_MARKS = ['present', 'half_day', 'absent', 'leave'] as const;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use a time such as 09:30');
export const attendanceCorrection = z.strictObject({
  /** null: worked out from the times. */
  marked_as: z.enum(ATTENDANCE_MARKS).nullable(),
  check_in: time.nullable(),
  check_out: time.nullable(),
  reason: z.string().trim().min(3, 'Give a reason').max(500),
}).superRefine((b, ctx) => {
  if (b.check_out && !b.check_in) ctx.addIssue({ code: 'custom', path: ['check_in'], message: 'Fill in the check in time too' });
  if (b.check_in && b.check_out && b.check_out < b.check_in) ctx.addIssue({ code: 'custom', path: ['check_out'], message: 'Must be after the check in' });
});
export const attendanceRules = z.strictObject({
  office_start: time,
  late_minutes: z.number().int('Use whole minutes').min(0).max(480, 'At most 480 minutes'),
  full_day_hours: z.number().min(0.5, 'At least half an hour').max(24),
  half_day_hours: z.number().min(0.25).max(24),
  weekly_off: z.array(z.number().int().min(0).max(6)).max(6, 'Leave at least one working day').transform((v) => [...new Set(v)].sort()),
}).refine((b) => b.half_day_hours < b.full_day_hours, { path: ['half_day_hours'], message: 'Must be less than a full day' });
export const holidayRequest = z.strictObject({ holiday_date: isoDate, name: z.string().trim().min(1, 'Required').max(100) });
export const monthSchema = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, 'Choose a month');

export type DayStatus = 'present' | 'half_day' | 'absent' | 'leave' | 'holiday' | 'weekly_off' | 'working' | 'check_out_missing' | 'worked' | 'not_in' | 'none';
export const DAY_STATUS: Readonly<Record<DayStatus, { label: string; short: string }>> = {
  present: { label: 'Present', short: 'P' }, half_day: { label: 'Half day', short: 'HD' }, absent: { label: 'Absent', short: 'A' }, leave: { label: 'Leave', short: 'L' },
  holiday: { label: 'Holiday', short: 'H' }, weekly_off: { label: 'Weekly off', short: 'WO' }, working: { label: 'At work', short: 'IN' }, check_out_missing: { label: 'Check out missing', short: '!' },
  worked: { label: 'Worked', short: 'W' }, not_in: { label: 'Not in yet', short: '-' }, none: { label: '', short: '' },
};

export interface AttendanceRule { valid_from: string; office_start: string; late_minutes: number; full_day_hours: number; half_day_hours: number; weekly_off: number[] }

/**
 * One day of one person. Without office times nobody is late, absent or half a day: only the times
 * show. A day that is not over, or before the person joined, says nothing.
 */
export function dayStatus(d: { date: string; today: string; joined: string; rule: AttendanceRule | null; holiday: boolean; marked: (typeof ATTENDANCE_MARKS)[number] | null; in: Date | null; out: Date | null }): { status: DayStatus; late: boolean; minutes: number | null } {
  const minutes = d.in && d.out ? Math.floor((d.out.getTime() - d.in.getTime()) / 60_000) : null;
  let late = false;
  if (d.in && d.rule) {
    const at = new Date(d.in.getTime() + 330 * 60_000).toISOString().slice(11, 16);
    const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5));
    late = mins(at) > mins(d.rule.office_start) + d.rule.late_minutes;
  }
  const out = (status: DayStatus) => ({ status, late: late && (status !== 'leave' && status !== 'absent'), minutes });
  if (d.marked) return out(d.marked);
  if (d.in) {
    if (minutes === null) return out(d.date < d.today ? 'check_out_missing' : 'working');
    if (!d.rule) return out('worked');
    return out(minutes >= d.rule.full_day_hours * 60 ? 'present' : minutes >= d.rule.half_day_hours * 60 ? 'half_day' : 'absent');
  }
  if (d.date < d.joined) return out('none');
  if (d.holiday) return out('holiday');
  if (d.rule?.weekly_off.includes(new Date(`${d.date}T00:00:00Z`).getUTCDay())) return out('weekly_off');
  if (d.date > d.today) return out('none');
  if (d.date === d.today) return out('not_in');
  return out(d.rule ? 'absent' : 'none');
}
