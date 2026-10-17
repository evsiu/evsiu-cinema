// Minimal HTTP client on Node 22's fetch: JSON / urlencoded bodies, a per-client cookie jar, auth headers,
// bounded retries while a service is still starting. No request or response body is ever logged.

export type Query = Record<string, string | number | boolean | (string | number)[] | undefined>;

export interface RequestOptions {
  query?: Query;
  json?: unknown;
  form?: Record<string, string | string[]>;
  headers?: Record<string, string>;
  /** treat these statuses as success instead of throwing */
  okStatuses?: number[];
}

export interface Response<T = unknown> {
  status: number;
  headers: Headers;
  body: T;
  text: string;
}

export class HttpError extends Error {
  constructor(
    public service: string,
    public method: string,
    public path: string,
    public status: number,
    public bodyText: string,
  ) {
    // the body is not included: error pages can echo request data
    super(`${service}: ${method} ${path} → HTTP ${status}`);
  }
}

export interface ClientOptions {
  service: string;
  baseUrl: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
  retries?: number;
  retryDelayMs?: number;
}

export function buildQuery(q: Query | undefined): string {
  if (!q) return '';
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(q)) {
    if (v === undefined) continue;
    if (Array.isArray(v)) for (const item of v) p.append(k, String(item));
    else p.append(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

export class Client {
  readonly service: string;
  baseUrl: string;
  headers: Record<string, string>;
  cookies = new Map<string, string>();
  private timeoutMs: number;
  private retries: number;
  private retryDelayMs: number;

  constructor(o: ClientOptions) {
    this.service = o.service;
    this.baseUrl = o.baseUrl.replace(/\/+$/, '');
    this.headers = { ...(o.headers ?? {}) };
    this.timeoutMs = o.timeoutMs ?? Number(process.env.EVSIU_HTTP_TIMEOUT_MS ?? 30_000);
    this.retries = o.retries ?? Number(process.env.EVSIU_HTTP_RETRIES ?? 3);
    this.retryDelayMs = o.retryDelayMs ?? Number(process.env.EVSIU_HTTP_RETRY_DELAY_MS ?? 2_000);
  }

  async request<T = unknown>(method: string, path: string, opts: RequestOptions = {}): Promise<Response<T>> {
    const url = this.baseUrl + path + buildQuery(opts.query);
    const headers: Record<string, string> = { Accept: 'application/json', ...this.headers, ...(opts.headers ?? {}) };
    let body: string | undefined;
    if (opts.json !== undefined) {
      headers['Content-Type'] = 'application/json';
      body = JSON.stringify(opts.json);
    } else if (opts.form) {
      headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries(opts.form)) {
        if (Array.isArray(v)) for (const item of v) p.append(k, item);
        else p.append(k, v);
      }
      body = p.toString();
    }
    if (this.cookies.size) headers['Cookie'] = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');

    let lastErr: unknown;
    for (let attempt = 0; attempt <= this.retries; attempt++) {
      try {
        const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'manual' });
        for (const c of res.headers.getSetCookie?.() ?? []) {
          const [pair] = c.split(';');
          const eq = pair!.indexOf('=');
          if (eq > 0) this.cookies.set(pair!.slice(0, eq).trim(), pair!.slice(eq + 1).trim());
        }
        const text = await res.text();
        let parsed: unknown = text;
        if (text && (res.headers.get('content-type') ?? '').includes('json')) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text;
          }
        } else if (text && /^[[{]/.test(text.trim())) {
          try {
            parsed = JSON.parse(text);
          } catch {
            parsed = text;
          }
        }
        const ok = (res.status >= 200 && res.status < 300) || (opts.okStatuses ?? []).includes(res.status);
        // 502/503: a container that is up but still starting (or a proxy in front of it)
        if (!ok && (res.status === 502 || res.status === 503) && attempt < this.retries) {
          await sleep(this.retryDelayMs);
          continue;
        }
        if (!ok) throw new HttpError(this.service, method, path, res.status, text);
        return { status: res.status, headers: res.headers, body: parsed as T, text };
      } catch (e) {
        if (e instanceof HttpError) throw e;
        lastErr = e;
        if (attempt < this.retries) await sleep(this.retryDelayMs);
      }
    }
    throw new Error(`${this.service}: ${method} ${path} failed: ${(lastErr as Error)?.message ?? lastErr}`);
  }

  get<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>('GET', path, opts);
  }
  post<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>('POST', path, opts);
  }
  put<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>('PUT', path, opts);
  }
  patch<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>('PATCH', path, opts);
  }
  delete<T = unknown>(path: string, opts?: RequestOptions) {
    return this.request<T>('DELETE', path, opts);
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
