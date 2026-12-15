// A small NNTP client for probing Usenet articles (STAT / BODY / HEAD) without ever starving AltMount's own connection pool.
//
// Rules this file enforces:
//   · a HARD connection cap (NNTP_PROBE_CONNS, default 6, clamped 1..32): a probe never opens more sockets than that, however many ids it checks;
//   · three answers only: present | missing | error. `missing` means the provider said 430 / 423 (the article is not there). Everything
//     else — greeting 502 / "too many connections", a socket reset, a timeout, a 4xx/5xx we do not know — is `error` (transient), retried
//     with back-off, and NEVER turned into `missing`;
//   · secrets (user / password) are never logged and never put into an error message (redact());
//   · STAT is pipelined (a window of commands per write) so checking every segment of a release takes seconds, not minutes.
// Config: NNTP_HOST, NNTP_PORT (563), NNTP_USER, NNTP_PASS, NNTP_TLS (on; `off` = plain TCP, for tests / a local relay only),
// NNTP_PROBE_CONNS (6), NNTP_CMD_TIMEOUT_SEC (20), NNTP_RETRIES (3).
import net from 'node:net';
import tls from 'node:tls';
import { envNumber } from '../envparse';

export interface NntpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
  tls: boolean;
  maxConns: number;
  connectTimeoutMs: number;
  cmdTimeoutMs: number;
  /** extra attempts for the ids / commands that ended in a transient error */
  retries: number;
  retryBaseMs: number;
}

export type ArticleState = 'present' | 'missing' | 'error';
export interface StatResult {
  id: string;
  state: ArticleState;
  /** why it is `error` (never contains credentials) */
  detail?: string;
}
export interface FetchResult {
  state: ArticleState;
  data?: Buffer;
  detail?: string;
}

/** null when NNTP_HOST is not set (probing disabled) */
export function nntpConfigFromEnv(env: NodeJS.ProcessEnv = process.env): NntpConfig | null {
  const host = (env.NNTP_HOST ?? '').trim();
  if (!host) return null;
  const tlsOff = ['off', 'false', '0', 'no'].includes((env.NNTP_TLS ?? 'on').toLowerCase());
  return {
    host,
    port: envNumber(env.NNTP_PORT, tlsOff ? 119 : 563),
    user: env.NNTP_USER ?? '',
    pass: env.NNTP_PASS ?? '',
    tls: !tlsOff,
    maxConns: Math.max(1, Math.min(32, Math.floor(envNumber(env.NNTP_PROBE_CONNS, 6)))),
    connectTimeoutMs: 15_000,
    cmdTimeoutMs: envNumber(env.NNTP_CMD_TIMEOUT_SEC, 20) * 1000,
    retries: Math.max(0, Math.floor(envNumber(env.NNTP_RETRIES, 3))),
    retryBaseMs: 750,
  };
}

/** transient = worth another attempt; permanent (bad login, protocol nonsense) = not */
export class NntpError extends Error {
  constructor(message: string, readonly transient: boolean, readonly code?: number) {
    super(message);
    this.name = 'NntpError';
  }
}

/** strips the credentials out of any string before it is logged or returned */
export function redactor(cfg: Pick<NntpConfig, 'user' | 'pass'>): (s: string) => string {
  const secrets = [cfg.pass, cfg.user].filter((s) => s.length >= 3);
  return (s) => {
    let out = s;
    for (const x of secrets) out = out.split(x).join('***');
    return out;
  };
}

/** a message-id is sent on the wire inside <>; anything that could break out of the command line is refused */
export function validMessageId(id: string): boolean {
  return id.length > 0 && id.length <= 400 && !/[\s<>\x00-\x1f\x7f]/.test(id);
}
export const bracket = (id: string): string => `<${id}>`;

// ---------------------------------------------------------------- one connection
class NntpConn {
  dead = false;
  idleSince = Date.now();
  private buf: Buffer = Buffer.alloc(0);
  private wake: (() => void) | null = null;
  private err: Error | null = null;

