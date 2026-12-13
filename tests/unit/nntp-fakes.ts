// Deterministic NNTP fake (plain TCP: the client's `tls: false` mode) + NZB / yEnc builders for the blocklist prober tests.
import net from 'node:net';
import { crc32 } from '../../server/src/usenet/yenc';
import type { NntpConfig } from '../../server/src/usenet/nntp';

export function yencEncode(data: Buffer, o: { name: string; part?: number; total?: number; begin?: number; badCrc?: boolean; badSize?: boolean; noHeader?: boolean; truncate?: boolean }): Buffer {
  const enc: number[] = [];
  let col = 0;
  const lines: Buffer[] = [];
  const flush = () => {
    lines.push(Buffer.from(enc.splice(0)));
    col = 0;
  };
  for (const b of data) {
    let c = (b + 42) & 0xff;
    if (c === 0 || c === 10 || c === 13 || c === 61) {
      enc.push(61);
      c = (c + 64) & 0xff;
    }
    enc.push(c);
    if (++col >= 128) flush();
  }
  if (enc.length) flush();
  const part = o.part ?? 1;
  const total = o.total ?? 1;
  const begin = o.begin ?? 1;
  const crc = ((crc32(data) ^ (o.badCrc ? 1 : 0)) >>> 0).toString(16).padStart(8, '0');
  const head = o.noHeader ? [] : [Buffer.from(`=ybegin part=${part} total=${total} line=128 size=${data.length * total} name=${o.name}`), Buffer.from(`=ypart begin=${begin} end=${begin + data.length - 1}`)];
  const tail = o.truncate ? [] : [Buffer.from(`=yend size=${data.length + (o.badSize ? 1 : 0)} part=${part} pcrc32=${crc}`)];
  return Buffer.concat([...head, ...lines, ...tail].flatMap((l) => [l, Buffer.from('\n')]));
}

export interface SegSpec {
  name: string;
  segments: number;
  par2?: boolean;
}
export interface BuiltNzb {
  xml: string;
  /** message-ids per file name, in segment order */
  ids: Record<string, string[]>;
}
export function buildNzb(tag: string, files: SegSpec[]): BuiltNzb {
  const ids: Record<string, string[]> = {};
  let xml = '<?xml version="1.0" encoding="UTF-8"?>\n<nzb xmlns="http://www.newzbin.com/DTD/2003/nzb">\n';
  for (const f of files) {
    ids[f.name] = [];
    xml += `<file poster="p" date="1" subject="[1/1] - &quot;${f.name}&quot; yEnc (1/${f.segments})"><groups><group>alt.binaries.test</group></groups><segments>`;
    for (let n = 1; n <= f.segments; n++) {
      const id = `${tag}.${f.name.replace(/\W+/g, '_')}.${n}@news.test`;
      ids[f.name].push(id);
      xml += `<segment bytes="${100}" number="${n}">${id.replace(/&/g, '&amp;')}</segment>`;
    }
    xml += '</segments></file>\n';
  }
  return { xml: `${xml}</nzb>`, ids };
}

export class FakeNntp {
  articles = new Map<string, Buffer>();
  user = 'edison';
  pass = 'hunter2-secret';
  /** greetings that fail with 502 (first N connections) */
  greetingFailures = 0;
  /** every greeting is 502 */
  alwaysBusy = false;
  /** refuse (502) beyond this many live connections */
  maxLive = 1000;
  /** destroy the socket on the Nth STAT command seen server-wide, `resets` times */
  resetOnStat = 0;
  resets = 0;
  /** answer this STAT status for ids in this set instead of 223/430 (transient provider trouble) */
  statTrouble = new Set<string>();
  /** never answer BODY/STAT (timeout test) */
  blackhole = false;
  authError: string | null = null;
  live = 0;
  peak = 0;
  connections = 0;
  statCount = 0;
  /** answer each "430 missing" STAT this many ms late (a real provider is slow to say no), answers stay in order per socket */
  missingDelayMs = 0;
  commands: string[] = [];
  private server!: net.Server;
  port = 0;

