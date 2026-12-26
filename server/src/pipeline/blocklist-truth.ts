// Backend of scripts/blocklist-truth.mjs: lists EVERY blocklist entry of Sonarr / Radarr, verifies each one against the provider's
// articles with the same prober the server uses, prints a table, and (only with --apply) un-blocklists the ones that are alive.
// Read-only by default. Secrets are read from env / the arr config.xml / AltMount's config.yaml and never printed.
import { readFileSync } from 'node:fs';
import { arrCall } from '../arr/arrhttp';
import type { RadarrMovieDates } from '../../../shared/release-gate';
import { sharedReleaseBook } from '../arr/release-book';
import { classifyEntry, blocklistRetryConfigFromEnv, type BlocklistArr, type BlocklistEntry, type HealNoteStore, type ArticleProber, type ProbeResult } from './blocklist-audit';
import { NntpClient, nntpConfigFromEnv, type NntpConfig } from '../usenet/nntp';
import { NntpArticleProber, probePolicyFromEnv } from '../usenet/nntp-prober';

export interface TruthOpts {
  apply: boolean;
  json: boolean;
  includeManual: boolean;
  only?: RegExp;
  limit?: number;
}

export interface TruthRow {
  app: string;
  entryId: number;
  title: string;
  indexer: string;
  message: string;
  /** `verify`: the cause is settled by the articles; `hard`: a hard fact, never probed */
  action: 'verify' | 'hard';
  why: string;
  verdict: 'alive' | 'dead' | 'unknown' | 'skipped';
  segments?: number;
  missing?: number;
  errors?: number;
  strategy?: string;
  reason: string;
  applied?: string;
}

export interface TruthDeps {
  instances: BlocklistArr[];
  fetchImpl: typeof fetch;
  prober: ArticleProber;
  notes?: HealNoteStore;
  log?: (s: string) => void;
}

async function listAll(fetchImpl: typeof fetch, a: BlocklistArr): Promise<BlocklistEntry[]> {
  const out: BlocklistEntry[] = [];
  for (let page = 1; page <= 100; page++) {
    const r = await arrCall<{ records?: BlocklistEntry[]; totalRecords?: number }>(fetchImpl, a.e, 'GET', '/api/v3/blocklist', { page, pageSize: 100, sortKey: 'date', sortDirection: 'descending' });
    const rows = r.records ?? [];
    out.push(...rows);
    if (rows.length < 100 || out.length >= (r.totalRecords ?? Infinity)) break;
  }
  return out;
}

async function searchAgain(fetchImpl: typeof fetch, a: BlocklistArr, e: BlocklistEntry): Promise<string> {
  if (a.kind === 'radarr') {
    if (!e.movieId) return 'no movie id';
    const m = await arrCall<{ monitored?: boolean; hasFile?: boolean; tmdbId?: number } & RadarrMovieDates>(fetchImpl, a.e, 'GET', `/api/v3/movie/${e.movieId}`);
    if (!m.monitored || m.hasFile) return 'un-blocklisted (title not wanted: no search)';
    if (sharedReleaseBook().film(m.tmdbId, m, Date.now()).unreleased) return 'un-blocklisted (not released yet: no search)';
    await arrCall(fetchImpl, a.e, 'POST', '/api/v3/command', {}, { name: 'MoviesSearch', movieIds: [e.movieId] });
    return 'un-blocklisted + MoviesSearch';
  }
  const want: number[] = [];
  for (const id of (e.episodeIds ?? []).slice(0, 5)) {
    const ep = await arrCall<{ monitored?: boolean; hasFile?: boolean }>(fetchImpl, a.e, 'GET', `/api/v3/episode/${id}`);
    if (ep.monitored && !ep.hasFile) want.push(id);
  }
  if (!want.length) return 'un-blocklisted (episode not wanted: no search)';
  await arrCall(fetchImpl, a.e, 'POST', '/api/v3/command', {}, { name: 'EpisodeSearch', episodeIds: want });
  return 'un-blocklisted + EpisodeSearch';
}