  private constructor(private sock: net.Socket, private cmdTimeoutMs: number, private redact: (s: string) => string) {
    sock.on('data', (d: Buffer) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, d]) : d;
      this.wake?.();
    });
    const fail = (e: Error) => {
      this.dead = true;
      this.err ??= e;
      this.wake?.();
    };
    sock.on('error', fail);
    sock.on('close', () => fail(new Error('connection closed')));
    sock.on('end', () => fail(new Error('connection closed by server')));
    sock.unref?.();
  }

  static async open(cfg: NntpConfig, redact: (s: string) => string): Promise<NntpConn> {
    const sock = await new Promise<net.Socket>((resolve, reject) => {
      const timer = setTimeout(() => {
        s.destroy();
        reject(new NntpError('connect timeout', true));
      }, cfg.connectTimeoutMs);
      const done = (e?: Error) => {
        clearTimeout(timer);
        if (e) {
          s.destroy();
          reject(new NntpError(redact(`connect failed: ${(e as NodeJS.ErrnoException).code ?? e.message}`), true));
        } else resolve(s);
      };
      const s: net.Socket = cfg.tls ? tls.connect({ host: cfg.host, port: cfg.port, servername: cfg.host }, () => done()) : net.connect({ host: cfg.host, port: cfg.port }, () => done());
      s.once('error', done);
    });
    const c = new NntpConn(sock, cfg.cmdTimeoutMs, redact);
    try {
      const g = await c.status();
      if (g.code !== 200 && g.code !== 201) throw new NntpError(`greeting ${g.code}${/too many|max/i.test(g.text) ? ' (too many connections)' : ''}`, true, g.code);
      if (cfg.user) {
        c.write(`AUTHINFO USER ${cfg.user}\r\n`);
        let a = await c.status();
        if (a.code === 381) {
          c.write(`AUTHINFO PASS ${cfg.pass}\r\n`);
          a = await c.status();
        }
        if (a.code !== 281) {
          // 481 / 482 = the login is wrong: retrying only burns connections. 502 here is the usual "too many connections" (7 Dec 2026: AltMount
          // may hold all 100 of the Newshosting account's connections, so this checker's login is turned away), so it is not called an auth failure.
          const bad = a.code === 481 || a.code === 482;
          throw new NntpError(a.code === 502 ? 'too many connections at login (502): the provider is at its connection limit' : `auth failed (${a.code})`, !bad, a.code);
        }
      }
    } catch (e) {
      c.destroy();
      throw e;
    }
    return c;
  }

  write(s: string): void {
    if (this.dead) throw new NntpError('connection closed', true);
    this.sock.write(s, 'latin1');
  }

  destroy(): void {
    this.dead = true;
    this.sock.destroy();
  }

  private async waitData(): Promise<void> {
    if (this.dead && !this.buf.length) throw new NntpError(this.redact(this.err?.message ?? 'connection closed'), true);
    await new Promise<void>((resolve, reject) => {
      const t = setTimeout(() => {
        this.wake = null;
        reject(new NntpError('command timeout', true));
      }, this.cmdTimeoutMs);
      this.wake = () => {
        clearTimeout(t);
        this.wake = null;
        resolve();
      };
    });
  }

  /** one line without its CRLF (as raw bytes) */
  async line(): Promise<Buffer> {
    for (;;) {
      const i = this.buf.indexOf(0x0a);
      if (i >= 0) {
        let end = i;
        if (end > 0 && this.buf[end - 1] === 0x0d) end--;
        const l = this.buf.subarray(0, end);
        this.buf = this.buf.subarray(i + 1);
        return l;
      }
      await this.waitData();
    }
  }

  async status(): Promise<{ code: number; text: string }> {
    const l = (await this.line()).toString('latin1');
    const code = Number(l.slice(0, 3));
    if (!Number.isInteger(code)) throw new NntpError('protocol error: unparsable status line', true);
    return { code, text: l.slice(4) };
  }

  /** dot-terminated block, dot-unstuffed, lines joined with \n */
  async multiline(maxBytes: number): Promise<Buffer> {
    const parts: Buffer[] = [];
    let size = 0;
    for (;;) {
      const l = await this.line();
      if (l.length === 1 && l[0] === 0x2e) break;
      const out = l.length > 1 && l[0] === 0x2e && l[1] === 0x2e ? l.subarray(1) : l;
      size += out.length + 1;
      if (size > maxBytes) throw new NntpError('article too large', false);
      parts.push(out, Buffer.from('\n'));
    }
    return Buffer.concat(parts);
  }
}

