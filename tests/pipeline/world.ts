// A fake world for the pipeline tests (no live NAS): Sonarr / Radarr (fetch router with the behaviour that matters: interactive search,
// grab, push, queue, history, commands), a Prowlarr/indexer that serves NZBs and per-indexer searches, a real TCP NNTP fake and
// a small AltMount model. Everything is deterministic; latencies are injected per route.
import { FakeNntp, buildNzb, type BuiltNzb, type SegSpec } from '../unit/nntp-fakes';
import { ReleaseTriage, triageConfigFromEnv, type TriageConfig } from '../../server/src/pipeline/release-triage';
import { SharedIndexerBudget } from '../../server/src/pipeline/indexer-budget';
import { NntpClient } from '../../server/src/usenet/nntp';

export const SONARR = { url: 'http://sonarr:8989', apiKey: 'SONARR-KEY' };
export const RADARR = { url: 'http://radarr:7878', apiKey: 'RADARR-KEY' };
export const PROWLARR = { url: 'http://prowlarr:9696', apiKey: 'PROWLARR-KEY' };

export interface ReleaseSpec {
  title: string;
  guid?: string;
  indexerId?: number;
  indexer?: string;
  size?: number;
  group?: string;
  approved?: boolean;
  rejected?: boolean;
  protocol?: string;
  fullSeason?: boolean;
  ageHours?: number;
  /** NZB layout; default one 8-segment mkv + one par2 */
  files?: SegSpec[];
  /** articles that were taken down: (file, index) */
  killed?: (name: string, idx: number) => boolean;
  /** the NZB download itself fails (HTTP status) */
  nzbStatus?: number;
  nzbDelayMs?: number;
  /** subject says N parts but the NZB lists fewer */
  declaredParts?: number;
  /** do not publish any article */
  allDead?: boolean;
  /** the first article of these archive volumes carries no RAR / 7z signature (a junk upload under an archive name) */
  junkVolumes?: (name: string) => boolean;
  qualityWeight?: number;
  /** the source the arr parsed (Radarr: "TELESYNC", "WEBDL-1080p") */
  quality?: { quality?: { name?: string } };
  /** soft/hard rejection texts */
  rejections?: string[];
  /** the arr's custom formats on this release (names only matter) */
  customFormats?: { id: number; name: string }[];
  /** the release only turns up for a NAME query containing this text (not for an ID query) and is NOT in the arr's own list */
  nameOnly?: string;
  /** in no indexer search, only in the arr list */
  arrOnly?: boolean;
}

export interface Release extends Required<Pick<ReleaseSpec, 'title' | 'guid' | 'indexerId'>> {
  spec: ReleaseSpec;
  built: BuiltNzb;
  xml: string;
  dl: string;
}

export interface Call {
  at: number;
  method: string;
  path: string;
  query: string;
  body?: unknown;
  host: string;
}

export class World {
  nntp = new FakeNntp();
  releases = new Map<string, Release>();
  /** the interactive list per item id, in the arr's own ranking */
  lists = new Map<number, string[]>();
  calls: Call[] = [];
  grabbed: { guid: string; via: 'release' | 'push'; at: number; itemId?: number }[] = [];
  blocklist: { sourceTitle: string; episodeIds?: number[]; movieId?: number; message?: string; date?: string }[] = [];
  history: Record<string, unknown>[] = [];
  /** what the fake Radarr says about a film (dates); one not listed here has none, so it counts as out */
  movies = new Map<number, Record<string, unknown>>();
  /** route knobs */
  searchDelayMs = 0;
  searchFails = false;
  pushRejects = new Set<string>();
  postReleaseFails = false;
  nzbFetches = 0;
  /** Prowlarr's indexers: per-indexer latency / status; their rows are the releases added with that indexerId */
  indexers = new Map<number, { name: string; delayMs: number; status: number; protocol?: string }>();
  /** how the fake arr fetches a BFF-served NZB (set by a test that wires the hand-off) */
  freshFetch?: (url: string) => Promise<string | undefined>;
  /** the NZB documents handed over that way */
  handedXml: string[] = [];
  /** releases that reached the arr as a hand-off of the NZB triage already held */
  handoffs: string[] = [];
  prowlarrSearches: { id: number; query: string }[] = [];
  /** what the fake Prowlarr answers an empty search with (no query, no ID token): the recent feed of unrelated posts */
  feedJunk: string[] = ['Some.Other.Show.S03E07.1080p.WEB-DL-X', 'Unrelated.Film.2019.2160p.WEB-DL-Y'];
  addIndexer(id: number, name: string, o: { delayMs?: number; status?: number; protocol?: string } = {}): void {
    this.indexers.set(id, { name, delayMs: o.delayMs ?? 0, status: o.status ?? 200, protocol: o.protocol });
  }
  private t0 = Date.now();
  private n = 0;

