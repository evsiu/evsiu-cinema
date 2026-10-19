// Radarr / Sonarr requests checked against contracts/radarr-openapi.json and sonarr-openapi.json: the path must be a
// spec path with that method, every query parameter must be declared, and a JSON body must match the request schema.
import Ajv from 'ajv';
import { readFileSync } from 'node:fs';

type Op = { parameters?: { name: string; in: string }[]; requestBody?: { content?: Record<string, { schema?: unknown }> } };
type Spec = { paths: Record<string, Record<string, Op>>; components: { schemas: Record<string, unknown> } };
const load = (f: string) => JSON.parse(readFileSync(new URL(`../../contracts/${f}`, import.meta.url), 'utf8')) as Spec;
export const ARR_SPECS = { radarr: load('radarr-openapi.json'), sonarr: load('sonarr-openapi.json') };

/** OpenAPI 3.0 `nullable` → JSON Schema */
function oas30(x: unknown): unknown {
  if (Array.isArray(x)) return x.map(oas30);
  if (!x || typeof x !== 'object') return x;
  const o: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(x)) if (k !== 'nullable') o[k] = oas30(v);
  if ((x as { nullable?: boolean }).nullable) {
    if (typeof o.type === 'string') o.type = [o.type, 'null'];
    else return { anyOf: [{ type: 'null' }, o] };
  }
  return o;
}

const ajv = new Ajv({ strict: false, allErrors: true, logger: false });
for (const [k, s] of Object.entries(ARR_SPECS)) ajv.addSchema({ $id: `arr-${k}#`, components: oas30(s.components) as object });
const rewrite = (app: string, x: unknown): unknown => JSON.parse(JSON.stringify(x).replace(/"#\/components\//g, `"arr-${app}#/components/`));

/** problems with one request ([] = matches the spec) */
export function checkArrRequest(app: 'radarr' | 'sonarr', method: string, path: string, query: URLSearchParams, body: unknown): string[] {
  const spec = ARR_SPECS[app];
  const m = method.toLowerCase();
  let op: Op | undefined;
  let tpl = '';
  if (spec.paths[path]?.[m]) {
    op = spec.paths[path][m];
    tpl = path;
  } else
    for (const [t, ops] of Object.entries(spec.paths)) {
      if (ops[m] && new RegExp(`^${t.replace(/\{[^}]+\}/g, '[^/]+')}$`).test(path)) {
        op = ops[m];
        tpl = t;
        break;
      }
    }
  if (!op) return [`${app}: ${method} ${path} is not in the spec`];
  const errs: string[] = [];
  const declared = new Set((op.parameters ?? []).filter((p) => p.in === 'query').map((p) => p.name));
  for (const k of new Set(query.keys())) if (!declared.has(k)) errs.push(`${app}: ${method} ${tpl}: undeclared query parameter "${k}"`);
  const schema = op.requestBody?.content?.['application/json']?.schema;
  if (body !== undefined && body !== null && body !== '') {
    if (!schema) errs.push(`${app}: ${method} ${tpl} takes no JSON body`);
    else {
      const v = ajv.compile(rewrite(app, oas30(schema)) as object);
      if (!v(body)) errs.push(`${app}: ${method} ${tpl}: ${ajv.errorsText(v.errors)}`);
    }
  }
  return errs;
}
