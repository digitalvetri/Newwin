# 0013. The New Win logo everywhere, purple theme

Status: accepted (owner, chat 19 Dec 2026: "use this logo for everywhere"; plan approved:
"Approve, switch to purple"). Replaces the "Cherry" red primary of decision 0008.

## What changes
- Logo source: the company's "NEW WIN - LOGO.pdf" (vector), rendered to PNG with a transparent
  background: `apps/web/public/` favicon-32, logo-64, logo-192, logo-512, apple-touch-icon (white
  background, as iOS shows no transparency).
- App: the logo replaces the "NW" badge in the sidebar and phone menu, sits in the phone top bar,
  and above "New Win CRM" on the sign-in and password-reset pages. Browser tab and home-screen icons.
- Colours, from the logo: primary #7e22ce, hover #380050 (the trunk), soft #f3e8ff; charts
  #7e22ce, #b078f8, #e9d5ff. White on primary 6.98:1, muted text on background 6.46:1 (WCAG AA).
- Documents: a `{{logo}}` helper embeds the logo (`packages/documents/src/logo.ts`, a 160 px PNG
  data URI), so the PDF service fetches nothing. All 10 company documents show it in the header;
  the loan card and application use it in their "brand mark" box. Each is a new draft version
  (version 2) that an admin activates; the loan card and application still cannot be activated
  until their undeclared fields are fixed (`docs/later.md`).
