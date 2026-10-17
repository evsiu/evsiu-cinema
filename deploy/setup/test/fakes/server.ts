// In-process fake HTTP service. Every request is first validated against the service's OpenAPI document (published
// or derived); invalid requests are answered 400 and recorded. Handlers are registered under the spec's own path
// templates, so a fake cannot implement an endpoint the spec does not have. Responses are validated too.
import { createServer, type Server, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SpecValidator, formToObject } from '../contract/validator.js';

export interface FakeReq {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: IncomingMessage['headers'];
  bodyText: string;
  json: any;
  form: Record<string, string | string[]>;
  params: Record<string, string>;
  cookies: Record<string, string>;
}

export interface FakeRes {
  status?: number;
  json?: unknown;
  text?: string;
  headers?: Record<string, string | string[]>;
}

export type Handler = (req: FakeReq) => FakeRes | Promise<FakeRes>;

export interface CallRecord {
  service: string;
  spec: 'published' | 'derived';
  method: string;
  path: string;
  operation: string | null;
  status: number;
  requestErrors: string[];
  undocumented: string[];
  responseErrors: string[];
}

export class HttpStatus extends Error {
  constructor(public status: number, public body: unknown = { error: 'error' }) {
    super(`HTTP ${status}`);
  }
}

export class FakeServer {
  private routes = new Map<string, Handler>();
  readonly calls: CallRecord[] = [];
  private server: Server | null = null;
  url = '';
  /** auth check run before every handler except the listed operations */
  auth: ((req: FakeReq) => boolean) | null = null;
  public = new Set<string>();

  /** a service documented by more than one document (AltMount: published /api spec + derived /live, /sabnzbd) */
  readonly specs: SpecValidator[];

  constructor(readonly name: string, readonly spec: SpecValidator, extra: SpecValidator[] = []) {
    this.specs = [spec, ...extra];
  }

  on(method: string, template: string, h: Handler): this {
    const key = `${method.toUpperCase()} ${template}`;
    if (!this.specs.some((sp) => sp.ops.some((o) => o.key === key))) throw new Error(`fake ${this.name}: ${key} is not in the spec — fakes may only implement documented operations`);
    this.routes.set(key, h);
    return this;
  }

  async listen(): Promise<string> {
    this.server = createServer((req, res) => {
      this.handle(req, res).catch((e: Error) => {
        this.calls.push({ service: this.name, spec: this.spec.kind, method: req.method ?? '', path: req.url ?? '', operation: null, status: 500, requestErrors: [`fake crashed: ${e.message}`], undocumented: [], responseErrors: [] });
        if (!res.headersSent) res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: e.message }));
      });
    });
    await new Promise<void>((r) => this.server!.listen(0, '127.0.0.1', () => r()));
    this.url = `http://127.0.0.1:${(this.server!.address() as AddressInfo).port}`;
    return this.url;
  }

  async close(): Promise<void> {
    await new Promise<void>((r) => (this.server ? this.server.close(() => r()) : r()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const bodyText = Buffer.concat(chunks).toString('utf8');
    const u = new URL(req.url ?? '/', 'http://x');
    const method = (req.method ?? 'GET').toUpperCase();
    const contentType = String(req.headers['content-type'] ?? '');
    const spec = this.specs.find((sp) => sp.match(method, u.pathname)) ?? this.spec;
    const v = spec.validateRequest({ method, path: u.pathname, query: u.searchParams, contentType, bodyText });
    const rec: CallRecord = { service: spec === this.spec ? this.name : spec.name, spec: spec.kind, method, path: u.pathname, operation: v.operation, status: 0, requestErrors: v.errors, undocumented: v.undocumented, responseErrors: [] };
    this.calls.push(rec);
    const send = (status: number, body: unknown, headers: Record<string, string | string[]> = {}, raw?: string) => {
      rec.status = status;
      const isJson = raw === undefined && body !== undefined;
      const text = raw ?? (body === undefined ? '' : JSON.stringify(body));
      if (rec.operation && status < 300) rec.responseErrors = spec.validateResponse(rec.operation, status, isJson ? 'application/json' : 'text/plain', isJson ? body : undefined);
      res.writeHead(status, { 'content-type': isJson ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8', ...headers });
      res.end(text);
    };
    if (v.errors.length) return send(400, { contractViolation: v.errors });
    const m = spec.match(method, u.pathname)!;
    const handler = this.routes.get(m.op.key);
    if (!handler) return send(501, { error: `fake ${this.name} does not implement ${m.op.key}` });
    const cookies = Object.fromEntries(String(req.headers.cookie ?? '').split(';').map((s) => s.trim()).filter(Boolean).map((s) => [s.slice(0, s.indexOf('=')), s.slice(s.indexOf('=') + 1)]));
    let json: any = undefined;
    if (bodyText && contentType.includes('json')) json = JSON.parse(bodyText);
    const fr: FakeReq = { method, path: u.pathname, query: u.searchParams, headers: req.headers, bodyText, json, form: contentType.includes('urlencoded') ? formToObject(bodyText) : {}, params: m.params, cookies };
    if (this.auth && !this.public.has(m.op.key) && !this.auth(fr)) return send(401, { error: 'unauthorized' });
    try {
      const out = await handler(fr);
      if (out.text !== undefined) return send(out.status ?? spec.successStatus(m.op.key, true), undefined, out.headers, out.text);
      return send(out.status ?? spec.successStatus(m.op.key, out.json !== undefined), out.json, out.headers);
    } catch (e) {
      if (e instanceof HttpStatus) return send(e.status, e.body);
      rec.requestErrors.push(`fake handler error: ${(e as Error).stack?.split('\n').slice(0, 3).join(' ')}`);
      return send(500, { error: (e as Error).message });
    }
  }
}

let nextId = 1;
export function id(): number {
  return nextId++;
}
