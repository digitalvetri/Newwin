// Architecture lint (§26.3, CLAUDE.md rules 3 and 5). Exits non-zero with every violation listed.
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src');
const APPEND_ONLY = ['loan_ledger', 'payment_allocations', 'audit_logs', 'approval_history', 'verification_attempts', 'disbursement_transactions'];

const files = [];
(function walk(dir) {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.ts') && !p.endsWith('.d.ts')) files.push(p);
  }
})(src);

const problems = [];
for (const file of files) {
  const rel = relative(src, file);
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  lines.forEach((line, i) => {
    const at = `${rel}:${i + 1}`;
    for (const t of APPEND_ONLY) {
      if (new RegExp(`(updateTable|deleteFrom)\\(\\s*['"\`]${t}['"\`]`).test(line)) problems.push(`${at} writes UPDATE/DELETE to append-only table ${t} (rule 3)`);
    }
    if (/sql\.(raw|lit)\s*\(/.test(line)) problems.push(`${at} uses sql.raw/sql.lit: string-built SQL is not allowed`);
    if (/\.query\(\s*`[^`]*\$\{/.test(line)) problems.push(`${at} interpolates into a query string`);
    if (/console\.(log|info|debug)\(/.test(line) && !rel.startsWith('common/logger')) problems.push(`${at} uses console logging; use the masked logger`);
    if (/aadhaar_number|aadhaarNumber/.test(line)) problems.push(`${at} references a full Aadhaar number field (rule 5)`);
  });
}

if (problems.length) {
  console.error(`lint-architecture: ${problems.length} problem(s)\n${problems.join('\n')}`);
  process.exit(1);
}
console.log(`lint-architecture: ${files.length} files checked, no problems`);
