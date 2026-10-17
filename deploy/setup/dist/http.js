// Minimal HTTP client on Node 22's fetch: JSON / urlencoded bodies, a per-client cookie jar, auth headers,
// bounded retries while a service is still starting. No request or response body is ever logged.
export class HttpError extends Error {
    service;
    method;
    path;
    status;
    bodyText;
    constructor(service, method, path, status, bodyText) {
        // the body is not included: error pages can echo request data
        super(`${service}: ${method} ${path} → HTTP ${status}`);
        this.service = service;
        this.method = method;
        this.path = path;
        this.status = status;
        this.bodyText = bodyText;
    }
}
export function buildQuery(q) {
    if (!q)
        return '';
    const p = new URLSearchParams();
    for (const [k, v] of Object.entries(q)) {
        if (v === undefined)
            continue;
        if (Array.isArray(v))
            for (const item of v)
                p.append(k, String(item));
        else
            p.append(k, String(v));
    }
    const s = p.toString();
    return s ? `?${s}` : '';
}
export class Client {
    service;
    baseUrl;
    headers;
    cookies = new Map();
    timeoutMs;
    retries;
    retryDelayMs;
    constructor(o) {
        this.service = o.service;
        this.baseUrl = o.baseUrl.replace(/\/+$/, '');
        this.headers = { ...(o.headers ?? {}) };
        this.timeoutMs = o.timeoutMs ?? Number(process.env.EVSIU_HTTP_TIMEOUT_MS ?? 30_000);
        this.retries = o.retries ?? Number(process.env.EVSIU_HTTP_RETRIES ?? 3);
        this.retryDelayMs = o.retryDelayMs ?? Number(process.env.EVSIU_HTTP_RETRY_DELAY_MS ?? 2_000);
    }
    async request(method, path, opts = {}) {
        const url = this.baseUrl + path + buildQuery(opts.query);
        const headers = { Accept: 'application/json', ...this.headers, ...(opts.headers ?? {}) };
        let body;
        if (opts.json !== undefined) {
            headers['Content-Type'] = 'application/json';
            body = JSON.stringify(opts.json);
        }
        else if (opts.form) {
            headers['Content-Type'] = 'application/x-www-form-urlencoded';
            const p = new URLSearchParams();
            for (const [k, v] of Object.entries(opts.form)) {
                if (Array.isArray(v))
                    for (const item of v)
                        p.append(k, item);
                else
                    p.append(k, v);
            }
            body = p.toString();
        }
        if (this.cookies.size)
            headers['Cookie'] = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
        let lastErr;
        for (let attempt = 0; attempt <= this.retries; attempt++) {
            try {
                const res = await fetch(url, { method, headers, body, signal: AbortSignal.timeout(this.timeoutMs), redirect: 'manual' });
                for (const c of res.headers.getSetCookie?.() ?? []) {
                    const [pair] = c.split(';');
                    const eq = pair.indexOf('=');
                    if (eq > 0)
                        this.cookies.set(pair.slice(0, eq).trim(), pair.slice(eq + 1).trim());
                }
                const text = await res.text();
                let parsed = text;
                if (text && (res.headers.get('content-type') ?? '').includes('json')) {
                    try {
                        parsed = JSON.parse(text);
                    }
                    catch {
                        parsed = text;
                    }
                }
                else if (text && /^[[{]/.test(text.trim())) {
                    try {
                        parsed = JSON.parse(text);
                    }
                    catch {
                        parsed = text;
                    }
                }
                const ok = (res.status >= 200 && res.status < 300) || (opts.okStatuses ?? []).includes(res.status);
                // 502/503: a container that is up but still starting (or a proxy in front of it)
                if (!ok && (res.status === 502 || res.status === 503) && attempt < this.retries) {
                    await sleep(this.retryDelayMs);
                    continue;
                }
                if (!ok)
                    throw new HttpError(this.service, method, path, res.status, text);
                return { status: res.status, headers: res.headers, body: parsed, text };
            }
            catch (e) {
                if (e instanceof HttpError)
                    throw e;
                lastErr = e;
                if (attempt < this.retries)
                    await sleep(this.retryDelayMs);
            }
        }
        throw new Error(`${this.service}: ${method} ${path} failed: ${lastErr?.message ?? lastErr}`);
    }
    get(path, opts) {
        return this.request('GET', path, opts);
    }
    post(path, opts) {
        return this.request('POST', path, opts);
    }
    put(path, opts) {
        return this.request('PUT', path, opts);
    }
    patch(path, opts) {
        return this.request('PATCH', path, opts);
    }
    delete(path, opts) {
        return this.request('DELETE', path, opts);
    }
}
export function sleep(ms) {
    return new Promise((r) => setTimeout(r, ms));
}