// ---------------------------------------------------------------- pool (the hard cap lives here)
export class NntpPool {
  open = 0;
  /** highest number of sockets that were ever open at once (tests assert it never exceeds the cap) */
  peak = 0;
  private idle: NntpConn[] = [];
  private waiters: (() => void)[] = [];
  private closed = false;

  constructor(private cfg: NntpConfig, private redact: (s: string) => string) {}

  private wakeOne(): void {
    this.waiters.shift()?.();
  }

  async acquire(): Promise<NntpConn> {
    for (;;) {
      if (this.closed) throw new NntpError('pool closed', false);
      const c = this.idle.pop();
      if (c) {
        if (c.dead || Date.now() - c.idleSince > 25_000) {
          c.destroy();
          this.open--;
          continue;
        }
        return c;
      }
      if (this.open < this.cfg.maxConns) {
        this.open++;
        this.peak = Math.max(this.peak, this.open);
        try {
          return await NntpConn.open(this.cfg, this.redact);
        } catch (e) {
          this.open--;
          this.wakeOne();
          throw e;
        }
      }
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }

  release(c: NntpConn, healthy: boolean): void {
    if (!healthy || c.dead || this.closed) {
      c.destroy();
      this.open--;
    } else {
      c.idleSince = Date.now();
      this.idle.push(c);
    }
    this.wakeOne();
  }

  async close(): Promise<void> {
    this.closed = true;
    for (const c of this.idle.splice(0)) {
      try {
        c.write('QUIT\r\n');
      } catch {
        /* already gone */
      }
      c.destroy();
      this.open--;
    }
    for (const w of this.waiters.splice(0)) w();
  }
}

// ---------------------------------------------------------------- client
export interface NntpClientOpts {
  sleep?: (ms: number) => Promise<void>;
  log?: (msg: string, detail?: Record<string, unknown>) => void;
  /** STAT commands per pipelined write */
  window?: number;
}

export interface StatOpts {
  /** epoch ms: ids not answered by then come back as `error: deadline` */
  deadline?: number;
  /**
   * stop as soon as an answer settles the question (triage: one missing article of the main video already means dead). Ids not yet
   * answered come back as `error: stopped`. A provider answers "missing" slowly (~0.7 s each on Newshosting, 10 Dec), so a dead
   * release used to run into the 4.5 s triage cap and come back "unknown" instead of "dead".
   */
  stopWhen?: (r: StatResult) => boolean;
}

const classify = (code: number): ArticleState | 'transient' => (code === 223 || code === 222 || code === 221 ? 'present' : code === 430 || code === 423 ? 'missing' : 'transient');

export class NntpClient {
  readonly pool: NntpPool;
  private redact: (s: string) => string;
  private sleep: (ms: number) => Promise<void>;
  private window: number;

  constructor(readonly cfg: NntpConfig, private o: NntpClientOpts = {}) {
    this.redact = redactor(cfg);
    this.pool = new NntpPool(cfg, this.redact);
    this.sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.window = Math.max(1, o.window ?? 24);
  }

  private log(msg: string, detail?: Record<string, unknown>): void {
    this.o.log?.(msg, detail);
  }

  private backoff(attempt: number): Promise<void> {
    return this.sleep(Math.min(8_000, this.cfg.retryBaseMs * 2 ** attempt));
  }