export async function runTruth(deps: TruthDeps, opts: TruthOpts): Promise<TruthRow[]> {
  const cfg = blocklistRetryConfigFromEnv({});
  const rows: TruthRow[] = [];
  for (const a of deps.instances) {
    let entries = await listAll(deps.fetchImpl, a);
    if (opts.only) entries = entries.filter((e) => opts.only!.test(e.sourceTitle ?? ''));
    if (opts.limit) entries = entries.slice(0, opts.limit);
    for (const e of entries) {
      const c = classifyEntry(e, cfg, deps.notes, opts.includeManual);
      const base = { app: a.name, entryId: e.id, title: e.sourceTitle ?? `#${e.id}`, indexer: e.indexer ?? '', message: (e.message ?? '').slice(0, 120), action: c.verify ? ('verify' as const) : ('hard' as const), why: c.why };
      if (!c.verify) {
        rows.push({ ...base, verdict: 'skipped', reason: c.why });
        continue;
      }
      deps.log?.(`probing ${base.title} ...`);
      let p: ProbeResult | null = null;
      try {
        p = await deps.prober.probe(e, a);
      } catch (err) {
        p = null;
        deps.log?.(`probe threw: ${String(err).slice(0, 100)}`);
      }
      const row: TruthRow = p ? { ...base, verdict: p.verdict, segments: p.segments, missing: p.missing, errors: p.errors, strategy: p.strategy, reason: p.reason } : { ...base, verdict: 'unknown', reason: 'probe failed' };
      if (opts.apply && row.verdict === 'alive') {
        try {
          await arrCall(deps.fetchImpl, a.e, 'DELETE', `/api/v3/blocklist/${e.id}`);
          row.applied = await searchAgain(deps.fetchImpl, a, e).catch((err) => `un-blocklisted; search failed: ${String(err).slice(0, 60)}`);
        } catch (err) {
          row.applied = `FAILED: ${String(err).slice(0, 80)}`;
        }
      }
      rows.push(row);
    }
  }
  return rows;
}

export function formatTable(rows: TruthRow[]): string {
  const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const head = ['app', 'title', 'indexer', 'segs', 'missing', 'verdict', 'reason'];
  const body = rows.map((r) => [r.app, cut(r.title, 52), cut(r.indexer, 14), r.segments === undefined ? '-' : String(r.segments), r.missing === undefined ? '-' : String(r.missing), r.verdict + (r.applied ? ' *' : ''), cut(r.applied ?? r.reason, 70)]);
  const w = head.map((h, i) => Math.max(h.length, ...body.map((b) => b[i].length)));
  const line = (cells: string[]) => cells.map((c, i) => c.padEnd(w[i])).join('  ').trimEnd();
  const count = (v: TruthRow['verdict']) => rows.filter((r) => r.verdict === v).length;
  return [line(head), line(w.map((n) => '-'.repeat(n))), ...body.map(line), '', `${rows.length} entries: ${count('alive')} alive, ${count('dead')} dead, ${count('unknown')} unknown, ${count('skipped')} hard facts (not probed)${rows.some((r) => r.applied) ? '; * = applied' : ''}`].join('\n');
}

// ---- config discovery -------------------------------------------------------------------------------------------------
export function parseArrConfigXml(xml: string): { apiKey?: string; port?: number; urlBase?: string } {
  const g = (t: string) => new RegExp(`<${t}>([^<]*)</${t}>`, 'i').exec(xml)?.[1]?.trim();
  const port = Number(g('Port'));
  return { apiKey: g('ApiKey') || undefined, port: Number.isFinite(port) && port > 0 ? port : undefined, urlBase: g('UrlBase') || undefined };
}

