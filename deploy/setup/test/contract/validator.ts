// Request/response validation against an OpenAPI 3.0 document: path template + method must exist, path and query
// parameters must be declared and match their schemas, the body must match the declared media type and schema.
// Also reports "undocumented properties" (sent, accepted by the schema, but not listed in it) separately.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import type { ValidateFunction, ErrorObject } from 'ajv';
import YAML from 'yaml';

const require = createRequire(import.meta.url);
const Ajv = require('ajv') as typeof import('ajv').default;
const addFormats = require('ajv-formats') as typeof import('ajv-formats').default;

type Json = Record<string, unknown>;
const METHODS = ['get', 'put', 'post', 'delete', 'patch', 'head', 'options'];

export interface Operation {
  key: string; // "POST /api/v3/tag"
  method: string;
  template: string;
  regex: RegExp;
  paramNames: string[];
  pointer: string; // JSON pointer of the operation object
  op: Json;
  pathItem: Json;
}

export interface RequestInput {
  method: string;
  path: string;
  query: URLSearchParams;
  contentType: string;
  bodyText: string;
}

export interface RequestResult {
  operation: string | null;
  errors: string[];
  undocumented: string[];
}

function esc(seg: string): string {
  return encodeURIComponent(seg.replace(/~/g, '~0').replace(/\//g, '~1'));
}

function fmtErrors(where: string, errs: ErrorObject[] | null | undefined): string[] {
  return (errs ?? []).slice(0, 8).map((e) => `${where}${e.instancePath || ''} ${e.message ?? ''}${e.params && 'additionalProperty' in e.params ? ` (${String((e.params as Json).additionalProperty)})` : ''}${e.params && 'allowedValues' in e.params ? ` ${JSON.stringify((e.params as Json).allowedValues)}` : ''}`.trim());
}

export function formToObject(text: string): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [k, v] of new URLSearchParams(text)) {
    const cur = out[k];
    if (cur === undefined) out[k] = v;
    else out[k] = Array.isArray(cur) ? [...cur, v] : [cur, v];
  }
  return out;
}

/** OAS 3.0 "nullable" without "type" (Servarr's Field.value, Jellyfin's allOf+nullable) → JSON Schema Ajv understands */
export function normaliseNullable(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(normaliseNullable);
  if (!node || typeof node !== 'object') return node;
  const out: Json = {};
  for (const [k, v] of Object.entries(node as Json)) out[k] = normaliseNullable(v);
  if (out.nullable === true && out.type === undefined) {
    delete out.nullable;
    if (out.$ref || out.allOf || out.oneOf || out.anyOf) {
      const { description, ...rest } = out;
      return { ...(description ? { description } : {}), anyOf: [{ type: 'null' }, rest] };
    }
  }
  return out;
}

export class SpecValidator {
  readonly ops: Operation[] = [];
  private ajv: import('ajv').default;
  private ajvCoerce: import('ajv').default;
  private cache = new Map<string, ValidateFunction>();
  readonly id: string;
  readonly doc: Json;