  /** STAT every id. Pipelined, at most cfg.maxConns sockets, transient failures retried, nothing ever invented as `missing`. */
  async statMany(ids: string[], opts: StatOpts = {}): Promise<StatResult[]> {
    const out: (StatResult | null)[] = ids.map(() => null);
    const lastErr: string[] = ids.map(() => 'not attempted');
    let pending = ids.map((_, i) => i);
    let fatal = false;
    let stopped = false;
    for (let attempt = 0; attempt <= this.cfg.retries && pending.length && !stopped; attempt++) {
      if (attempt > 0) await this.backoff(attempt - 1);
      const queue = pending.slice();
      // spread a small check over every allowed socket (64 ids on 6 sockets = windows of 11, not 3 windows of 24): the provider answers each
      // socket's commands one after another, so fewer per socket = the answer sooner; a big sweep keeps the full window
      const win = Math.min(this.window, Math.max(4, Math.ceil(queue.length / this.cfg.maxConns)));
      const workers = Math.min(this.cfg.maxConns, Math.max(1, Math.ceil(queue.length / win)));
      const work = async (): Promise<void> => {
        let conn: NntpConn | null = null;
        try {
          while (queue.length && !stopped) {
            if (opts.deadline && Date.now() > opts.deadline) return;
            if (!conn) {
              try {
                conn = await this.pool.acquire();
              } catch (e) {
                const msg = this.redact((e as Error).message);
                for (const i of queue) lastErr[i] = msg;
                if (e instanceof NntpError && !e.transient) {
                  fatal = true; // a wrong password: stop asking
                  queue.length = 0;
                }
                return;
              }
            }
            const batch = queue.splice(0, win);
            try {
              const ok: number[] = [];
              for (const i of batch) {
                if (!validMessageId(ids[i])) {
                  out[i] = { id: ids[i], state: 'error', detail: 'invalid message-id' };
                  continue;
                }
                ok.push(i);
              }
              conn.write(ok.map((i) => `STAT ${bracket(ids[i])}\r\n`).join(''));
              let answered = 0;
              for (const i of ok) {
                if (stopped) break;
                const r = await conn.status();
                answered++;
                const k = classify(r.code);
                if (k === 'present' || k === 'missing') {
                  out[i] = { id: ids[i], state: k };
                  if (opts.stopWhen?.(out[i]!)) stopped = true;
                } else lastErr[i] = `status ${r.code}`;
              }
              if (answered < ok.length) {
                // answers still in flight on this socket: it cannot be reused for the next command
                this.pool.release(conn, false);
                conn = null;
              }
            } catch (e) {
              // the socket died / stalled mid-window: whatever was not answered stays pending for the next attempt
              const msg = this.redact((e as Error).message);
              for (const i of batch) if (!out[i]) lastErr[i] = msg;
              if (conn) this.pool.release(conn, false);
              conn = null;
            }
          }
        } finally {
          if (conn) this.pool.release(conn, true);
        }
      };
      await Promise.all(Array.from({ length: workers }, work));
      pending = pending.filter((i) => !out[i]);
      if (fatal) break;
      if (opts.deadline && Date.now() > opts.deadline) break;
    }
    return ids.map((id, i) => out[i] ?? { id, state: 'error', detail: stopped ? 'stopped' : opts.deadline && Date.now() > opts.deadline ? 'deadline' : lastErr[i] });
  }

  private async single(id: string, cmd: 'BODY' | 'HEAD' | 'STAT', maxBytes: number): Promise<FetchResult> {
    if (!validMessageId(id)) return { state: 'error', detail: 'invalid message-id' };
    let detail = 'not attempted';
    for (let attempt = 0; attempt <= this.cfg.retries; attempt++) {
      if (attempt > 0) await this.backoff(attempt - 1);
      let conn: NntpConn | null = null;
      try {
        conn = await this.pool.acquire();
        conn.write(`${cmd} ${bracket(id)}\r\n`);
        const r = await conn.status();
        const k = classify(r.code);
        if (k === 'missing') {
          this.pool.release(conn, true);
          return { state: 'missing' };
        }
        if (k !== 'present') throw new NntpError(`status ${r.code}`, true, r.code);
        const data = cmd === 'STAT' ? undefined : await conn.multiline(maxBytes);
        this.pool.release(conn, true);
        return { state: 'present', ...(data ? { data } : {}) };
      } catch (e) {
        if (conn) this.pool.release(conn, false);
        detail = this.redact((e as Error).message);
        if (e instanceof NntpError && !e.transient) break;
      }
    }
    this.log('nntp: command failed', { cmd, detail });
    return { state: 'error', detail };
  }