/** lenient reader for the first usenet provider in AltMount's config.yaml (no YAML dependency) */
export function parseAltmountYaml(text: string): Partial<NntpConfig> | null {
  const lines = text.split(/\r?\n/);
  const start = lines.findIndex((l) => /^\s*providers\s*:/.test(l));
  if (start < 0) return null;
  const out: Record<string, string> = {};
  for (const l of lines.slice(start + 1)) {
    if (/^\S/.test(l) && !/^\s*-/.test(l)) break; // next top-level key
    const m = /^\s*(?:-\s*)?(host|port|username|user|password|pass|tls|ssl|use_tls)\s*:\s*(.*?)\s*(?:#.*)?$/i.exec(l);
    if (m) {
      const k = m[1].toLowerCase();
      if (!(k in out)) out[k] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  if (!out.host) return null;
  const tlsRaw = out.tls ?? out.ssl ?? out.use_tls;
  return { host: out.host, port: Number(out.port) || undefined, user: out.username ?? out.user ?? '', pass: out.password ?? out.pass ?? '', ...(tlsRaw !== undefined ? { tls: !/^(false|off|no|0)$/i.test(tlsRaw) } : {}) };
}

export function parseArgs(argv: string[]): { opts: TruthOpts; flags: Record<string, string>; help: boolean } {
  const opts: TruthOpts = { apply: false, json: false, includeManual: false };
  const flags: Record<string, string> = {};
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--apply') opts.apply = true;
    else if (a === '--json') opts.json = true;
    else if (a === '--include-manual') opts.includeManual = true;
    else if (a === '-h' || a === '--help') help = true;
    else if (a === '--only') opts.only = new RegExp(argv[++i] ?? '', 'i');
    else if (a === '--limit') opts.limit = Number(argv[++i]);
    else if (a.startsWith('--') && argv[i + 1] !== undefined) flags[a.slice(2)] = argv[++i];
  }
  return { opts, flags, help };
}

export const HELP = `blocklist-truth: which blocklisted releases are really bad?

  node scripts/blocklist-truth.mjs [--apply] [--json] [--include-manual] [--only <regex>] [--limit N]

Read-only by default. For every Sonarr / Radarr blocklist entry whose cause is not a hard fact it fetches the release NZB, STATs every
segment of the main file(s) at the Usenet provider and prints a verdict: alive | dead | unknown. --apply un-blocklists the alive ones and
asks the arr to search again. Hard facts (password, virus, executable, the healer's corruption failures) are listed but never probed;
"Manually marked as failed" rows have no healer note here, so they are skipped unless --include-manual.

Where the keys come from (env wins over files):
  SONARR_URL / SONARR_API_KEY / --sonarr-config <config.xml>   (also RADARR_*, PROWLARR_*)   default URLs: :8989  :7878  :9696
  NNTP_HOST NNTP_PORT NNTP_USER NNTP_PASS NNTP_TLS             or --altmount-config <config.yaml> (first provider)
  NNTP_PROBE_CONNS (6) caps the probe connections; thresholds: BLOCKLIST_DEAD_FRAC (0.01) BLOCKLIST_DEAD_RUN (4)
`;

export interface Resolved {
  instances: BlocklistArr[];
  prowlarr?: { url: string; apiKey: string };
  nntp: NntpConfig;
}

export function resolveConfig(env: NodeJS.ProcessEnv, flags: Record<string, string>, read: (p: string) => string = (p) => readFileSync(p, 'utf8')): Resolved {
  const arr = (name: 'sonarr' | 'radarr' | 'prowlarr', defPort: number): { url: string; apiKey: string } | null => {
    const up = name.toUpperCase();
    let apiKey = env[`${up}_API_KEY`];
    let url = env[`${up}_URL`];
    const cfgPath = flags[`${name}-config`] ?? env[`${up}_CONFIG`];
    if (cfgPath) {
      const c = parseArrConfigXml(read(cfgPath));
      apiKey ??= c.apiKey;
      url ??= `http://127.0.0.1:${c.port ?? defPort}${c.urlBase ? `/${c.urlBase.replace(/^\/|\/$/g, '')}` : ''}`;
    }
    if (!apiKey) return null;
    return { url: (url ?? `http://127.0.0.1:${defPort}`).replace(/\/$/, ''), apiKey };
  };
  const instances: BlocklistArr[] = [];
  const s = arr('sonarr', 8989);
  const r = arr('radarr', 7878);
  if (s) instances.push({ name: 'sonarr', kind: 'sonarr', e: s });
  if (r) instances.push({ name: 'radarr', kind: 'radarr', e: r });
  if (!instances.length) throw new Error('no Sonarr / Radarr API key: set SONARR_API_KEY / RADARR_API_KEY or pass --sonarr-config / --radarr-config');
  let nntp = nntpConfigFromEnv(env);
  const yamlPath = flags['altmount-config'] ?? env.ALTMOUNT_CONFIG;
  if (!nntp && yamlPath) {
    const y = parseAltmountYaml(read(yamlPath));
    if (y?.host) nntp = nntpConfigFromEnv({ ...env, NNTP_HOST: y.host, NNTP_PORT: String(y.port ?? 563), NNTP_USER: y.user ?? '', NNTP_PASS: y.pass ?? '', NNTP_TLS: y.tls === false ? 'off' : 'on' });
  }
  if (!nntp) throw new Error('no NNTP credentials: set NNTP_HOST / NNTP_USER / NNTP_PASS or pass --altmount-config <config.yaml>');
  return { instances, prowlarr: arr('prowlarr', 9696) ?? undefined, nntp };
}

export async function main(argv: string[], env: NodeJS.ProcessEnv = process.env, out: (s: string) => void = (s) => console.log(s), err: (s: string) => void = (s) => console.error(s)): Promise<number> {
  const { opts, flags, help } = parseArgs(argv);
  if (help) {
    out(HELP);
    return 0;
  }
  let cfg: Resolved;
  try {
    cfg = resolveConfig(env, flags);
  } catch (e) {
    err(`blocklist-truth: ${(e as Error).message}`);
    return 2;
  }
  const client = new NntpClient(cfg.nntp);
  const prober = new NntpArticleProber({ src: client, fetchImpl: fetch, prowlarr: cfg.prowlarr, policy: probePolicyFromEnv(env), log: () => undefined });
  try {
    const rows = await runTruth({ instances: cfg.instances, fetchImpl: fetch, prober, log: opts.json ? undefined : (s) => err(s) }, opts);
    out(opts.json ? JSON.stringify(rows, null, 2) : formatTable(rows));
    return 0;
  } catch (e) {
    err(`blocklist-truth failed: ${(e as Error).message}`);
    return 1;
  } finally {
    await client.close();
  }
}
