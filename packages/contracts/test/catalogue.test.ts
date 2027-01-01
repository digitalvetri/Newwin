import { describe, expect, it } from 'vitest';
import { codesOfTicks, PERMISSION_CODES, PERMISSIONS, TICK_KEYS, TICKS, permissionsForBaseRole, SENSITIVE_PERMISSIONS, SETTINGS, validateSettingValue, SETTINGS_BY_KEY } from '../src/index.js';

/** Rights with no tick: they stay with the Admin, whatever roles are made. */
const ADMIN_ONLY = [
  'agent.manage', 'assignment.manage', 'audit.read', 'branch.manage', 'customer.merge', 'customer.sensitive', 'disbursement.authorise', 'expense.correct', 'grievance.manage', 'handover.accept',
  'product.manage', 'salary.manage', 'schedule.revise', 'settings.manage', 'template.manage', 'user.manage', 'verification.review',
];

describe('permission catalogue (§4.2)', () => {
  it('has unique codes, and every tick of the Roles page points to codes that exist', () => {
    expect(new Set(PERMISSIONS.map((p) => p.code)).size).toBe(PERMISSIONS.length);
    for (const t of TICKS) for (const c of t.codes) expect(PERMISSION_CODES, `${t.key} ${c}`).toContain(c);
    // Every code a person can hold is behind a tick, given to everybody, or the Admin's alone.
    const ticked = new Set(codesOfTicks(TICK_KEYS, true).concat(codesOfTicks(TICK_KEYS, false)));
    const adminOnly = PERMISSION_CODES.filter((c) => !ticked.has(c)).sort();
    expect(adminOnly).toEqual(ADMIN_ONLY);
  });
  it('marks money, approval, identity and access rights as sensitive', () => {
    for (const c of ['user.manage', 'approval.decide', 'disbursement.prepare', 'collection.confirm', 'reversal.decide', 'customer.sensitive', 'verification.paid', 'expense.write', 'expense.approve', 'expense.correct', 'settings.manage', 'audit.read', 'attendance.correct', 'grt.done']) expect(SENSITIVE_PERMISSIONS, c).toContain(c);
  });
  it('enforces the three agent limits stated under §4.2', () => {
    const agent = permissionsForBaseRole('FIELD_AGENT');
    expect(agent).not.toContain('credit_report.view');
    expect(agent).not.toContain('disbursement.prepare');
    expect(agent).not.toContain('disbursement.authorise');
    expect(agent).not.toContain('reversal.decide');
  });
  it('gives handover.submit only to agents', () => {
    expect(permissionsForBaseRole('ADMIN')).not.toContain('handover.submit');
    expect(permissionsForBaseRole('FIELD_AGENT')).toContain('handover.submit');
  });
});

describe('settings catalogue', () => {
  it('cites a question, a section or an item of the final work order for every key', () => {
    for (const s of SETTINGS) expect(s.questionRef).toMatch(/^(Q-\d{2}|§|C-\d{2})/);
  });
  it('validates types', () => {
    const idle = SETTINGS_BY_KEY.get('session_admin_idle_minutes')!;
    expect(validateSettingValue(idle, 30)).toBeNull();
    expect(validateSettingValue(idle, '30')).not.toBeNull();
    expect(validateSettingValue(idle, 2)).not.toBeNull();
    const cash = SETTINGS_BY_KEY.get('agent_cash_limit')!;
    expect(validateSettingValue(cash, '5000.00')).toBeNull();
    expect(validateSettingValue(cash, 5000)).not.toBeNull();
  });
});
