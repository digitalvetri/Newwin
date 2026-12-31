import { rupees } from './money';

/** The papers of a loan (C-24, C-26), by the names people see. */
export const FORM_NAMES = {
  INCOME_GEN_APPLICATION: 'Loan application',
  TAMIL_LOAN_FORM: 'Terms and loan form (Tamil)',
  LOAN_TERMS_SHEET: 'Loan terms sheet',
  LOAN_CARD: 'Loan card',
  GROUP_FORM: 'Group form',
} as const;
export type FormCode = keyof typeof FORM_NAMES;

/** Papers kept as they were made, with a number. The loan card is not one: it follows the payments. */
export const KEPT_FORMS = ['INCOME_GEN_APPLICATION', 'TAMIL_LOAN_FORM', 'LOAN_TERMS_SHEET', 'GROUP_FORM'] as const satisfies readonly FormCode[];
/** Signed by hand, then the photo or PDF of the signed paper is added; both are needed before the money is given. */
export const SIGNED_FORMS = ['INCOME_GEN_APPLICATION', 'TAMIL_LOAN_FORM'] as const satisfies readonly FormCode[];

export const formName = (code: string): string => (code in FORM_NAMES ? FORM_NAMES[code as FormCode] : code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' '));

/** ready: open it. making: a moment more. after_approval: made at the approval. missing: sent in before the forms existed. */
export type FormStatus = 'ready' | 'making' | 'failed' | 'after_approval' | 'missing';
export interface SignedPaper {
  id: string;
  file_id: string;
  signed_on: string;
  uploaded_at: string;
}
export interface KeptForm {
  code: FormCode;
  name: string;
  status: FormStatus;
  id: string | null;
  document_no: string | null;
  error: string | null;
  /** The Tamil wording is for weekly group loans; for any other loan it is a sample and is not to be signed. */
  sample: boolean;
  needs_signature: boolean;
  signed: SignedPaper | null;
  /** Older papers this one replaced, newest first. They stay readable. */
  earlier: { id: string; document_no: string; signed: SignedPaper | null }[];
}
export interface MemberForms {
  member_id: string;
  customer_id: string;
  customer_code: string;
  full_name: string;
  loan: { id: string; loan_no: string; status: string } | null;
  forms: KeptForm[];
}
export interface ApplicationFormsView {
  application_id: string;
  application_no: string;
  group: { id: string; group_code: string; name: string } | null;
  members: MemberForms[];
  group_form: KeptForm | null;
}

export type CardStatus = 'planned' | 'upcoming' | 'next' | 'paid' | 'part_paid' | 'overdue';
export interface CardRow {
  no: number;
  /** Principal owed before this instalment. */
  before: string;
  principal: string;
  interest: string;
  total: string;
  due_date: string | null;
  paid_on: string | null;
  day: string;
  collected_by: string | null;
  paid: string;
  left: string;
  status: CardStatus;
}
export interface LoanCardView {
  loan_id: string | null;
  loan_no: string | null;
  customer: { full_name: string; customer_code: string };
  amount: string;
  emi_mode: string;
  paid_so_far: string;
  still_to_pay: string;
  /** Days since the oldest unpaid due date; 0 when nothing is late (C-28). */
  days_late: number;
  rows: CardRow[];
}

/** The words beside a row of the card (C-26). */
export function cardStatusText(r: Pick<CardRow, 'status' | 'paid' | 'left'>): string {
  const n = (v: string) => rupees(v).replace(/^₹\s?/, '').replace(/\.00$/, '');
  if (r.status === 'part_paid') return `Part paid ${n(r.paid)}, due ${n(r.left)}`;
  return { planned: '', upcoming: '', next: 'Next', paid: 'Paid', overdue: 'Overdue' }[r.status];
}
