// The demo's Settings > Setup: same groups as the server (shared/setup-fields.ts), values kept in memory only, and
// Test answers by shape (an address and a key of the right length work). Nothing is stored or sent anywhere.
import { cleanValue, hint, SETUP_FIELDS, SETUP_GROUPS } from '../../../../shared/setup-fields';
import { clampPlan, estimate, recommend, type Machine, type Plan } from '../../../../shared/storage-plan';

const vals = new Map<string, string>([
  ['JELLYFIN_URL', 'http://jellyfin:8096'],
  ['JELLYFIN_API_KEY', 'demo0000000000000000000000001a2b'],
  ['SEERR_URL', 'http://seerr:5055'],
  ['SEERR_API_KEY', 'demo0000000000000000000000003c4d'],
  ['RADARR_URL', 'http://radarr:7878'],
  ['RADARR_API_KEY', 'demo0000000000000000000000005e6f'],
  ['SONARR_URL', 'http://sonarr:8989'],
  ['SONARR_API_KEY', 'demo00000000000000000000000071a8'],
  ['TMDB_READ_TOKEN', 'demo000000000000000000000000tmdb'],
]);
let pending = false;
let auto = true;
let requested = false;
let key = false;
// the demo's Prowlarr: one indexer on; "Add" puts more in
const indexers = ['NZBgeek'];
// the demo's AltMount: one provider; "Add another" puts more in
const providers = ['news.newshosting.com'];
// "Check for updates" in the demo: the bar's first step for a few seconds, like the updater looking at GitHub
let checkUntil = 0;
// Storage and speed in the demo: a 1 TB disk, 32 GB memory, a 500 Mbit/s line, 20 Usenet connections, no pins
const machine: Machine = { freeGb: 640, ramGb: 32, lineMbps: 500, connections: 20, pins: false };
let storagePlan: Plan | undefined;
let storagePending: Plan | undefined;
const storage = () => {
  const recommended = recommend(machine);
  return { machine, recommended, current: storagePlan, pending: storagePending ? { plan: storagePending } : undefined, estimates: { recommended: estimate(recommended, machine), current: storagePlan ? estimate(storagePlan, machine) : undefined }, canApply: true };
};

const view = () => ({
  groups: SETUP_GROUPS.map((g) => ({
    id: g.id, label: g.label, about: g.about, help: g.help, required: !!g.required, testable: g.testable, steps: g.steps,
    fields: g.fields.map((f) => ({ env: f.env, label: f.label, kind: f.kind, placeholder: f.placeholder, optional: !!f.optional, set: vals.has(f.env), source: vals.has(f.env) ? 'saved' : null, hint: hint(f, vals.get(f.env)) })),
    ...(g.id === 'indexer' ? { live: { set: true, detail: `${indexers.join(', ')} in Prowlarr` }, names: [...indexers] } : {}),
    ...(g.id === 'usenet' ? { live: { set: true, detail: `${providers.join(', ')} in AltMount` }, names: [...providers] } : {}),
  })),
  restartPending: pending,
  canRestart: true,
  updates: updates(),
});
const updates = () => {
  const checking = Date.now() < checkUntil;
  if (!checking) requested = false;
  return { auto, present: true, current: 'v1.4.2', latest: 'v1.4.2', checkedAt: Date.now(), requested: requested || undefined, key: key || undefined, ...(checking ? { progress: { step: 1, steps: 6, label: 'Checking for a new version' } } : {}) };
};

