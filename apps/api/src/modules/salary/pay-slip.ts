import { SALARY_PAID, type SalaryMode } from '@newwin/contracts';
import { renderHtml, type TemplateVersion } from '@newwin/documents';
import { Decimal } from 'decimal.js';

export interface Slip {
  month: Date | string; paid_on: Date | string; mode: string; company_name: string; company_address: string | null;
  staff_code: string; full_name: string; role_name: string; days_in_month: number; paid_days: string; leave_days: string; absent_days: string;
  monthly_salary: string; salary: string; allowances: string; correction: string; advance: string; deductions: string; pf: string; esi: string; professional_tax: string; net_pay: string; change_reason: string | null;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (m: string) => `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

const FIELDS = [
  'company_name', 'company_address', 'month_name', 'full_name', 'staff_code', 'role_name', 'days_in_month', 'paid_days', 'leave_days', 'absent_days', 'monthly_salary',
  'earnings', 'taken', 'earnings[].label', 'earnings[].amount', 'taken[].label', 'taken[].amount', 'earned', 'taken_total', 'net_pay', 'paid_on', 'mode_name', 'change_reason',
];
/** A paper of the office, not of a loan, so it is not one of the company's document templates (decision 0014). */
const TEMPLATE: TemplateVersion = {
  code: 'PAY_SLIP', version: 1, language: 'en', page_setup: { size: 'A4', margin_mm: 16 },
  field_schema: { fields: Object.fromEntries(FIELDS.map((f) => [f, { label: f, type: 'text' }])) } as unknown as TemplateVersion['field_schema'],
  html_body: `
<div class="head">{{logo}}<div class="co"><div class="name">{{company_name}}</div><div>{{company_address}}</div></div><div class="title"><b>PAY SLIP</b><br>{{month_name}}</div></div>
<table class="who"><tbody>
<tr><th>Name</th><td>{{full_name}}</td><th>Days in the month</th><td class="n">{{days_in_month}}</td></tr>
<tr><th>Staff code</th><td>{{staff_code}}</td><th>Paid days</th><td class="n"><b>{{paid_days}}</b></td></tr>
<tr><th>Role</th><td>{{role_name}}</td><th>Leave</th><td class="n">{{leave_days}}</td></tr>
<tr><th>Monthly salary</th><td>{{inr monthly_salary}}</td><th>Absent</th><td class="n">{{absent_days}}</td></tr>
</tbody></table>
<div class="two">
<table><thead><tr><th>Earnings</th><th class="n">Amount</th></tr></thead><tbody>{{#each earnings}}<tr><td>{{label}}</td><td class="n">{{inr amount}}</td></tr>{{/each}}<tr class="sum"><td>Total earned</td><td class="n">{{inr earned}}</td></tr></tbody></table>
<table><thead><tr><th>Deductions</th><th class="n">Amount</th></tr></thead><tbody>{{#each taken}}<tr><td>{{label}}</td><td class="n">{{inr amount}}</td></tr>{{/each}}<tr class="sum"><td>Total taken off</td><td class="n">{{inr taken_total}}</td></tr></tbody></table>
</div>
<div class="net"><span>Net pay</span><b>{{inr net_pay}}</b></div>
<p class="words">{{inr_words net_pay}}</p>
{{#if change_reason}}<p class="small">Set by the office: {{change_reason}}</p>{{/if}}
<p class="small">Paid on {{date paid_on}} {{mode_name}}.</p>`,
  css_body: `
.head{display:flex;align-items:center;gap:5mm;border-bottom:0.8mm solid #7a1f3d;padding-bottom:4mm;margin-bottom:6mm}
.co{flex:1}.name{font-size:14pt;font-weight:700}.title{text-align:right;font-size:11pt}
.who{margin-bottom:6mm}.who th{font-weight:400;color:#444;width:22%}.who td{width:28%}
.n{text-align:right !important;white-space:nowrap}
.two{display:flex;gap:6mm;align-items:flex-start}.two table{flex:1}
.two thead th{background:#f3e9ec}.sum td{font-weight:700}
.net{display:flex;justify-content:space-between;margin-top:6mm;padding:3mm 4mm;border:0.5mm solid #7a1f3d;font-size:14pt}
.words{margin:2mm 0 6mm;font-weight:700}.small{font-size:9pt;color:#444;margin:1mm 0}`,
};

const some = (v: string) => !new Decimal(v).isZero();
const sum = (rows: { amount: string }[]) => rows.reduce((t, r) => t.plus(r.amount), new Decimal(0)).toFixed(2);
const days = (v: string) => new Decimal(v).toString();

export function paySlipHtml(s: Slip): string {
  const fix = new Decimal(s.correction);
  const of = (list: [string, string][]) => list.filter(([, v]) => some(v)).map(([label, amount]) => ({ label, amount }));
  const earnings = [{ label: `Salary for ${days(s.paid_days)} days`, amount: s.salary }, ...of([['Allowances', s.allowances], ['Correction', fix.gt(0) ? s.correction : '0']])];
  const taken = of([['Advance taken', s.advance], ['Deductions', s.deductions], ['Provident fund (PF)', s.pf], ['ESI', s.esi], ['Professional tax', s.professional_tax], ['Correction', fix.lt(0) ? fix.negated().toFixed(2) : '0']]);
  return renderHtml(TEMPLATE, {
    ...s, company_address: s.company_address ?? '', month_name: monthName(String(s.month)), days_in_month: String(s.days_in_month), paid_days: days(s.paid_days), leave_days: days(s.leave_days), absent_days: days(s.absent_days),
    earnings, taken, earned: sum(earnings), taken_total: sum(taken), paid_on: String(s.paid_on), mode_name: SALARY_PAID[s.mode as SalaryMode], change_reason: s.change_reason ?? '',
  });
}
