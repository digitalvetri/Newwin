import { describe, expect, it } from 'vitest';
import { attendanceCorrection, attendanceRules, companyRequest, dayStatus, type AttendanceRule } from '../src/index';

const rule: AttendanceRule = { valid_from: '2026-12-01', office_start: '09:30', late_minutes: 15, full_day_hours: 8, half_day_hours: 4, weekly_off: [0] };
const at = (t: string) => new Date(`2026-12-15T${t}:00+05:30`);
const day = (o: Partial<Parameters<typeof dayStatus>[0]> = {}) => dayStatus({ date: '2026-12-15', today: '2026-12-31', joined: '2026-01-01', rule, holiday: false, marked: null, in: null, out: null, ...o });

describe('one day of attendance', () => {
  it('full day, half day and absent follow the hours; exactly enough counts', () => {
    expect(day({ in: at('09:30'), out: at('17:30') })).toEqual({ status: 'present', late: false, minutes: 480 });
    expect(day({ in: at('09:30'), out: at('17:29') }).status).toBe('half_day');
    expect(day({ in: at('09:30'), out: at('13:30') }).status).toBe('half_day');
    expect(day({ in: at('09:30'), out: at('13:29') }).status).toBe('absent');
  });
  it('is late only after the minutes allowed', () => {
    expect(day({ in: at('09:45'), out: at('18:00') }).late).toBe(false);
    expect(day({ in: at('09:46'), out: at('18:00') }).late).toBe(true);
  });
  it('without office times nobody is late, absent or half a day', () => {
    expect(day({ rule: null })).toEqual({ status: 'none', late: false, minutes: null });
    expect(day({ rule: null, in: at('14:00'), out: at('15:00') })).toEqual({ status: 'worked', late: false, minutes: 60 });
  });
  it('a missing check out shows as missing the next day, as at work today', () => {
    expect(day({ in: at('09:30') }).status).toBe('check_out_missing');
    expect(day({ in: at('09:30'), today: '2026-12-15' }).status).toBe('working');
  });
  it('holidays, weekly offs, days before joining and days to come are not absences', () => {
    expect(day({ holiday: true }).status).toBe('holiday');
    expect(day({ date: '2026-12-20' }).status).toBe('weekly_off');
    expect(day({ joined: '2026-12-16' }).status).toBe('none');
    expect(day({ today: '2026-12-14' }).status).toBe('none');
    expect(day({ today: '2026-12-15' }).status).toBe('not_in');
    expect(day().status).toBe('absent');
  });
  it('what the Admin marked counts first', () => {
    expect(day({ marked: 'leave', in: at('11:00') })).toMatchObject({ status: 'leave', late: false });
    expect(day({ marked: 'present' }).status).toBe('present');
  });
  it('refuses a correction or rules that cannot be', () => {
    const ok = { marked_as: null, check_in: '09:30', check_out: '18:00', reason: 'DUMMY forgot' };
    expect(attendanceCorrection.safeParse(ok).success).toBe(true);
    for (const bad of [{ check_out: '09:00' }, { check_in: null }, { check_in: '25:00' }, { reason: '' }]) expect(attendanceCorrection.safeParse({ ...ok, ...bad }).success, JSON.stringify(bad)).toBe(false);
    const { valid_from: _v, ...r } = rule;
    expect(attendanceRules.safeParse(r).success).toBe(true);
    for (const bad of [{ half_day_hours: 8 }, { weekly_off: [0, 1, 2, 3, 4, 5, 6] }, { office_start: '9' }]) expect(attendanceRules.safeParse({ ...r, ...bad }).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('company details', () => {
  const ok = { display_name: 'DUMMY', legal_name: 'DUMMY Trust', entity_type: 'trust', registered_address: 'DUMMY 1', phone: '0422 1234567', grievance_name: 'DUMMY', grievance_phone: '9820000001' };
  it('needs the fields every paper prints and leaves the others empty', () => {
    expect(companyRequest.parse(ok)).toMatchObject({ gst_no: null, website: null, receipt_note: null });
    for (const k of Object.keys(ok)) expect(companyRequest.safeParse({ ...ok, [k]: '' }).success, k).toBe(false);
  });
  it('checks the shape of CIN, GST, PAN and website', () => {
    const bad = (x: object) => expect(companyRequest.safeParse({ ...ok, ...x }).success, JSON.stringify(x)).toBe(false);
    bad({ entity_type: 'company', registration_no: '123' });
    bad({ gst_no: '123' }); bad({ pan_no: 'ABC' }); bad({ website: 'not a site' }); bad({ gst_no: '33ABCDE1234F1Z5', pan_no: 'ABCDE1234G' });
    expect(companyRequest.parse({ ...ok, gst_no: '33abcde1234f1z5', pan_no: 'abcde1234f', website: 'www.example.in' })).toMatchObject({ gst_no: '33ABCDE1234F1Z5', pan_no: 'ABCDE1234F' });
  });
});
