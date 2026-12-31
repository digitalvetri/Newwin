import { z } from 'zod';

/**
 * §27.15 PATCH /products/{id} and PUT /products/{id}/options (decision 0015). Admin only.
 * No rate, fee or amount is set here by the system: the admin enters what the company decided.
 */
export const productPatchRequest = z
  .strictObject({
    name: z.string().trim().min(2).max(80).optional(),
    guarantor_required: z.boolean().nullable().optional(),
    /** C-05: off by default; any accepted ID will do. */
    pan_needed: z.boolean().optional(),
    allocation_must_match_total: z.boolean().optional(),
    default_interest_policy_id: z.uuid().nullable().optional(),
    is_active: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Send at least one field');

const amount = z.string().regex(/^\d{1,12}(\.\d{1,2})?$/, 'Enter an amount like 10000 or 10000.00');
const weeks = z.string().regex(/^[1-9]\d{0,2}$/, 'Enter a whole number of weeks from 1 to 999');

/** One option set and type per call: the "new CRM" and "paper form" lists never merge (§10.2). */
export const productOptionsPutRequest = z
  .strictObject({
    option_set: z.enum(['crm_requested', 'legacy_form']),
    option_type: z.enum(['amount', 'tenure_weeks']),
    values: z.array(z.string().trim()).max(30),
  })
  .superRefine((b, ctx) => {
    const rule = b.option_type === 'amount' ? amount : weeks;
    b.values.forEach((v, i) => {
      const r = rule.safeParse(v);
      if (!r.success) ctx.addIssue({ code: 'custom', path: ['values', i], message: r.error.issues[0]!.message });
      else if (Number(v) <= 0) ctx.addIssue({ code: 'custom', path: ['values', i], message: 'Must be more than zero' });
    });
    const seen = new Set(b.values.map((v) => Number(v)));
    if (seen.size !== b.values.length) ctx.addIssue({ code: 'custom', path: ['values'], message: 'Each value can be listed once' });
  });