export const mockSetup = {
  view: async () => view(),
  save: async (values: Record<string, string | null>) => {
    for (const [k, v] of Object.entries(values)) {
      const f = SETUP_FIELDS.get(k);
      if (!f) throw new Error('Unknown setting');
      if (v === null) vals.delete(k);
      else vals.set(k, cleanValue(f, v));
    }
    pending = true;
    return view();
  },
  test: async (group: string, typed: Record<string, string>) => {
    const g = SETUP_GROUPS.find((x) => x.id === group);
    if (!g) return { ok: false, detail: 'Nothing to test' };
    const get = (n: string) => typed[n] ?? vals.get(n);
    const missing = g.fields.find((f) => f.env !== 'NNTP_PORT' && !get(f.env));
    if (missing) return { ok: false, detail: missing.kind === 'url' ? 'Add the address' : 'Add the key' };
    const key = g.fields.find((f) => f.kind === 'secret');
    if (key && (get(key.env) ?? '').length < 8) return { ok: false, detail: 'Wrong key' };
    return { ok: true, detail: group === 'prowlarr' ? '3 indexers on' : 'Connected' };
  },
  health: async () => {
    // ?mockProwlarr=paused: every indexer paused, as on 23 Dec when the VPN was down
    const paused = typeof location !== 'undefined' && /[?&]mockProwlarr=paused\b/.test(location.search);
    const services = SETUP_GROUPS.filter((g) => g.required || (paused && g.id === 'prowlarr') || g.id === 'indexer' || g.id === 'usenet' || g.fields.some((f) => !f.optional && vals.has(f.env))).map((g) => {
      const missing = g.id === 'indexer' || g.id === 'usenet' ? undefined : g.fields.find((f) => !f.optional && !vals.has(f.env));
      const detail = missing ? (missing.kind === 'url' ? 'Add the address' : 'Add the key') : g.id === 'indexer' ? `${indexers.join(', ')} in Prowlarr` : 'Connected';
      if (paused && (g.id === 'prowlarr' || g.id === 'indexer')) return { id: g.id, label: g.label, state: 'bad' as const, detail: `${indexers.join(', ')} paused by Prowlarr after errors (its connection, API key or daily limit)`, paused: [...indexers] };
      return { id: g.id, label: g.label, state: missing ? ('bad' as const) : ('ok' as const), detail };
    });
    return { current: 'v1.4.2', services, attention: services.filter((x) => x.state === 'bad' && !(paused && x.id === 'indexer')).map(({ id, label, detail }) => ({ id, label, detail })) };
  },
  restart: async () => {
    pending = false;
    return { ok: true };
  },
  githubKey: async (k: string) => {
    if (k && !/^[A-Za-z0-9_]{20,255}$/.test(k)) return { ok: false, detail: "That doesn't look like a GitHub key: copy the whole key (it starts with ghp_)", updates: view().updates };
    key = !!k;
    return { ok: true, detail: k ? 'Key works: updates use it from the next check' : 'Key removed', updates: view().updates };
  },
  updateNow: async () => {
    requested = true;
    checkUntil = Date.now() + 6000;
    return view().updates;
  },
  addIndexer: async (name: string, k: string) => {
    if (!name.trim()) throw new Error("Type the indexer's name (NZBgeek, NZBFinder…) or its web address");
    if (k.trim().length < 8) throw new Error('The indexer refused the key (a typo, or no paid membership yet)');
    const have = indexers.find((x) => x.toLowerCase() === name.trim().toLowerCase());
    if (!have) indexers.push(name.trim());
    return { ok: true, detail: have ? `${have} updated in Prowlarr` : `${name.trim()} added to Prowlarr`, view: view() };
  },
  addProvider: async (b: { host?: string; user?: string; pass?: string; backup?: boolean }) => {
    const host = (b.host ?? '').trim().toLowerCase();
    if (!/^[a-z0-9.-]+\.[a-z]{2,}$/.test(host)) throw new Error('Type the server address from the welcome email (e.g. news.eweka.nl)');
    if (!(b.user ?? '').trim() || !(b.pass ?? '')) throw new Error('Type the user name and password from the welcome email');
    if (providers.some((x) => x.replace(/ \(backup\)$/, '') === host)) throw new Error(`${host} is already in AltMount`);
    const backup = b.backup !== false;
    providers.push(`${host}${backup ? ' (backup)' : ''}`);
    return { ok: true, detail: `${host} added${backup ? ' as a backup' : ''}: AltMount streams from it now`, view: view() };
  },
  storage: async () => storage(),
  storageSave: async (p: Partial<Plan>) => {
    storagePending = clampPlan(p, storagePlan ?? recommend(machine));
    // the demo "applies" it a moment later, like the updater at a quiet moment
    setTimeout(() => {
      storagePlan = storagePending;
      storagePending = undefined;
    }, 4000);
    return storage();
  },
  storageMeasure: async () => storage(),
  updates: async (on: boolean) => {
    auto = on;
    return view().updates;
  },
};
