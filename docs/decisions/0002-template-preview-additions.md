# 0002 Additions to the template endpoints and helpers (Slice 4)

Status: **recorded** (additions only; nothing in the spec is changed or removed)
Date: 2026-12-18
Slice: 4

## What the spec says

§27, Templates: `GET /templates`, `POST /templates`, `POST /templates/{id}/preview` returning
`{"data": {"html": ...}}` (watermarked, 422 unknown_field) and `POST /templates/{id}/activate`.
§23 lists the helpers the restricted Handlebars engine may use.

## What was added

| Addition | Why |
|---|---|
| `POST /templates/{id}/preview` accepts `{"format": "pdf"}` and then returns `application/pdf` | The admin must see the printed layout, not only HTML, before activating (§23.4). The default stays `{"format": "html"}`, exactly as §27 shows. |
| `GET /templates/{id}/preview-frame` | The admin screen shows the preview in a sandboxed `<iframe>`. The frame needs its own response with a stricter CSP (`default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox`), so template HTML can never run script or reach the network inside the app's origin. Same permission (`template.manage`), same DUMMY data and watermark. |
| Helpers `inr_words` and `datetime` | Sanction letters and receipts print amounts in words and IST time stamps. Both are pure formatting: `inr_words` gives English "Rupees … Only" (Indian grouping); amounts in Tamil words are not written (CLAUDE.md rule 7, docs/later.md). |
| Error codes `unsafe_html`, `dummy_layout`, `template_not_draft`, `render_failed` | Refusals that §27 does not list for these endpoints but CLAUDE.md rules 6 and 8 need: unsafe template HTML, DUMMY layouts in production, activating a non-draft, and a PDF service failure (502, never a blank page). |

## Effect

Clients written against §27 alone keep working. The additions are listed in the endpoint tests
(`apps/api/test/templates.test.ts`, `endpoints.test.ts`).
