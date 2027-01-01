// Copies non-TypeScript runtime files into dist. Fails loudly if a source is missing (rule 8).
import { cpSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const assets = ['modules/auth/data', 'modules/walk-ins/uidai-certs'];
for (const rel of assets) {
  const from = join(root, 'src', rel);
  if (!existsSync(from)) {
    console.error(`copy-assets: missing ${from}`);
    process.exit(1);
  }
  cpSync(from, join(root, 'dist', rel), { recursive: true });
  console.log(`copy-assets: ${rel}`);
}
