import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { FieldSchema } from './check.js';
import type { PageSetup, TemplateVersion } from './render.js';

/**
 * Templates ship as files and are loaded into document_templates by script (Slice 4: no editor
 * screen). Each folder under templates/ holds:
 *   meta.json     { code, name, language, page_setup, test_only? }
 *   template.hbs  body HTML with Handlebars
 *   style.css     extra CSS
 *   schema.json   field_schema
 *   sample.json   DUMMY snapshot used for previews and gate evidence
 */

export interface TemplateMeta {
  code: string;
  name: string;
  language: TemplateVersion['language'];
  page_setup: PageSetup;
  /** Rendering checks only (§33.6): never loaded in production and never activated. */
  test_only?: boolean;
}

export interface TemplateFiles extends Omit<TemplateVersion, 'version'> {
  name: string;
  test_only: boolean;
  sample: unknown;
}

/** Codes from §23.1 plus the §33.6 rendering check. */
export const TEST_ONLY_CODES: ReadonlySet<string> = new Set(['TAMIL_RENDER_CHECK']);

export function templatesDir(): string {
  // dist/index.js and src/files.ts both sit one level below the package root.
  const here = dirname(fileURLToPath(import.meta.url));
  const dir = join(here, '..', 'templates');
  if (!existsSync(dir)) throw new Error(`Template folder not found at ${dir}`);
  return dir;
}

function json<T>(path: string): T {
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as T;
  } catch (err) {
    throw new Error(`${path}: ${(err as Error).message}`);
  }
}

export function readTemplateFolder(dir: string): TemplateFiles {
  const meta = json<TemplateMeta>(join(dir, 'meta.json'));
  return {
    code: meta.code,
    name: meta.name,
    language: meta.language,
    page_setup: meta.page_setup,
    test_only: meta.test_only === true || TEST_ONLY_CODES.has(meta.code),
    html_body: readFileSync(join(dir, 'template.hbs'), 'utf8'),
    css_body: existsSync(join(dir, 'style.css')) ? readFileSync(join(dir, 'style.css'), 'utf8') : '',
    field_schema: json<FieldSchema>(join(dir, 'schema.json')),
    sample: json<unknown>(join(dir, 'sample.json')),
  };
}

export function readAllTemplates(dir = templatesDir()): TemplateFiles[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => readTemplateFolder(join(dir, d.name)))
    .sort((a, b) => a.code.localeCompare(b.code));
}
