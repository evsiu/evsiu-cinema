// The real state of every service, for the light beside it. One answer for every place that shows one (Settings > Setup,
// the "Needs attention" line on Settings > Server, System health), so a light and a text can never disagree.
//   ok    answered just now with the key the app uses: green
//   warn  works, with something worth knowing (one of two indexers paused): yellow, never "needs attention"
//   bad   doesn't work, or reports an error of its own: red, and "needs attention"
// A service with nothing set is left out (nothing to say about it), unless the app can't work without it.
import { SETUP_GROUPS, type SetupGroup } from '../../../shared/setup-fields';
import { pausedIndexers } from './indexer';
import { guardUrl, runSetupTest, type TestResult } from './tests';

export type ServiceState = 'ok' | 'warn' | 'bad';
export interface ServiceCheck {
  id: string;
  label: string;
  state: ServiceState;
  detail: string;
  /** how long the answer took */
  ms: number;
  /** Usenet indexer: the names Prowlarr has paused right now */
  paused?: string[];
}
type Get = (name: string) => string | undefined;
type Found = Omit<ServiceCheck, 'id' | 'label' | 'ms'>;

/** a good answer is asked again after 2 min; a bad one after 20 s, so a light is not red long after the service is back */
const GOOD_MS = 2 * 60_000;
const BAD_MS = 20_000;
/** the provider check signs in with one of the account's connections, which playback needs: rarely */
const PROVIDER_MS = 10 * 60_000;
/** one slow answer (a busy disk, a service that is restarting) is not a fault: it is asked once more */
const RETRY_MS = 1500;
const passing = (r: TestResult) => !r.ok && /not reachable$|^Answered 5\d\d$/i.test(r.detail);

const HEALTH_PATH: Record<string, string> = { radarr: '/api/v3/health', sonarr: '/api/v3/health', prowlarr: '/api/v1/health' };
const upper = (id: string) => id.toUpperCase();

export class ServiceHealth {
  private seen = new Map<string, { at: number; run: Promise<ServiceCheck>; done?: ServiceCheck }>();

  /** vpn: the live channels' own VPN check (live/egress.ts VpnCheck); undefined = this server has none, so there is nothing to say */
  constructor(private get: Get, private f: typeof fetch = fetch, private retryMs = RETRY_MS, private vpn?: () => Promise<{ up: boolean; why: string }> | undefined) {}

  /** the settings changed: everything is asked again */
  clear(): void {
    this.seen.clear();
  }

  /** every service that has something set, in the page's order */
  async all(): Promise<ServiceCheck[]> {
    const t0 = Date.now();
    const vpn = this.vpn?.()?.then((v): ServiceCheck => ({ id: 'vpn', label: 'VPN', state: v.up ? 'ok' : 'bad', detail: v.up ? 'Connected' : 'Down: live channels and anything else that uses it wait until it is back', ms: Date.now() - t0 }));
    const list = await Promise.all(SETUP_GROUPS.filter((g) => this.shown(g)).map((g) => this.one(g)));
    return vpn ? [...list, await vpn] : list;
  }

  private shown(g: SetupGroup): boolean {
    if (g.required) return true;
    // the indexers live in Prowlarr: that row speaks as soon as Prowlarr is set up
    if (g.id === 'indexer') return !!this.get('PROWLARR_URL') && !!this.get('PROWLARR_API_KEY');
    return g.fields.some((x) => !x.optional && this.get(x.env));
  }

  private one(g: SetupGroup): Promise<ServiceCheck> {
    const now = Date.now();
    const have = this.seen.get(g.id);
    if (have) {
      const bad = have.done?.state === 'bad';
      const keep = !have.done ? Infinity : g.id === 'usenet' ? (bad ? GOOD_MS : PROVIDER_MS) : bad ? BAD_MS : GOOD_MS;
      if (now - have.at < keep) return have.run;
    }
    const entry: { at: number; run: Promise<ServiceCheck>; done?: ServiceCheck } = { at: now, run: undefined as never };
    entry.run = this.check(g)
      .catch((): Found => ({ state: 'bad', detail: 'Not reachable' }))
      .then((r) => {
        const { at } = entry;
        entry.at = Date.now();
        return (entry.done = { id: g.id, label: g.label, ...r, ms: entry.at - at });
      });
    this.seen.set(g.id, entry);
    return entry.run;
  }

