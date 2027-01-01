import { Inject, Injectable } from '@nestjs/common';
import { dayStatus, DAY_STATUS, type attendanceCorrection, type AttendanceRule, type attendanceRules, type checkRequest, type DayStatus } from '@newwin/contracts';
import ExcelJS from 'exceljs';
import { sql } from 'kysely';
import type { z } from 'zod';
import type { Principal, RequestContext } from '../../common/access';
import { AuditService } from '../../common/audit.service';
import { addDays, todayIst } from '../../common/dates';
import { AppError, conflict, invalid, isUniqueViolation, notFound } from '../../common/errors';
import { DATABASE, type Database, type Executor } from '../../db/database';
import { refusePaidDay } from '../salary/salary.rules';

type Check = z.infer<typeof checkRequest>;
interface Person { id: string; staff_code: string; full_name: string; role_name: string; has_photo: boolean; joined: string }
interface Row {
  user_id: string; work_date: string; check_in_at: Date | null; check_in_lat: string | null; check_in_lng: string | null; check_out_at: Date | null; check_out_lat: string | null; check_out_lng: string | null;
  marked_as: 'present' | 'half_day' | 'absent' | 'leave' | null; correction_reason: string | null; corrected_by_name: string | null; corrected_at: Date | null;
}
export interface AttendanceDay {
  date: string; status: DayStatus; late: boolean; minutes: number | null; check_in_at: Date | null; check_out_at: Date | null;
  check_in_place: { latitude: number; longitude: number } | null; check_out_place: { latitude: number; longitude: number } | null;
  correction: { reason: string; by: string | null; at: Date | null } | null;
}
export type Totals = Record<'present' | 'half_day' | 'absent' | 'leave' | 'holiday' | 'weekly_off' | 'check_out_missing' | 'worked' | 'late', number>;

const place = (lat: string | null, lng: string | null) => (lat && lng ? { latitude: Number(lat), longitude: Number(lng) } : null);
const istTime = (d: Date | null) => (d ? new Date(d.getTime() + 330 * 60_000).toISOString().slice(11, 16) : null);
const atIst = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);

/** Check in, check out and the month (NEWWIN_FINAL C-13). The server's clock counts, in India time. */
@Injectable()
export class AttendanceService {
  constructor(
    @Inject(DATABASE) private readonly db: Database,
    private readonly audit: AuditService,
  ) {}

  /** Everyone but the Admin checks in. */
  private static staffOnly(p: Principal) {
    if (p.baseRole === 'ADMIN') throw new AppError(403, 'forbidden', { detail: 'The Admin does not check in' });
  }

  private async rows(db: Executor, from: string, to: string, userId?: string): Promise<Row[]> {
    let q = db
      .selectFrom('attendance_days as d')
      .leftJoin('users as c', 'c.id', 'd.corrected_by')
      .select(['d.user_id', 'd.work_date', 'd.check_in_at', 'd.check_in_lat', 'd.check_in_lng', 'd.check_out_at', 'd.check_out_lat', 'd.check_out_lng', 'd.marked_as', 'd.correction_reason', 'd.corrected_at', 'c.full_name as corrected_by_name'])
      .where('d.work_date', '>=', from)
      .where('d.work_date', '<=', to);
    if (userId) q = q.where('d.user_id', '=', userId);
    return (await q.execute()) as unknown as Row[];
  }

  async rules(): Promise<AttendanceRule[]> {
    const r = await this.db.selectFrom('attendance_rules').select(['valid_from', 'office_start', 'late_minutes', 'full_day_hours', 'half_day_hours', 'weekly_off']).orderBy('valid_from').execute();
    return r.map((x) => ({ valid_from: String(x.valid_from), office_start: String(x.office_start).slice(0, 5), late_minutes: x.late_minutes, full_day_hours: Number(x.full_day_hours), half_day_hours: Number(x.half_day_hours), weekly_off: x.weekly_off }));
  }

  async holidays(from: string, to: string) {
    return this.db.selectFrom('holidays').select(['id', 'holiday_date', 'name']).where('branch_id', 'is', null).where('holiday_date', '>=', from).where('holiday_date', '<=', to).orderBy('holiday_date').execute();
  }

