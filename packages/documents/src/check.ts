import Handlebars from 'handlebars';
import { Parser } from 'htmlparser2';
import { BLOCK_HELPERS, HELPER_NAMES } from './helpers.js';

/**
 * Template checks (§23.2, §27.26): what a template may contain, and which fields it reads.
 * Nothing is "cleaned" silently: anything unsafe is refused with a reason (rule 8).
 */

export interface TemplateIssue {
  field: 'html_body' | 'css_body' | 'field_schema';
  message: string;
}

export interface FieldDef {
  label: string;
  /** "list" marks an array; its items are declared as "<name>[].<item field>". */
  type?: 'text' | 'date' | 'money' | 'boolean' | 'number' | 'list' | 'image';
  /** Form section (§13 letters for the application form). */
  section?: string;
}

export interface FieldSchema {
  fields: Record<string, FieldDef>;
}

const FORBIDDEN_TAGS = new Set([
  'script', 'style', 'iframe', 'frame', 'frameset', 'object', 'embed', 'applet', 'link', 'meta', 'base',
  'form', 'input', 'button', 'textarea', 'select', 'option', 'svg', 'math', 'template', 'audio', 'video',
  'source', 'track', 'img', 'picture', 'canvas', 'noscript', 'html', 'head', 'body', 'title',
]);
const URL_ATTRS = new Set(['href', 'src', 'srcset', 'action', 'formaction', 'xlink:href', 'background', 'poster', 'data', 'ping', 'cite', 'longdesc']);

/** HTML: no scripts, no handlers, no outside links, no embedded objects, no values inside attributes. */
export function checkHtml(html: string): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  const add = (message: string) => issues.push({ field: 'html_body', message });
  const parser = new Parser(
    {
      onopentag(name, attrs) {
        if (FORBIDDEN_TAGS.has(name)) add(`<${name}> is not allowed`);
        for (const [k, v] of Object.entries(attrs)) {
          const key = k.toLowerCase();
          if (key.startsWith('on')) add(`Event handler ${key} on <${name}> is not allowed`);
          if (URL_ATTRS.has(key)) add(`Attribute ${key} on <${name}> is not allowed: templates link to nothing`);
          if (v.includes('{{')) add(`Values may not be placed inside attributes (${key} on <${name}>)`);
          if (key === 'style') issues.push(...checkCss(v).map((i) => ({ field: 'html_body' as const, message: `style on <${name}>: ${i.message}` })));
        }
      },
      onprocessinginstruction(name) {
        if (name.toLowerCase() === '!doctype') add('Leave out <!DOCTYPE>; the engine adds the document wrapper');
      },
    },
    { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true },
  );
  parser.write(html);
  parser.end();
  if (/javascript:/i.test(html)) add('javascript: is not allowed');
  return issues;
}

