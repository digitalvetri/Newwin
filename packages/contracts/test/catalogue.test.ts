import { describe, expect, it } from 'vitest';
import { PERMISSIONS, permissionsForBaseRole, SENSITIVE_PERMISSIONS, SETTINGS, validateSettingValue, SETTINGS_BY_KEY } from '../src/index.js';

describe('permission catalogue (§4.2)', () => {
  it('has the 49 rows of the matrix plus the 3 expense permissions (decision 0014, A7), with unique codes', () => {
    expect(PERMISSIONS).toHaveLength(52);
    expect(new Set(PERMISSIONS.map((p) => p.code)).size).toBe(52);
  });
  it('marks exactly the 16 starred permissions, expense.write and expense.correct as sensitive', () => {
    expect(SENSITIVE_PERMISSIONS.size).toBe(18);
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
  it('cites a question or section for every key', () => {
    for (const s of SETTINGS) expect(s.questionRef).toMatch(/^(Q-\d{2}|§)/);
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