  /** People with a login that is not the Admin's, and those who left but have a record in this time. */
  private async people(from: string, to: string, userId?: string): Promise<Person[]> {
    const r = await sql<Person>`
      SELECT u.id, u.staff_code, u.full_name, coalesce(r.name, '') AS role_name, u.photo_file_id IS NOT NULL AS has_photo,
             to_char(coalesce(u.joining_date, (u.created_at AT TIME ZONE 'Asia/Kolkata')::date), 'YYYY-MM-DD') AS joined
        FROM users u LEFT JOIN user_roles ur ON ur.user_id = u.id LEFT JOIN roles r ON r.id = ur.role_id
       WHERE r.base_role IS DISTINCT FROM 'ADMIN' ${userId ? sql`AND u.id = ${userId}` : sql``}
         AND (u.status IN ('active','locked') OR EXISTS (SELECT 1 FROM attendance_days d WHERE d.user_id = u.id AND d.work_date BETWEEN ${from} AND ${to}))
       ORDER BY u.full_name, u.id`.execute(this.db);
    return r.rows;
  }

  private static day(date: string, today: string, joined: string, rules: AttendanceRule[], holidays: ReadonlySet<string>, row?: Row): AttendanceDay {
    const rule = rules.filter((x) => x.valid_from <= date).at(-1) ?? null;
    const s = dayStatus({ date, today, joined, rule, holiday: holidays.has(date), marked: row?.marked_as ?? null, in: row?.check_in_at ?? null, out: row?.check_out_at ?? null });
    return {
      date, ...s, check_in_at: row?.check_in_at ?? null, check_out_at: row?.check_out_at ?? null,
      check_in_place: place(row?.check_in_lat ?? null, row?.check_in_lng ?? null), check_out_place: place(row?.check_out_lat ?? null, row?.check_out_lng ?? null),
      correction: row?.correction_reason ? { reason: row.correction_reason, by: row.corrected_by_name, at: row.corrected_at } : null,
    };
  }