  constructor(
    readonly name: string,
    rawDoc: Json,
    readonly kind: 'published' | 'derived',
    readonly source: string,
  ) {
    this.doc = normaliseNullable(rawDoc) as Json;
    const doc = this.doc;
    this.id = `spec-${name}`;
    const mk = (coerce: boolean) => {
      const a = new Ajv({ strict: false, allErrors: true, coerceTypes: coerce ? 'array' : false, validateFormats: true });
      addFormats(a);
      for (const f of ['int32', 'int64', 'float', 'double', 'byte', 'binary', 'password', 'uri-reference']) a.addFormat(f, true);
      a.addSchema(doc, this.id);
      return a;
    };
    this.ajv = mk(false);
    this.ajvCoerce = mk(true);
    const paths = (doc.paths ?? {}) as Record<string, Json>;
    for (const [template, item] of Object.entries(paths)) {
      const paramNames: string[] = [];
      const re = template.replace(/[.*+?^$()|[\]\\]/g, '\\$&').replace(/\{([^}]+)\}/g, (_m, n: string) => {
        paramNames.push(n);
        return '([^/]+)';
      });
      for (const m of METHODS) {
        if (!item[m]) continue;
        this.ops.push({ key: `${m.toUpperCase()} ${template}`, method: m.toUpperCase(), template, regex: new RegExp(`^${re}$`), paramNames, pointer: `#/paths/${esc(template)}/${m}`, op: item[m] as Json, pathItem: item });
      }
    }
    // literal templates win over parameterised ones ("/downloadclient/schema" before "/downloadclient/{id}")
    this.ops.sort((a, b) => a.paramNames.length - b.paramNames.length || b.template.length - a.template.length);
  }

  static load(name: string, file: string, kind: 'published' | 'derived'): SpecValidator {
    const text = readFileSync(file, 'utf8');
    const doc = (file.endsWith('.yml') || file.endsWith('.yaml') ? YAML.parse(text) : JSON.parse(text)) as Json;
    const src = String(((doc.info as Json) ?? {})['x-derived-from'] ?? file);
    return new SpecValidator(name, doc, kind, src);
  }

  /** the base path a published spec is mounted at (Seerr's document uses /api/v1 as its server url) */
  basePath(): string {
    const servers = (this.doc.servers as { url: string; variables?: Record<string, { default?: string }> }[] | undefined) ?? [];
    for (const s of servers) {
      try {
        const url = s.url.replace(/\{([^}]+)\}/g, (_m, n: string) => s.variables?.[n]?.default ?? 'x');
        const u = new URL(url, 'http://localhost');
        if (u.pathname && u.pathname !== '/') return u.pathname.replace(/\/+$/, '');
      } catch {
        /* ignore */
      }
    }
    return '';
  }

  match(method: string, path: string): { op: Operation; params: Record<string, string> } | null {
    const base = this.basePath();
    const p = base && path.startsWith(base) ? path.slice(base.length) || '/' : path;
    for (const op of this.ops) {
      if (op.method !== method.toUpperCase()) continue;
      const m = op.regex.exec(p);
      if (!m) continue;
      const params: Record<string, string> = {};
      op.paramNames.forEach((n, i) => (params[n] = decodeURIComponent(m[i + 1]!)));
      return { op, params };
    }
    return null;
  }

  private compile(pointer: string, coerce = false): ValidateFunction {
    const k = `${coerce ? 'c' : 'n'}:${pointer}`;
    let v = this.cache.get(k);
    if (!v) {
      v = (coerce ? this.ajvCoerce : this.ajv).compile({ $ref: `${this.id}${pointer}` });
      this.cache.set(k, v);
    }
    return v;
  }

  private resolve(pointer: string): { schema: Json | undefined; pointer: string } {
    let ptr = pointer;
    for (let i = 0; i < 20; i++) {
      const parts = ptr.replace(/^#\//, '').split('/').map((s) => decodeURIComponent(s).replace(/~1/g, '/').replace(/~0/g, '~'));
      let cur: unknown = this.doc;
      for (const part of parts) cur = cur && typeof cur === 'object' ? (cur as Json)[part] : undefined;
      const s = cur as Json | undefined;
      if (s && typeof s.$ref === 'string' && (s.$ref as string).startsWith('#/')) {
        ptr = (s.$ref as string).split('/').map((x, j) => (j === 0 ? x : encodeURIComponent(x))).join('/');
        continue;
      }
      return { schema: s, pointer: ptr };
    }
    return { schema: undefined, pointer: ptr };
  }

  /** parameters with the JSON pointer of their schema (so $refs inside resolve against the document) */
  private params(op: Operation): (Json & { schemaPointer: string })[] {
    const out: (Json & { schemaPointer: string })[] = [];
    const add = (list: Json[] | undefined, base: string) =>
      (list ?? []).forEach((p, i) => {
        const r = p.$ref ? this.resolve(String(p.$ref)) : { schema: p, pointer: `${base}/parameters/${i}` };
        out.push({ ...(r.schema as Json), schemaPointer: `${r.pointer}/schema` });
      });
    add(op.pathItem.parameters as Json[] | undefined, op.pointer.replace(/\/[a-z]+$/, ''));
    add(op.op.parameters as Json[] | undefined, op.pointer);
    return out;
  }

  private checkParam(p: Json & { schemaPointer: string }, value: unknown, where: string, errors: string[]): void {
    const key = `param:${p.schemaPointer}`;
    let v = this.cache.get(key);
    if (!v) {
      v = this.ajvCoerce.compile({ type: 'object', properties: { v: { $ref: `${this.id}${p.schemaPointer}` } } });
      this.cache.set(key, v);
    }
    if (!v!({ v: value })) errors.push(...fmtErrors(where, v!.errors));
  }

  /** properties present in value but not declared by the schema (where the schema declares properties) */
  undocumented(value: unknown, pointer: string, path = ''): string[] {
    const { schema, pointer: ptr } = this.resolve(pointer);
    if (!schema || value === null || typeof value !== 'object') return [];
    if (Array.isArray(value)) {
      if (!schema.items) return [];
      return value.flatMap((v, i) => (i === 0 ? this.undocumented(v, `${ptr}/items`, `${path}[]`) : []));
    }
    const declared = new Map<string, string>();
    const collect = (p: string) => {
      const r = this.resolve(p);
      const props = (r.schema?.properties ?? {}) as Json;
      for (const k of Object.keys(props)) declared.set(k, `${r.pointer}/properties/${esc(k)}`);
      ((r.schema?.allOf as Json[]) ?? []).forEach((_s, i) => collect(`${r.pointer}/allOf/${i}`));
    };
    collect(ptr);
    const hasPattern = !!schema.patternProperties || (schema.additionalProperties !== undefined && schema.additionalProperties !== false);
    if (!declared.size) return [];
    const out: string[] = [];
    for (const [k, v] of Object.entries(value as Json)) {
      const sub = declared.get(k);
      if (!sub) {
        if (!hasPattern) out.push(path ? `${path}.${k}` : k);
        continue;
      }
      out.push(...this.undocumented(v, sub, path ? `${path}.${k}` : k));
    }
    return out;
  }

  private jsonContent(value: Json, schemaPointer: string, where: string, errors: string[]): void {
    const { schema, pointer } = this.resolve(schemaPointer);
    const props = (schema?.properties ?? {}) as Json;
    for (const [k, s] of Object.entries(props)) {
      const sj = s as Json;
      if (!sj['x-json-content'] || typeof value[k] !== 'string') continue;
      let parsed: unknown;
      try {
        parsed = JSON.parse(value[k] as string);
      } catch {
        errors.push(`${where}.${k} is not valid JSON`);
        continue;
      }
      const v = this.compile(`${pointer}/properties/${esc(k)}/x-json-content`);
      if (!v(parsed)) errors.push(...fmtErrors(`${where}.${k}(json)`, v.errors));
    }
  }

  validateRequest(req: RequestInput): RequestResult {
    const res: RequestResult = { operation: null, errors: [], undocumented: [] };
    const m = this.match(req.method, req.path);
    if (!m) {
      res.errors.push(`no operation ${req.method} ${req.path} in ${this.name} spec`);
      return res;
    }
    res.operation = m.op.key;
    const params = this.params(m.op);
    // path parameters
    for (const p of params.filter((x) => x.in === 'path')) this.checkParam(p, m.params[String(p.name)], `path.${String(p.name)}`, res.errors);
    // query parameters
    const qDecl = new Map(params.filter((x) => x.in === 'query').map((p) => [String(p.name), p]));
    const seen = new Set<string>();
    for (const k of req.query.keys()) {
      if (seen.has(k)) continue;
      seen.add(k);
      const p = qDecl.get(k);
      if (!p) {
        res.errors.push(`query.${k} is not a documented parameter`);
        continue;
      }
      const all = req.query.getAll(k);
      const schema = (this.resolve(p.schemaPointer).schema ?? {}) as Json;
      this.checkParam(p, schema.type === 'array' ? all : all[0], `query.${k}`, res.errors);
    }
    for (const [k, p] of qDecl) if (p.required && !req.query.has(k)) res.errors.push(`query.${k} is required`);

    // body
    const rbRaw = m.op.op.requestBody as Json | undefined;
    const rb = rbRaw?.$ref ? (this.resolve(String(rbRaw.$ref)).schema as Json) : rbRaw;
    const hasBody = req.bodyText.length > 0;
    if (!rb) {
      if (hasBody && req.bodyText.trim() !== '{}') res.errors.push('request has a body but the operation declares none');
      return res;
    }
    if (!hasBody) {
      if (rb.required) res.errors.push('request body is required');
      return res;
    }
    const content = (rb.content ?? {}) as Record<string, Json>;
    const ct = req.contentType.split(';')[0]!.trim().toLowerCase();
    const mediaKey = Object.keys(content).find((k) => k.toLowerCase() === ct) ?? (ct === 'application/json' ? Object.keys(content).find((k) => /json/.test(k)) : undefined);
    if (!mediaKey) {
      res.errors.push(`content-type ${ct} not accepted (spec: ${Object.keys(content).join(', ')})`);
      return res;
    }
    const pointer = `${this.resolve(m.op.pointer).pointer}/requestBody/content/${esc(mediaKey)}/schema`;
    if (ct === 'application/x-www-form-urlencoded') {
      const obj = formToObject(req.bodyText);
      const v = this.compile(pointer, true);
      const copy = structuredClone(obj);
      if (!v(copy)) res.errors.push(...fmtErrors('form', v.errors));
      this.jsonContent(obj, pointer, 'form', res.errors);
      res.undocumented.push(...this.undocumented(obj, pointer));
      return res;
    }
    let body: unknown;
    try {
      body = JSON.parse(req.bodyText);
    } catch {
      res.errors.push('body is not valid JSON');
      return res;
    }
    const v = this.compile(pointer);
    if (!v(body)) res.errors.push(...fmtErrors('body', v.errors));
    if (body && typeof body === 'object' && !Array.isArray(body)) this.jsonContent(body as Json, pointer, 'body', res.errors);
    res.undocumented.push(...this.undocumented(body, pointer));
    return res;
  }

  /** the documented success status of an operation (prefers one with a body when the handler returns one) */
  successStatus(operationKey: string, withBody: boolean): number {
    const op = this.ops.find((o) => o.key === operationKey);
    const codes = Object.keys(((op?.op.responses ?? {}) as Json)).filter((c) => /^2\d\d$/.test(c)).map(Number).sort();
    if (!codes.length) return withBody ? 200 : 204;
    const responses = (op!.op.responses ?? {}) as Record<string, Json>;
    const pick = codes.find((c) => (withBody ? !!responses[String(c)]!.content : !responses[String(c)]!.content));
    return pick ?? codes[0]!;
  }

  validateResponse(operationKey: string, status: number, contentType: string, body: unknown): string[] {
    const op = this.ops.find((o) => o.key === operationKey);
    if (!op) return [`unknown operation ${operationKey}`];
    const responses = (op.op.responses ?? {}) as Record<string, Json>;
    const r = responses[String(status)] ?? responses[`${String(status)[0]}XX`] ?? responses.default;
    if (!r) return status >= 400 ? [] : [`status ${status} not documented for ${operationKey}`];
    const content = (r.content ?? {}) as Record<string, Json>;
    if (!Object.keys(content).length || body === undefined || body === '') return [];
    const key = Object.keys(content).find((k) => /json/.test(k) && (k === contentType || contentType.includes('json')));
    if (!key) return [];
    const pointer = `${op.pointer}/responses/${status}/content/${esc(key)}/schema`;
    if (!responses[String(status)]) return [];
    // "string/binary" for a JSON media type = the generator could not type it (Jellyfin's /System/Configuration/{key})
    const rs = this.resolve(pointer).schema;
    if (rs && rs.type === 'string' && rs.format === 'binary') return [];
    const v = this.compile(pointer);
    return v(body) ? [] : fmtErrors(`response ${status}`, v.errors);
  }
}
