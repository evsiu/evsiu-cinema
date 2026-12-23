// Settings > Setup "Usenet indexer": the same thing the installer does (deploy/setup/src/services/prowlarr.ts), so an
// indexer skipped or typed wrong during install can be added later. The indexer is added to Prowlarr from Prowlarr's own
// definition (its schema), never from copied fields; Prowlarr tests the key itself (HTTP 400 with its reason when wrong).
// test() asks Prowlarr to test without saving; add() creates the indexer, or updates the key of the one already there.
// Our answers are plain words, never the upstream body with a value in it.
import type { TestResult } from './tests';

interface Field { name: string; value?: unknown }
interface Resource { id?: number; name?: string; protocol?: string; implementation?: string; enable?: boolean; fields?: Field[]; [k: string]: unknown }

const TIMEOUT = 15_000;
const norm = (s: unknown) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const fieldValue = (r: Resource, name: string) => (r.fields ?? []).find((f) => f.name === name)?.value;
const host = (u: unknown) => {
  try {
    return new URL(String(u)).hostname.replace(/^(www|api)\./, '');
  } catch {
    return '';
  }
};
const withFields = (fields: Field[], set: Record<string, unknown>) => fields.map((f) => (f.name in set ? { ...f, value: set[f.name] } : f));

export interface IndexerWant { name: string; apiKey: string; url?: string }

/** a name (NZBgeek, DrunkenSlug…) or a web address for any other Newznab indexer */
export function indexerWant(name: string, apiKey: string): IndexerWant {
  const n = name.trim();
  return /^https?:\/\//i.test(n) ? { name: n, apiKey, url: n.replace(/\/+$/, '') } : { name: n, apiKey };
}

export function pickDefinition(schema: Resource[], w: { name: string; url?: string }): Resource | undefined {
  const usenet = schema.filter((s) => s.protocol === 'usenet');
  if (w.url) return usenet.find((s) => host(fieldValue(s, 'baseUrl')) === host(w.url)) ?? usenet.find((s) => s.name === 'Generic Newznab' || (s.implementation === 'Newznab' && !fieldValue(s, 'baseUrl')));
  return usenet.find((s) => norm(s.name) === norm(w.name));
}

function sameIndexer(ix: Resource, w: IndexerWant, tpl: Resource | undefined): boolean {
  if (ix.protocol !== undefined && ix.protocol !== 'usenet') return false;
  const at = host(fieldValue(ix, 'baseUrl'));
  if (w.url) return at === host(w.url);
  return norm(ix.name) === norm(w.name) || (!!at && at === host(tpl ? fieldValue(tpl, 'baseUrl') : ''));
}

type Prowlarr = { url: string; key: string };