  /** One row a person and one box a day. Without the right to see all, only the person's own row. */
  async month(p: Principal, month: string, userId?: string) {
    const all = p.permissions.has('attendance.all');
    if (!all && userId && userId !== p.userId) throw notFound();
    const from = `${month}-01`;
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 1)).toISOString().slice(0, 10);
    const to = addDays(next, -1);
    const only = all ? userId : p.userId;
    const today = todayIst();
    const [people, rows, rules, holidays] = await Promise.all([this.people(from, to, only), this.rows(this.db, from, to, only), this.rules(), this.holidays(from, to)]);
    const days: string[] = [];
    for (let d = from; d <= to; d = addDays(d, 1)) days.push(d);
    const byKey = new Map(rows.map((r) => [`${r.user_id}|${r.work_date}`, r]));
    const off = new Set(holidays.map((h) => String(h.holiday_date)));
    return {
      month, today, days, holidays, rules_set: rules.some((r) => r.valid_from <= to),
      people: people.map((x) => {
        const list = days.map((d) => AttendanceService.day(d, today, x.joined, rules, off, byKey.get(`${x.id}|${d}`)));
        const totals: Totals = { present: 0, half_day: 0, absent: 0, leave: 0, holiday: 0, weekly_off: 0, check_out_missing: 0, worked: 0, late: 0 };
        for (const d of list) {
          if (d.status in totals) totals[d.status as keyof Totals] += 1;
          if (d.late) totals.late += 1;
        }
        return { id: x.id, staff_code: x.staff_code, full_name: x.full_name, role_name: x.role_name, has_photo: x.has_photo, days: list, totals };
      }),
    };
  }

  /** Who is in, not in yet and on leave today. */
  async today() {
    const today = todayIst();
    const [people, rows, rules, holidays] = await Promise.all([this.people(today, today), this.rows(this.db, today, today), this.rules(), this.holidays(today, today)]);
    const byUser = new Map(rows.map((r) => [r.user_id, r]));
    const list = people.map(({ joined, ...x }) => ({ ...x, day: AttendanceService.day(today, today, joined, rules, new Set(holidays.map((h) => String(h.holiday_date))), byUser.get(x.id)) }));
    const count = (f: (d: AttendanceDay) => boolean) => list.filter((x) => f(x.day)).length;
    return { date: today, holiday: holidays[0]?.name ?? null, in: count((d) => d.check_in_at !== null), on_leave: count((d) => d.status === 'leave'), not_in: count((d) => d.status === 'not_in' || d.status === 'none'), people: list };
  }

  /** The bar at the top of the first page. */
  async mine(p: Principal) {
    AttendanceService.staffOnly(p);
    const today = todayIst();
    const r = await this.db.selectFrom('attendance_days').select(['check_in_at', 'check_out_at']).where('user_id', '=', p.userId).where('work_date', '=', today).executeTakeFirst();
    return { date: today, now: new Date(), check_in_at: r?.check_in_at ?? null, check_out_at: r?.check_out_at ?? null };
  }

  async checkIn(ctx: RequestContext, b: Check) {
    const p = ctx.principal!;
    AttendanceService.staffOnly(p);
    const now = new Date();
    const at = { check_in_at: now, check_in_lat: b.place?.latitude.toFixed(6) ?? null, check_in_lng: b.place?.longitude.toFixed(6) ?? null, check_in_accuracy_m: b.place?.accuracy_m.toFixed(1) ?? null };
    // The Admin may have marked the day already (leave); then the time is added to that row.
    const row = await this.db
      .insertInto('attendance_days')
      .values({ user_id: p.userId, work_date: todayIst(now), ...at })
      .onConflict((oc) => oc.columns(['user_id', 'work_date']).doUpdateSet(at).where('attendance_days.check_in_at', 'is', null))
      .returning('check_in_at')
      .executeTakeFirst();
    if (!row) throw conflict('already_checked_in');
    return this.mine(p);
  }

  async checkOut(ctx: RequestContext, b: Check) {
    const p = ctx.principal!;
    AttendanceService.staffOnly(p);
    const now = new Date();
    const day = todayIst(now);
    const row = await this.db
      .updateTable('attendance_days')
      .set({ check_out_at: now, check_out_lat: b.place?.latitude.toFixed(6) ?? null, check_out_lng: b.place?.longitude.toFixed(6) ?? null, check_out_accuracy_m: b.place?.accuracy_m.toFixed(1) ?? null })
      .where('user_id', '=', p.userId)
      .where('work_date', '=', day)
      .where('check_in_at', 'is not', null)
      .where('check_out_at', 'is', null)
      .returning('id')
      .executeTakeFirst();
    if (!row) {
      const had = await this.db.selectFrom('attendance_days').select('check_out_at').where('user_id', '=', p.userId).where('work_date', '=', day).executeTakeFirst();
      throw conflict(had?.check_out_at ? 'already_checked_out' : 'not_checked_in');
    }
    return this.mine(p);
  }

  /** The Admin corrects one day of one person. The places stay as they were saved. */
  async correct(ctx: RequestContext, userId: string, day: string, b: z.infer<typeof attendanceCorrection>) {
    if (day > todayIst()) throw invalid('date', 'This day has not come yet');
    return this.db.transaction().execute(async (trx) => {
      const user = await trx.selectFrom('users as u').innerJoin('user_roles as ur', 'ur.user_id', 'u.id').innerJoin('roles as r', 'r.id', 'ur.role_id').select('r.base_role').where('u.id', '=', userId).executeTakeFirst();
      if (!user || user.base_role === 'ADMIN') throw notFound();
      // The salary follows the attendance, so another person must do it.
      if (userId === ctx.principal!.userId) throw new AppError(403, 'same_person', { detail: 'This is your own attendance. Another person must correct it' });
      await refusePaidDay(trx, userId, day);
      const before = await trx.selectFrom('attendance_days').select(['id', 'check_in_at', 'check_out_at', 'marked_as']).where('user_id', '=', userId).where('work_date', '=', day).forUpdate().executeTakeFirst();
      // A time that reads the same keeps its seconds.
      const time = (old: Date | null | undefined, t: string | null) => (t === null ? null : istTime(old ?? null) === t ? old! : atIst(day, t));
      const set = { check_in_at: time(before?.check_in_at, b.check_in), check_out_at: time(before?.check_out_at, b.check_out), marked_as: b.marked_as };
      if (set.check_out_at && set.check_out_at > new Date()) throw invalid('check_out', 'This time has not come yet');
      const by = { corrected_by: ctx.principal!.userId, corrected_at: new Date(), correction_reason: b.reason };
      if (before) await trx.updateTable('attendance_days').set({ ...set, ...by }).where('id', '=', before.id).execute();
      else await trx.insertInto('attendance_days').values({ user_id: userId, work_date: day, ...set, ...by }).execute();
      const say = (x: { check_in_at: Date | null; check_out_at: Date | null; marked_as: string | null } | undefined) => ({ day, check_in: istTime(x?.check_in_at ?? null), check_out: istTime(x?.check_out_at ?? null), marked_as: x?.marked_as ?? null });
      await this.audit.write(ctx, { action: 'attendance.correct', entityType: 'user', entityId: userId, before: say(before), after: say(set), reason: b.reason }, trx);
      return { user_id: userId, date: day };
    });
  }

  /** New office times count from today; days that are over keep the times they had. The first ones ever count from the 1st of the month. */
  async setRules(ctx: RequestContext, b: z.infer<typeof attendanceRules>) {
    const today = todayIst();
    return this.db.transaction().execute(async (trx) => {
      const last = await trx.selectFrom('attendance_rules').selectAll().orderBy('valid_from', 'desc').limit(1).executeTakeFirst();
      const valid_from = last ? today : `${today.slice(0, 7)}-01`;
      const set = { office_start: b.office_start, late_minutes: b.late_minutes, full_day_hours: b.full_day_hours.toFixed(2), half_day_hours: b.half_day_hours.toFixed(2), weekly_off: b.weekly_off, set_by: ctx.principal!.userId, set_at: new Date() };
      const row = await trx.insertInto('attendance_rules').values({ valid_from, ...set }).onConflict((oc) => oc.column('valid_from').doUpdateSet(set)).returning('id').executeTakeFirstOrThrow();
      const { set_by: _b, set_at: _a, id: _i, ...before } = last ?? ({} as NonNullable<typeof last>);
      await this.audit.write(ctx, { action: 'attendance.rules', entityType: 'attendance_rules', entityId: row.id, before: last ? before : null, after: { valid_from, ...b } }, trx);
      return { valid_from };
    });
  }

  async addHoliday(ctx: RequestContext, b: { holiday_date: string; name: string }) {
    return this.db.transaction().execute(async (trx) => {
      try {
        const row = await trx.insertInto('holidays').values({ ...b, created_by: ctx.principal!.userId }).returning('id').executeTakeFirstOrThrow();
        await this.audit.write(ctx, { action: 'holiday.create', entityType: 'holiday', entityId: row.id, after: b }, trx);
        return row;
      } catch (err) {
        if (isUniqueViolation(err)) throw conflict('holiday_exists');
        throw err;
      }
    });
  }

  async removeHoliday(ctx: RequestContext, id: string) {
    return this.db.transaction().execute(async (trx) => {
      const row = await trx.deleteFrom('holidays').where('id', '=', id).returning(['holiday_date', 'name']).executeTakeFirst();
      if (!row) throw notFound();
      await this.audit.write(ctx, { action: 'holiday.remove', entityType: 'holiday', entityId: id, before: row }, trx);
      return { id };
    });
  }

  /** The month as an Excel file: one row a person, one column a day, then the totals and the times. */
  async excel(ctx: RequestContext, month: string): Promise<Buffer> {
    const m = await this.month(ctx.principal!, month);
    const wb = new ExcelJS.Workbook();
    wb.creator = 'NEWWIN Microfinance';
    const s = wb.addWorksheet(`Attendance ${month}`, { views: [{ state: 'frozen', xSplit: 2, ySplit: 1 }] });
    const totals = [['present', 'Present'], ['half_day', 'Half day'], ['absent', 'Absent'], ['leave', 'Leave'], ['holiday', 'Holiday'], ['weekly_off', 'Weekly off'], ['late', 'Late'], ['check_out_missing', 'Check out missing'], ['worked', 'Worked, no office times set']] as const;
    s.columns = [{ header: 'Code', width: 10 }, { header: 'Name', width: 28 }, ...m.days.map((d) => ({ header: d.slice(8), width: 5 })), ...totals.map(([, label]) => ({ header: label, width: 10 }))];
    const t = wb.addWorksheet('Times');
    t.columns = [{ header: 'Code', width: 10 }, { header: 'Name', width: 28 }, { header: 'Date', width: 12, style: { numFmt: 'dd mmm yyyy' } }, { header: 'In', width: 8 }, { header: 'Out', width: 8 }, { header: 'Day', width: 18 }, { header: 'Late', width: 6 }, { header: 'Corrected because', width: 40 }];
    const cell = (v: string) => (/^[=+\-@\t\r]/.test(v) ? `'${v}` : v);
    for (const p of m.people) {
      s.addRow([p.staff_code, cell(p.full_name), ...p.days.map((d) => DAY_STATUS[d.status].short), ...totals.map(([k]) => p.totals[k])]);
      for (const d of p.days) if (d.check_in_at || d.correction) t.addRow([p.staff_code, cell(p.full_name), new Date(`${d.date}T00:00:00Z`), istTime(d.check_in_at) ?? '', istTime(d.check_out_at) ?? '', DAY_STATUS[d.status].label, d.late ? 'Yes' : '', cell(d.correction?.reason ?? '')]);
    }
    for (const w of [s, t]) w.getRow(1).font = { bold: true };
    await this.audit.write(ctx, { action: 'attendance.export', entityType: 'attendance', entityId: month, after: { people: m.people.length } });
    return Buffer.from(await wb.xlsx.writeBuffer());
  }
}
