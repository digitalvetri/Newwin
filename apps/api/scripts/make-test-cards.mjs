// Draws the DUMMY identity-card images used by the masking tests (CLAUDE.md rule 6: labelled dummy
// data). A plain card, deliberately not a copy of any real card design. The number is made up.
// Run: node scripts/make-test-cards.mjs  (needs the pre-installed Playwright Chromium)
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const out = fileURLToPath(new URL('../test/fixtures/', import.meta.url));

const card = (number, { tilt = 0, blur = 0, contrast = 1 } = {}) => `<!doctype html><html><body style="margin:0;background:#c9c4b8">
<div style="width:760px;height:460px;display:flex;align-items:center;justify-content:center">
<div style="width:640px;height:380px;background:#fbfaf5;border-radius:18px;box-shadow:0 2px 8px #0004;font-family:DejaVu Sans,Arial,sans-serif;padding:28px;box-sizing:border-box;transform:rotate(${tilt}deg);filter:blur(${blur}px) contrast(${contrast})">
  <div style="font-size:20px;font-weight:700;color:#7a1f1f">DUMMY TEST CARD - NOT A REAL DOCUMENT</div>
  <div style="display:flex;gap:24px;margin-top:26px">
    <div style="width:120px;height:150px;background:#d8d4cc;border-radius:6px"></div>
    <div style="font-size:20px;line-height:1.7;color:#222">DUMMY Customer<br>DOB: 01/01/1990<br>Female</div>
  </div>
  <div style="margin-top:34px;text-align:center;font-size:40px;letter-spacing:4px;font-weight:700;color:#111">${number}</div>
</div></div></body></html>`;

const mask = '<span style="background:#000;color:#000">0000</span>';
const variants = {
  'card-unmasked.png': card('2345 6789 0124'),
  'card-unmasked-photo.png': card('2345 6789 0124', { tilt: -4, blur: 0.6, contrast: 0.8 }),
  'card-unmasked-joined.png': card('234567890124'),
  'card-masked.png': card(`${mask} ${mask} 0124`),
  'card-masked-x.png': card('XXXX XXXX 0124'),
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 760, height: 460 } });
for (const [name, html] of Object.entries(variants)) {
  await page.setContent(html);
  await page.screenshot({ path: `${out}${name}` });
  process.stdout.write(`wrote test/fixtures/${name}\n`);
}
await browser.close();
