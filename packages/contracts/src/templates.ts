import { z } from 'zod';

/** Document templates (§23, §27.26). */

export const TEMPLATE_STATUSES = ['draft', 'active', 'retired'] as const;
export const TEMPLATE_LANGUAGES = ['ta', 'en', 'ta_en'] as const;

export const templateListQuery = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{2,39}$/).optional(),
  status: z.enum(TEMPLATE_STATUSES).optional(),
  cursor: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const pageSetupSchema = z.strictObject({
  size: z.enum(['A4', 'A5', 'Letter']),
  orientation: z.enum(['portrait', 'landscape']).optional(),
  margin_mm: z.number().int().min(0).max(40).optional(),
});

export const templateCreateRequest = z.strictObject({
  code: z.string().regex(/^[A-Z][A-Z0-9_]{2,39}$/, 'Use capital letters, digits and _'),
  name: z.string().trim().min(3).max(200),
  language: z.enum(TEMPLATE_LANGUAGES),
  html_body: z.string().min(1).max(200_000),
  css_body: z.string().max(50_000).default(''),
  field_schema: z.strictObject({
    fields: z.record(z.string().max(120), z.object({ label: z.string().min(1).max(200), type: z.enum(['text', 'date', 'money', 'boolean', 'number', 'list', 'image']).optional(), section: z.string().max(20).optional() })),
  }),
  page_setup: pageSetupSchema,
});

/** `format` is not in §27.26: "pdf" returns the watermarked preview as a PDF from the pdf service. */
export const templatePreviewRequest = z.strictObject({
  format: z.enum(['html', 'pdf']).default('html'),
});

export const templateActivateRequest = z.strictObject({
  source_file_id: z.uuid().optional(),
  legal_text_confirmed_by: z.string().trim().min(3).max(120).optional(),
});