  private async check(g: SetupGroup): Promise<Found> {
    if (g.id === 'indexer') return this.indexers();
    if (!g.testable) return this.reach(g.id);
    let r = await runSetupTest(g.id, this.get, this.f);
    if (passing(r)) {
      await new Promise((res) => setTimeout(res, this.retryMs));
      r = await runSetupTest(g.id, this.get, this.f);
    }
    // every connection of the plan in use means the provider took the login: it is streaming, not broken
    if (g.id === 'usenet' && !r.ok && /^Too many connections/.test(r.detail)) return { state: 'ok', detail: 'Signed in, every connection in use' };
    if (!r.ok) return { state: 'bad', detail: r.detail };
    const own = await this.ownErrors(g.id);
    if (own) return { state: 'bad', detail: own };
    return { state: r.warn ? 'warn' : 'ok', detail: r.detail };
  }

  /** the errors Radarr / Sonarr / Prowlarr report about themselves (no download client, a missing folder): they answer, but don't work */
  private async ownErrors(id: string): Promise<string | undefined> {
    const path = HEALTH_PATH[id];
    if (!path) return undefined;
    try {
      const r = await this.f(`${this.get(`${upper(id)}_URL`)!.replace(/\/+$/, '')}${path}`, { headers: { 'X-Api-Key': this.get(`${upper(id)}_API_KEY`)! }, redirect: 'manual', signal: AbortSignal.timeout(6000) });
      if (!r.ok) {
        await r.body?.cancel().catch(() => undefined);
        return undefined;
      }
      const list = (await r.json().catch(() => null)) as Array<{ type?: string; source?: string; message?: string }> | null;
      if (!Array.isArray(list)) return undefined;
      // indexers have their own row, read live: Prowlarr's note about them can be hours old
      const bad = list.filter((x) => x?.type === 'error' && x.message && !/^Indexer/i.test(x.source ?? ''));
      return bad.length ? bad.map((x) => x.message).join('; ').slice(0, 160) : undefined;
    } catch {
      return undefined;
    }
  }

  private async indexers(): Promise<Found> {
    const list = await pausedIndexers(this.f, { url: this.get('PROWLARR_URL')!, key: this.get('PROWLARR_API_KEY')! });
    if (!list) return { state: 'bad', detail: 'Prowlarr can’t say: check the Prowlarr row' };
    if (!list.length) return { state: 'bad', detail: 'None in Prowlarr yet' };
    const paused = list.filter((x) => x.paused).map((x) => x.name);
    if (!paused.length) return { state: 'ok', detail: `${short(list.map((x) => x.name))} in Prowlarr` };
    if (paused.length === list.length) return { state: 'bad', detail: `${short(paused)} paused by Prowlarr after errors (its connection, API key or daily limit)`, paused };
    return { state: 'warn', detail: `${short(list.filter((x) => !x.paused).map((x) => x.name))} on, ${short(paused)} paused by Prowlarr for now`, paused };
  }

  /** extras with no key to test: does the address answer? From the server it can fail where a phone gets through, so never "needs attention" */
  private async reach(id: string): Promise<Found> {
    const url = id === 'remote' ? this.get('PUBLIC_URL') : id === 'party' ? this.get('PARTY_RELAY_URL')?.replace(/^ws/, 'http') : `${(this.get('NTFY_URL') || 'https://ntfy.sh').replace(/\/+$/, '')}/v1/health`;
    try {
      const u = await guardUrl(url!);
      const r = await this.f(u, { redirect: 'manual', signal: AbortSignal.timeout(6000) });
      await r.body?.cancel().catch(() => undefined);
      return r.status >= 500 ? { state: 'warn', detail: `Answers with an error (${r.status}) right now` } : { state: 'ok', detail: 'Answers' };
    } catch {
      return { state: 'warn', detail: 'The server can’t open this address right now' };
    }
  }
}

const short = (names: string[]) => `${names.slice(0, 3).join(', ')}${names.length > 3 ? ` and ${names.length - 3} more` : ''}`;
