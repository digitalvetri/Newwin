// The engine must stay pure (Appendix C, slice 2): no database, network, file system, clock,
// randomness or logging, and no imports but decimal.js and its own files.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = new URL('../src/', import.meta.url).pathname;
const rules = [
  [/\bfrom\s+['"](?!\.\/|decimal\.js['"])[^'"]+['"]/, 'imports something other than decimal.js or its own files'],
  [/\brequire\s*\(|\bimport\s*\(/, 'loads a module at run time'],
  [/Date\.now|new Date\(\s*\)|performance\.now/, 'reads the clock; "today" must be an input'],
  [/Math\.random|crypto\./, 'uses randomness'],
  [/\bconsole\.|\bprocess\.|\bfetch\s*\(/, 'logs, reads the process or reaches the network'],
  [/\bparseFloat\s*\(|\bNumber\.parseFloat/, 'parses money as a float (CLAUDE.md rule 2)'],
];
const problems = [];
const files = readdirSync(dir).filter((f) => f.endsWith('.ts'));
for (const file of files) {
  readFileSync(join(dir, file), 'utf8').split('\n').forEach((line, i) => {
    for (const [pattern, why] of rules) if (pattern.test(line)) problems.push(`src/${file}:${i + 1} ${why}`);
  });
}
if (problems.length > 0) {
  process.stderr.write(`${problems.join('\n')}\n`);
  process.exit(1);
}
process.stdout.write(`finance-engine purity: ${files.length} files checked, no problems\n`);