  async start(): Promise<void> {
    await this.nntp.start();
  }
  clients: NntpClient[] = [];
  async stop(): Promise<void> {
    await Promise.all(this.clients.map((c) => c.close().catch(() => undefined)));
    await this.nntp.stop();
  }

  /** a release as the indexer has it: its NZB, its articles on the provider */
  add(itemId: number, spec: ReleaseSpec): Release {
    const id = ++this.n;
    const guid = spec.guid ?? `https://nzbgeek.example/details/${id}`;
    const files = spec.files ?? [{ name: `${spec.title.replace(/\W+/g, '.')}.mkv`, segments: 8 }, { name: 'x.vol0+1.par2', segments: 2, par2: true }];
    const built = buildNzb(`r${id}`, files);
    let xml = built.xml;
    if (spec.declaredParts) xml = xml.replace(/\(1\/\d+\)/, `(1/${spec.declaredParts})`);
    if (!spec.allDead) this.nntp.publish(built, spec.killed ?? (() => false), spec.junkVolumes ? { noSignature: spec.junkVolumes } : {});
    const rel: Release = { title: spec.title, guid, indexerId: spec.indexerId ?? 1, spec, built, xml, dl: `http://prowlarr:9696/${spec.indexerId ?? 1}/download?apikey=INDEXER-LEAK&link=${id}&file=x` };
    this.releases.set(guid, rel);
    if (!spec.nameOnly) {
      const l = this.lists.get(itemId) ?? [];
      l.push(guid);
      this.lists.set(itemId, l);
    }
    return rel;
  }

  now = (): number => Date.now() - this.t0;

  private row(r: Release) {
    const s = r.spec;
    return { ...(s.quality ? { quality: s.quality } : {}), guid: r.guid, indexerId: r.indexerId, indexer: s.indexer ?? 'NZBgeek', title: r.title, size: s.size ?? 1_500_000_000 + Number(/(\d+)$/.exec(r.guid)?.[1] ?? 0) * 7_340_032, protocol: s.protocol ?? 'usenet', approved: s.approved ?? !s.rejected, rejected: s.rejected ?? false, downloadAllowed: true, rejections: s.rejections ?? (s.rejected ? ['Quality not wanted'] : []), releaseGroup: s.group ?? null, fullSeason: s.fullSeason ?? false, qualityWeight: s.qualityWeight ?? 10, downloadUrl: r.dl, publishDate: new Date(Date.now() - (s.ageHours ?? 5) * 3_600_000).toISOString(), ageHours: s.ageHours ?? 5, ...(s.customFormats ? { customFormats: s.customFormats } : {}) };
  }