async function call(f: typeof fetch, p: Prowlarr, method: string, path: string, body?: unknown): Promise<Response> {
  return f(`${p.url.replace(/\/+$/, '')}${path}`, {
    method,
    headers: { 'X-Api-Key': p.key, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
    redirect: 'manual',
    signal: AbortSignal.timeout(TIMEOUT),
  });
}

/** Prowlarr's 400 says why the indexer refused (wrong key, no paid membership): its words, without any value we sent */
async function refused(r: Response, w: IndexerWant): Promise<TestResult> {
  let why = '';
  try {
    const j = (await r.json()) as Array<{ errorMessage?: string }> | { message?: string };
    why = Array.isArray(j) ? j.map((x) => x.errorMessage).filter(Boolean).join('; ') : (j.message ?? '');
  } catch {
    /* not JSON */
  }
  why = why.split(w.apiKey).join('‹key›').slice(0, 160);
  return { ok: false, detail: `The indexer refused the key (a typo, or no paid membership yet)${why ? `: ${why}` : ''}` };
}

/** the definition and the indexer already in Prowlarr, or why not */
async function prepare(f: typeof fetch, p: Prowlarr, w: IndexerWant): Promise<{ tpl: Resource; have?: Resource } | TestResult> {
  let schemaR: Response;
  try {
    schemaR = await call(f, p, 'GET', '/api/v1/indexer/schema');
  } catch {
    return { ok: false, detail: 'Prowlarr not reachable: check the Prowlarr row first' };
  }
  if (schemaR.status === 401) return { ok: false, detail: 'Prowlarr refused its key: check the Prowlarr row first' };
  if (!schemaR.ok) return { ok: false, detail: `Prowlarr answered ${schemaR.status}` };
  const schema = (await schemaR.json().catch(() => [])) as Resource[];
  const tpl = Array.isArray(schema) ? pickDefinition(schema, w) : undefined;
  if (!tpl) {
    const known = (Array.isArray(schema) ? schema : []).filter((s) => s.protocol === 'usenet' && s.name !== 'Generic Newznab').map((s) => s.name).slice(0, 12).join(', ');
    return { ok: false, detail: `Prowlarr has no Usenet indexer called "${w.name.slice(0, 40)}". Use its exact name${known ? ` (${known}…)` : ''} or its web address (https://…)` };
  }
  const list = await call(f, p, 'GET', '/api/v1/indexer').then((r) => (r.ok ? r.json() : [])).catch(() => []);
  const have = (Array.isArray(list) ? (list as Resource[]) : []).find((ix) => sameIndexer(ix, w, tpl));
  return { tpl, have };
}

async function body(f: typeof fetch, p: Prowlarr, w: IndexerWant, tpl: Resource, have?: Resource): Promise<Resource> {
  if (have) return { ...have, enable: true, fields: withFields(have.fields ?? [], { apiKey: w.apiKey }) };
  const profiles = (await call(f, p, 'GET', '/api/v1/appprofile').then((r) => (r.ok ? r.json() : [])).catch(() => [])) as Array<{ id?: number }>;
  const b: Resource = {
    ...tpl,
    name: w.url ? new URL(w.url).hostname : String(tpl.name),
    enable: true,
    appProfileId: (Array.isArray(profiles) && profiles[0]?.id) || 1,
    tags: [],
    fields: withFields(tpl.fields ?? [], { apiKey: w.apiKey, ...(w.url ? { baseUrl: w.url } : {}) }),
  };
  delete b.id;
  delete b.presets;
  return b;
}

/** Prowlarr tests the indexer with this key without saving anything */
export async function testIndexer(f: typeof fetch, p: Prowlarr, w: IndexerWant): Promise<TestResult> {
  const prep = await prepare(f, p, w);
  if ('ok' in prep) return prep;
  try {
    const r = await call(f, p, 'POST', '/api/v1/indexer/test', await body(f, p, w, prep.tpl, prep.have));
    if (r.ok) return { ok: true, detail: `${prep.have?.name ?? prep.tpl.name} works` };
    return r.status === 400 ? refused(r, w) : { ok: false, detail: `Prowlarr answered ${r.status}` };
  } catch {
    return { ok: false, detail: 'Prowlarr not reachable' };
  }
}

/** adds the indexer to Prowlarr (or puts the new key on the one already there); Prowlarr syncs it to Radarr and Sonarr */
export async function addIndexer(f: typeof fetch, p: Prowlarr, w: IndexerWant): Promise<TestResult> {
  const prep = await prepare(f, p, w);
  if ('ok' in prep) return prep;
  try {
    const b = await body(f, p, w, prep.tpl, prep.have);
    const r = prep.have ? await call(f, p, 'PUT', `/api/v1/indexer/${prep.have.id}`, b) : await call(f, p, 'POST', '/api/v1/indexer', b);
    if (r.ok) return { ok: true, detail: prep.have ? `${prep.have.name} updated in Prowlarr` : `${b.name} added to Prowlarr` };
    return r.status === 400 ? refused(r, w) : { ok: false, detail: `Prowlarr answered ${r.status}` };
  } catch {
    return { ok: false, detail: 'Prowlarr not reachable' };
  }
}

/**
 * The Usenet indexers Prowlarr has switched on, by name. Settings › Setup shows the indexer row from this: an indexer is
 * usually added in Prowlarr itself (or by the installer), not typed on the page, so the page's own two boxes say nothing
 * about whether there is one. undefined: Prowlarr not set up or not answering (the page then says so instead of guessing).
 */
export async function prowlarrIndexers(f: typeof fetch, p: Prowlarr): Promise<string[] | undefined> {
  try {
    const r = await f(`${p.url.replace(/\/+$/, '')}/api/v1/indexer`, { headers: { 'X-Api-Key': p.key }, redirect: 'manual', signal: AbortSignal.timeout(5_000) });
    if (!r.ok) {
      await r.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const list = (await r.json().catch(() => null)) as Resource[] | null;
    if (!Array.isArray(list)) return undefined;
    return list.filter((x) => x && x.enable !== false && (x.protocol === undefined || x.protocol === 'usenet')).map((x) => String(x.name ?? 'Indexer').slice(0, 40));
  } catch {
    return undefined;
  }
}

/** the switched-on Usenet indexers and whether Prowlarr has each one paused right now (wrong key, daily limit, site down) */
export async function pausedIndexers(f: typeof fetch, p: Prowlarr): Promise<Array<{ name: string; paused: boolean }> | undefined> {
  const read = async (path: string): Promise<unknown[] | undefined> => {
    try {
      const r = await f(`${p.url.replace(/\/+$/, '')}${path}`, { headers: { 'X-Api-Key': p.key }, redirect: 'manual', signal: AbortSignal.timeout(6_000) });
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const j = (await r.json().catch(() => null)) as unknown;
      return Array.isArray(j) ? j : undefined;
    } catch {
      return undefined;
    }
  };
  const [list, status] = await Promise.all([read('/api/v1/indexer'), read('/api/v1/indexerstatus')]);
  if (!list) return undefined;
  const now = Date.now();
  const off = new Set((status as Array<{ indexerId?: number; disabledTill?: string }> | undefined)?.filter((s) => s?.disabledTill && Date.parse(s.disabledTill) > now).map((s) => s.indexerId));
  return (list as Resource[]).filter((x) => x && x.enable !== false && (x.protocol === undefined || x.protocol === 'usenet')).map((x) => ({ name: String(x.name ?? 'Indexer').slice(0, 40), paused: off.has(x.id as number) }));
}