  body(id: string, maxBytes = 4 * 1024 * 1024): Promise<FetchResult> {
    return this.single(id, 'BODY', maxBytes);
  }
  head(id: string): Promise<FetchResult> {
    return this.single(id, 'HEAD', 256 * 1024);
  }
  stat(id: string): Promise<FetchResult> {
    return this.single(id, 'STAT', 0);
  }

  /**
   * GROUP then XOVER from..to on one connection (spotnet.ts reads the Spotnet listing group this way). `from`/`to` are clamped to the group's
   * range; with no range given only the group's numbers come back. Overview lines are tab-separated, decoded as UTF-8.
   */
  async overview(group: string, from?: number, to?: number, maxBytes = 32 * 1024 * 1024): Promise<{ low: number; high: number; lines: string[] }> {
    if (!/^[\w.+-]+$/.test(group)) throw new NntpError('invalid group name', false);
    let detail = 'not attempted';
    for (let attempt = 0; attempt <= this.cfg.retries; attempt++) {
      if (attempt > 0) await this.backoff(attempt - 1);
      let conn: NntpConn | null = null;
      try {
        conn = await this.pool.acquire();
        conn.write(`GROUP ${group}\r\n`);
        const g = await conn.status();
        if (g.code !== 211) throw new NntpError(`GROUP ${g.code}`, g.code !== 411, g.code);
        const [, lowS, highS] = g.text.split(/\s+/);
        const low = Number(lowS);
        const high = Number(highS);
        let lines: string[] = [];
        if (from !== undefined && to !== undefined) {
          const a = Math.max(low, Math.floor(from));
          const b = Math.min(high, Math.floor(to));
          if (a <= b) {
            conn.write(`XOVER ${a}-${b}\r\n`);
            const x = await conn.status();
            if (x.code === 224) lines = (await conn.multiline(maxBytes)).toString('utf8').split('\n').filter(Boolean);
            else if (x.code !== 420 && x.code !== 423) throw new NntpError(`XOVER ${x.code}`, true, x.code);
          }
        }
        this.pool.release(conn, true);
        return { low, high, lines };
      } catch (e) {
        if (conn) this.pool.release(conn, false);
        detail = this.redact((e as Error).message);
        if (e instanceof NntpError && !e.transient) break;
      }
    }
    throw new NntpError(detail, true);
  }

  /**
   * Cheap provider precheck: log in (a pooled connection) and STAT a message-id that cannot exist. Any answer from the server
   * (223 or 430) means the provider is reachable and the login works; only connect / auth / protocol errors are `ok: false`.
   * Costs no indexer request: the prober runs it BEFORE it fetches an NZB.
   */
  async ping(): Promise<{ ok: boolean; detail?: string }> {
    const r = await this.single('evsiu-precheck.invalid@probe.invalid', 'STAT', 0);
    return r.state === 'error' ? { ok: false, detail: r.detail } : { ok: true };
  }

  close(): Promise<void> {
    return this.pool.close();
  }
}

/** the slice of the client the prober needs (tests may fake it) */
export interface ArticleSource {
  statMany(ids: string[], opts?: StatOpts): Promise<StatResult[]>;
  body(id: string): Promise<FetchResult>;
  /** provider reachable and the login accepted (optional: a fake without it is assumed reachable) */
  ping?(): Promise<{ ok: boolean; detail?: string }>;
}