  fetchImpl = (async (url: string, init?: { method?: string; body?: string; headers?: Record<string, string> }) => {
    const u = new URL(url);
    const method = init?.method ?? 'GET';
    const body = init?.body ? JSON.parse(init.body) : undefined;
    this.calls.push({ at: this.now(), method, path: u.pathname, query: u.search, body, host: u.host });
    const json = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
    const film = /\/api\/v3\/movie\/(\d+)$/.exec(new URL(url).pathname);
    if (film) return new Response(JSON.stringify({ id: Number(film[1]), monitored: true, hasFile: false, ...this.movies.get(Number(film[1])) }), { status: 200 });
    if (u.host === 'prowlarr:9696' && /\/download$/.test(u.pathname)) {
      const rel = [...this.releases.values()].find((r) => u.searchParams.get('link') === r.dl.split('link=')[1]!.split('&')[0]);
      this.nzbFetches++;
      if (!rel) return new Response('nope', { status: 404 });
      if (rel.spec.nzbDelayMs) await new Promise((r) => setTimeout(r, rel.spec.nzbDelayMs));
      if (rel.spec.nzbStatus) return new Response('err', { status: rel.spec.nzbStatus });
      return new Response(rel.xml, { status: 200 });
    }
    if (u.host === 'prowlarr:9696' && u.pathname === '/api/v1/indexer') return json([...this.indexers].map(([id, x]) => ({ id, name: x.name, enable: true, protocol: x.protocol ?? 'usenet', priority: 25 })));
    if (u.host === 'prowlarr:9696' && u.pathname === '/api/v1/search') {
      const id = Number(u.searchParams.get('indexerIds'));
      const ix = this.indexers.get(id);
      this.prowlarrSearches.push({ id, query: u.search });
      if (!ix) return new Response('no', { status: 404 });
      if (ix.delayMs) await new Promise((r) => setTimeout(r, ix.delayMs));
      if (ix.status !== 200) return new Response('x', { status: ix.status });
      const qq = u.searchParams.get('query') ?? '';
      // Prowlarr reads IDs only as {ImdbId:…} / {TvdbId:…} tokens in `query`; plain id parameters are ignored (an empty search: the recent feed)
      const byId = /\{(Imdb|Tmdb|Tvdb)Id:/.test(qq);
      if (!byId && !qq.trim()) return json([...this.feedJunk].map((t, i) => ({ guid: `feed-${i}`, indexerId: id, indexer: ix.name, title: t, size: 1_000_000_000, protocol: 'usenet', downloadUrl: `http://nzb.example/feed-${i}`, publishDate: new Date().toISOString(), age: 0 })));
      return json([...this.releases.values()].filter((r) => r.indexerId === id && !r.spec.arrOnly && (r.spec.nameOnly ? !byId && qq.toLowerCase().includes(r.spec.nameOnly.toLowerCase()) : true)).map((r) => ({ guid: r.guid, indexerId: id, indexer: ix.name, title: r.title, size: r.spec.size ?? 1_500_000_000, protocol: 'usenet', downloadUrl: r.dl, publishDate: new Date().toISOString(), age: 0 })));
    }
    if (u.pathname === '/api/v3/blocklist') return json({ records: this.blocklist.map((b, i) => ({ id: i, date: new Date().toISOString(), message: 'fast-fail segment check failed: no regular files', ...b })) });
    if (u.pathname === '/api/v3/release' && method === 'GET') {
      if (this.searchDelayMs) await new Promise((r) => setTimeout(r, this.searchDelayMs));
      if (this.searchFails) return new Response('boom', { status: 500 });
      const itemId = Number(u.searchParams.get('episodeId') ?? u.searchParams.get('movieId'));
      return json((this.lists.get(itemId) ?? []).map((g) => this.row(this.releases.get(g)!)));
    }
    if (u.pathname === '/api/v3/release' && method === 'POST') {
      if (this.postReleaseFails || !this.releases.has(body.guid)) return new Response('gone', { status: 404 });
      this.grabbed.push({ guid: body.guid, via: 'release', at: this.now() });
      return json({});
    }
    if (u.pathname === '/api/v3/release/push' && method === 'POST') {
      // a hand-off of an NZB the BFF already holds (/api/hooks/nzb-fresh/<sig>.nzb): the fake arr reads the NZB and matches it to its release
      let rel = [...this.releases.values()].find((r) => r.dl === body.downloadUrl);
      if (!rel && this.freshFetch && /\/api\/hooks\/nzb-fresh\//.test(String(body.downloadUrl))) {
        const xml = await this.freshFetch(String(body.downloadUrl));
        // the same release when its articles are the same (the BFF may have repaired a file name in it: rar-set.ts)
        const firstId = xml ? /<segment\b[^>]*>([^<]+)<\/segment>/.exec(xml)?.[1] : undefined;
        rel = [...this.releases.values()].find((r) => r.xml === xml || (firstId !== undefined && r.xml.includes(`>${firstId}</segment>`)));
        if (rel && xml) { this.handoffs.push(rel.guid); this.handedXml.push(xml); }
      }
      if (!rel) return new Response('unknown', { status: 400 });
      if (this.pushRejects.has(rel.guid)) return json([{ ...this.row(rel), approved: false, rejected: true }]);
      this.grabbed.push({ guid: rel.guid, via: 'push', at: this.now() });
      return json([{ ...this.row(rel), approved: true, rejected: false }]);
    }
    if (u.pathname.startsWith('/api/v3/history')) return json(u.pathname === '/api/v3/history' ? { records: this.history } : this.history);
    return new Response('?', { status: 404 });
  }) as unknown as typeof fetch;

  /** a triage over this world's NNTP, with its own budget */
  triage(over: Partial<TriageConfig> = {}, extra: { audit?: { add(e: { action: string; detail?: Record<string, unknown> }): void }; env?: NodeJS.ProcessEnv } = {}): { triage: ReleaseTriage; client: NntpClient; budget: SharedIndexerBudget } {
    const env = extra.env ?? {};
    const client = new NntpClient(this.nntp.cfg({ maxConns: 4, cmdTimeoutMs: 1200, retries: 1, retryBaseMs: 5 }));
    this.clients.push(client);
    const budget = new SharedIndexerBudget({ config: () => ({ total: 1000, consumers: { user: { priority: 0, reserve: 0, cap: 1000 }, research: { priority: 1, reserve: 0, cap: 100 }, heal: { priority: 1, reserve: 0, cap: 100 }, prober: { priority: 2, reserve: 0, cap: 100 }, audit: { priority: 2, reserve: 0, cap: 100 }, keeper: { priority: 2, reserve: 0, cap: 100 }, findable: { priority: 3, reserve: 0, cap: 100 }, resolve: { priority: 3, reserve: 0.25, cap: 150 }, canary: { priority: 3, reserve: 0.2, cap: 20 } } }) });
    const cfg: TriageConfig = { ...triageConfigFromEnv(env), perCandidateMs: 3000, graceMs: 100, ...over };
    const triage = new ReleaseTriage(cfg, { src: client, fetchImpl: this.fetchImpl, prowlarr: PROWLARR, budget, rand: () => 0.5, audit: extra.audit });
    return { triage, client, budget };
  }

  callsTo(method: string, path: string): Call[] {
    return this.calls.filter((c) => c.method === method && c.path === path);
  }
}