/** CSS: no imports, no outside resources, no script-like expressions. */
export function checkCss(css: string): TemplateIssue[] {
  const issues: TemplateIssue[] = [];
  const add = (message: string) => issues.push({ field: 'css_body', message });
  if (/@import/i.test(css)) add('@import is not allowed');
  if (/url\s*\(/i.test(css)) add('url() is not allowed: fonts are installed in the PDF service and images come from the snapshot');
  if (/expression\s*\(|javascript:|behavior\s*:|-moz-binding/i.test(css)) add('Script-like CSS is not allowed');
  if (/<\/?style|<\/?script/i.test(css)) add('Tags are not allowed in CSS');
  return issues;
}

type Node = hbs.AST.Node;
type Expr = hbs.AST.Expression;

/**
 * Handlebars: only the approved helpers and the each, if and unless blocks. No partials, no
 * decorators, no unescaped {{{ }}} output. Returns the issues and every field the template reads,
 * with list items written as "list[].field".
 */
export function analyseTemplate(html: string): { issues: TemplateIssue[]; fields: Set<string> } {
  const issues: TemplateIssue[] = [];
  const fields = new Set<string>();
  const add = (message: string) => issues.push({ field: 'html_body', message });
  let ast: hbs.AST.Program;
  try {
    ast = Handlebars.parse(html);
  } catch (err) {
    return { issues: [{ field: 'html_body', message: `Template syntax: ${(err as Error).message.split('\n')[0]}` }], fields };
  }

  const fieldOf = (p: hbs.AST.PathExpression, ctx: string[]): string | null => {
    if (p.data) {
      if (p.parts[0] === 'root') return p.parts.slice(1).join('.') || null;
      return null; // @index, @first, @last, @key
    }
    const base = ctx[ctx.length - 1 - p.depth];
    if (base === undefined) {
      add(`${p.original} reaches above the top of the data`);
      return null;
    }
    const tail = p.parts.join('.');
    if (!tail) return base || null;
    return base ? `${base}.${tail}` : tail;
  };

  const expr = (e: Expr, ctx: string[]) => {
    if (e.type === 'PathExpression') {
      const f = fieldOf(e as hbs.AST.PathExpression, ctx);
      if (f) fields.add(f);
    } else if (e.type === 'SubExpression') {
      const s = e as hbs.AST.SubExpression;
      call(s.path as hbs.AST.PathExpression, s.params, s.hash, ctx);
    }
  };

  const call = (path: hbs.AST.PathExpression, params: Expr[], hash: hbs.AST.Hash | undefined, ctx: string[]) => {
    if (!HELPER_NAMES.has(path.original)) {
      add(`Unknown helper ${path.original}. Allowed: ${[...HELPER_NAMES].join(', ')}`);
      return;
    }
    for (const p of params) expr(p, ctx);
    for (const pair of hash?.pairs ?? []) expr(pair.value, ctx);
  };

  const walk = (n: Node, ctx: string[]) => {
    switch (n.type) {
      case 'Program':
        for (const s of (n as hbs.AST.Program).body) walk(s, ctx);
        return;
      case 'ContentStatement':
      case 'CommentStatement':
        return;
      case 'MustacheStatement': {
        const m = n as hbs.AST.MustacheStatement;
        if (!m.escaped) add('Unescaped {{{ }}} output is not allowed');
        if (m.path.type !== 'PathExpression') {
          add('Literal output is not allowed');
          return;
        }
        const path = m.path as hbs.AST.PathExpression;
        if (m.params.length || m.hash || HELPER_NAMES.has(path.original)) call(path, m.params, m.hash, ctx);
        else if (BLOCK_HELPERS.has(path.original)) add(`${path.original} is a block: use {{#${path.original}}}`);
        else expr(path, ctx);
        return;
      }
      case 'BlockStatement': {
        const b = n as hbs.AST.BlockStatement;
        const name = (b.path as hbs.AST.PathExpression).original;
        if (!BLOCK_HELPERS.has(name)) {
          add(`Block ${name} is not allowed. Allowed: each, if, unless`);
          return;
        }
        if (b.params.length !== 1 || b.hash) {
          add(`{{#${name}}} takes exactly one value`);
          return;
        }
        if ((b.program.blockParams?.length ?? 0) > 0) add('Block parameters (as |x|) are not allowed');
        const p = b.params[0]!;
        let inner = ctx;
        if (p.type === 'PathExpression') {
          const f = fieldOf(p as hbs.AST.PathExpression, ctx);
          if (f) {
            fields.add(f);
            if (name === 'each') inner = [...ctx, `${f}[]`];
          }
        } else if (p.type === 'SubExpression') {
          expr(p, ctx);
          if (name === 'each') add('{{#each}} needs a list field');
        } else if (name === 'each') add('{{#each}} needs a list field');
        walk(b.program, inner);
        if (b.inverse) walk(b.inverse, ctx);
        return;
      }
      case 'PartialStatement':
      case 'PartialBlockStatement':
        add('Partials are not allowed');
        return;
      case 'DecoratorBlock':
      case 'Decorator':
        add('Decorators are not allowed');
        return;
      default:
        add(`${n.type} is not allowed`);
    }
  };
  walk(ast, ['']);
  return { issues, fields };
}

/** Fields used by the template but not declared in its field_schema (422 unknown_field). */
export function unknownFields(used: Iterable<string>, schema: FieldSchema): string[] {
  const declared = new Set(Object.keys(schema.fields));
  return [...used].filter((f) => !declared.has(f)).sort();
}

export function checkFieldSchema(schema: unknown): TemplateIssue[] {
  if (typeof schema !== 'object' || schema === null || typeof (schema as FieldSchema).fields !== 'object' || (schema as FieldSchema).fields === null) {
    return [{ field: 'field_schema', message: 'field_schema must be {"fields": {"name": {"label": "..."}}}' }];
  }
  const issues: TemplateIssue[] = [];
  for (const [k, v] of Object.entries((schema as FieldSchema).fields)) {
    if (!/^[a-z_][a-z0-9_]*(\[\])?(\.[a-z_][a-z0-9_]*(\[\])?)*$/.test(k)) issues.push({ field: 'field_schema', message: `Field name ${k} is not valid` });
    if (typeof v?.label !== 'string' || !v.label) issues.push({ field: 'field_schema', message: `Field ${k} needs a label` });
  }
  return issues;
}

/** Text that blocks activation: legal wording not yet transcribed and confirmed (§14.6, §23.4). */
export function hasPendingText(html: string, css: string): boolean {
  return /PENDING/.test(html) || /PENDING/.test(css);
}

/** DUMMY layouts are for development and staging; production refuses them (rule 6). */
export function hasDummyMarker(html: string): boolean {
  return /DUMMY LAYOUT/.test(html);
}
