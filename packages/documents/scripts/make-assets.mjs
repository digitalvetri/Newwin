/**
 * Writes src/fonts.ts from the open fonts (SIL Open Font License) in the devDependencies, so every
 * paper carries its own fonts and prints the same on every machine, Tamil included.
 * Run after changing a font: node scripts/make-assets.mjs
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(import.meta.url);
// [family on the papers, package, subset, weight, style]
const FONTS = [
  ['NW Condensed', 'roboto-condensed', 'latin', 700, 'normal'],
  ['NW Rupee', 'roboto-condensed', 'latin-ext', 700, 'normal'],
  ['NW Sans', 'arimo', 'latin', 400, 'normal'],
  ['NW Sans', 'arimo', 'latin', 700, 'normal'],
  ['NW Card', 'carlito', 'latin', 400, 'normal'],
  ['NW Card', 'carlito', 'latin', 700, 'normal'],
  ['NW Black', 'archivo-black', 'latin', 400, 'normal'],
  ['NW Hand', 'comic-neue', 'latin', 700, 'italic'],
  ['NW Tamil', 'noto-sans-tamil', 'tamil', 400, 'normal'],
  ['NW Tamil', 'noto-sans-tamil', 'tamil', 700, 'normal'],
];
const faces = FONTS.map(([family, pkg, subset, weight, style]) => {
  const file = join(dirname(require.resolve(`@fontsource/${pkg}/package.json`)), 'files', `${pkg}-${subset}-${weight}-${style}.woff2`);
  return `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};src:url(data:font/woff2;base64,${readFileSync(file).toString('base64')}) format("woff2")}`;
});
writeFileSync(
  join(root, 'src', 'fonts.ts'),
  `/** Made by scripts/make-assets.mjs. Open fonts (SIL OFL 1.1) embedded in every paper. Do not edit by hand. */\nexport const FONT_CSS =\n  ${faces.map((f) => JSON.stringify(f)).join(' +\n  ')};\n`,
);
