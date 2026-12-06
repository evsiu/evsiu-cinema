// Validates Seerr requests/responses against the real OpenAPI spec (contracts/seerr-api.yml from seerr-team/seerr).
import Ajv, { type ValidateFunction } from 'ajv';
import addFormats from 'ajv-formats';
import { readFileSync } from 'node:fs';
import { parse } from 'yaml';
import { fileURLToPath } from 'node:url';

type Json = Record<string, unknown>;
export const SPEC_FILE = fileURLToPath(new URL('../../contracts/seerr-api.yml', import.meta.url));
export const spec = parse(readFileSync(SPEC_FILE, 'utf8')) as { paths: Record<string, Record<string, Json>>; components: Json };

const ajv = new Ajv({ strict: false, allErrors: true, validateFormats: false });
addFormats(ajv);
ajv.addSchema({ $id: 'seerr', components: spec.components });

function rewriteRefs(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(rewriteRefs);
  if (x && typeof x === 'object') {
    const out: Json = {};
    for (const [k, v] of Object.entries(x)) out[k] = k === '$ref' && typeof v === 'string' && v.startsWith('#/') ? `seerr${v}` : rewriteRefs(v);
    return out;
  }
  return x;
}

const cache = new Map<string, ValidateFunction>();
function compile(key: string, schema: unknown): ValidateFunction {
  let v = cache.get(key);
  if (!v) {
    v = ajv.compile(rewriteRefs(schema) as Json);
    cache.set(key, v);
  }
  return v;
}

export interface MatchedOp {
  template: string;
  method: string;
  op: Json & { parameters?: { name: string; in: string; required?: boolean; schema?: { type?: string; enum?: unknown[] } }[] };
}

/** Find the spec operation for an actual request path (without the /api/v1 prefix). */
export function matchOperation(method: string, path: string): MatchedOp | null {
  const m = method.toLowerCase();
  for (const [template, ops] of Object.entries(spec.paths)) {
    const re = new RegExp('^' + template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\\?\{[^}]+\\?\}/g, '[^/]+').replace(/\{[^}]+\}/g, '[^/]+') + '$');
    if (re.test(path) && ops[m]) return { template, method: m, op: ops[m] as MatchedOp['op'] };
  }
  return null;
}

export function validateResponse(method: string, template: string, body: unknown, status = '200'): string[] {
  const op = spec.paths[template]?.[method.toLowerCase()] as Json | undefined;
  if (!op) return [`no operation ${method} ${template}`];
  const responses = op.responses as Record<string, Json>;
  const r = responses[status] ?? responses['201'] ?? responses['200'];
  const schema = (r?.content as Record<string, { schema: unknown }> | undefined)?.['application/json']?.schema;
  if (!schema) return [];
  const v = compile(`res ${method} ${template} ${status}`, schema);
  return v(body) ? [] : (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
}

export function validateRequestBody(method: string, template: string, body: unknown): string[] {
  const op = spec.paths[template]?.[method.toLowerCase()] as Json | undefined;
  const schema = ((op?.requestBody as Json | undefined)?.content as Record<string, { schema: unknown }> | undefined)?.['application/json']?.schema;
  if (!schema) return [`no request body schema for ${method} ${template}`];
  const v = compile(`req ${method} ${template}`, schema);
  return v(body) ? [] : (v.errors ?? []).map((e) => `${e.instancePath} ${e.message}`);
}

/** Every query key must be a declared parameter; enums must match; required ones present. */
export function validateQuery(m: MatchedOp, query: Record<string, string>): string[] {
  const params = (m.op.parameters ?? []).filter((p) => p.in === 'query');
  const errs: string[] = [];
  for (const [k, v] of Object.entries(query)) {
    const p = params.find((x) => x.name === k);
    if (!p) errs.push(`undeclared query param "${k}" on ${m.method.toUpperCase()} ${m.template}`);
    else if (p.schema?.enum && !p.schema.enum.includes(v)) errs.push(`"${k}=${v}" not in enum ${JSON.stringify(p.schema.enum)}`);
    else if (p.schema?.type === 'number' && Number.isNaN(Number(v))) errs.push(`"${k}=${v}" is not a number`);
  }
  for (const p of params) if (p.required && !(p.name in query)) errs.push(`missing required query param "${p.name}"`);
  return errs;
}

export function declaredHeaders(template: string, method: string): string[] {
  const op = spec.paths[template]?.[method] as MatchedOp['op'] | undefined;
  return (op?.parameters ?? []).filter((p) => p.in === 'header').map((p) => p.name.toLowerCase());
}