  publish(built: BuiltNzb, killed: (name: string, idx: number) => boolean = () => false, opts: { corrupt?: (name: string, idx: number) => Parameters<typeof yencEncode>[1] | null; noSignature?: (name: string) => boolean } = {}): void {
    for (const [name, ids] of Object.entries(built.ids)) {
      ids.forEach((id, i) => {
        if (killed(name, i)) return;
        // the first article of an archive volume starts with its signature, as a real upload does (unless the test wants a junk volume)
        const sig = i === 0 && !opts.noSignature?.(name) ? (/\.rar$/i.test(name) ? Buffer.from([0x52, 0x61, 0x72, 0x21, 0x1a, 0x07, 0x00]) : /\.7z(\.0*1)?$/i.test(name) ? Buffer.from([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c]) : null) : null;
        const data = sig ? Buffer.concat([sig, Buffer.from(`${id}:${'x'.repeat(40)}`)]) : Buffer.from(`${id}:${'x'.repeat(40)}`);
        const bad = opts.corrupt?.(name, i);
        this.articles.set(id, yencEncode(data, { name, part: i + 1, total: ids.length, begin: 1, ...bad }));
      });
    }
  }

  async start(): Promise<void> {
    this.server = net.createServer((sock) => {
      this.connections++;
      this.live++;
      this.peak = Math.max(this.peak, this.live);
      sock.on('close', () => this.live--);
      sock.on('error', () => undefined);
      const myIdx = this.connections;
      if (this.alwaysBusy || myIdx <= this.greetingFailures || this.live > this.maxLive) {
        sock.end('502 Too many connections\r\n');
        return;
      }
      sock.write('200 fake ready\r\n');
      let buf = '';
      let authed = !this.user;
      let userSeen = '';
      let chain: Promise<unknown> = Promise.resolve();
      sock.on('data', (d) => {
        buf += d.toString('latin1');
        let i: number;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          this.commands.push(line);
          if (this.blackhole && !/^AUTHINFO/.test(line)) continue;
          const [cmd, arg = ''] = [line.split(' ')[0].toUpperCase(), line.slice(line.indexOf(' ') + 1)];
          if (cmd === 'AUTHINFO') {
            if (this.authError) return void sock.write(`${this.authError}\r\n`);
            if (arg.startsWith('USER ')) {
              userSeen = arg.slice(5);
              sock.write('381 password required\r\n');
            } else if (arg.startsWith('PASS ')) {
              authed = userSeen === this.user && arg.slice(5) === this.pass;
              sock.write(authed ? '281 ok\r\n' : `481 authentication failed for ${userSeen}\r\n`);
            }
            continue;
          }
          if (!authed) {
            sock.write('480 authentication required\r\n');
            continue;
          }
          const id = arg.replace(/^<|>$/g, '');
          if (cmd === 'STAT') {
            this.statCount++;
            if (this.resets < this.resetOnStat && this.statCount % 7 === 0) {
              this.resets++;
              sock.destroy();
              return;
            }
            const reply = this.statTrouble.has(id) ? '400 service temporarily unavailable\r\n' : this.articles.has(id) ? `223 0 <${id}>\r\n` : `430 no such article\r\n`;
            const late = this.missingDelayMs > 0 && reply.startsWith('430') ? this.missingDelayMs : 0;
            chain = chain.then(() => (late ? new Promise((r) => setTimeout(r, late)) : undefined)).then(() => { if (!sock.destroyed) sock.write(reply); });
          } else if (cmd === 'BODY' || cmd === 'HEAD') {
            const a = this.articles.get(id);
            if (!a) sock.write('430 no such article\r\n');
            else {
              const lines = a.toString('latin1').split('\n').slice(0, -1).map((l) => (l.startsWith('.') ? `.${l}` : l));
              sock.write(`222 0 <${id}>\r\n${lines.join('\r\n')}\r\n.\r\n`, 'latin1');
            }
          } else if (cmd === 'QUIT') sock.end('205 bye\r\n');
          else sock.write('500 what\r\n');
        }
      });
    });
    await new Promise<void>((r) => this.server.listen(0, '127.0.0.1', r));
    this.port = (this.server.address() as net.AddressInfo).port;
  }

  async stop(): Promise<void> {
    await new Promise<void>((r) => {
      this.server.close(() => r());
      (this.server as { closeAllConnections?: () => void }).closeAllConnections?.();
    });
  }

  cfg(over: Partial<NntpConfig> = {}): NntpConfig {
    return { host: '127.0.0.1', port: this.port, user: this.user, pass: this.pass, tls: false, maxConns: 6, connectTimeoutMs: 1000, cmdTimeoutMs: 1500, retries: 3, retryBaseMs: 1, ...over };
  }
}
