// The demo's Settings > Setup: same groups as the server (shared/setup-fields.ts), values kept in memory only, and
// Test answers by shape (an address and a key of the right length work). Nothing is stored or sent anywhere.
import { cleanValue, hint, SETUP_FIELDS, SETUP_GROUPS } from '../../../../shared/setup-fields';
import { UPDATE_STEPS, type UpdateResult } from '../../../../shared/software-update';
import type { Updates } from '../../pages/SoftwareUpdatePage';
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
// Software update in the demo. ?mockUpdate=ok: 1.5.0 is out and installs; =fail: it doesn't start and goes back; =silent: an updater
// from before results were written, which stops without a word; without it a check finds nothing newer. The server is away for the restart.
const UPD = typeof location === 'undefined' ? '' : (/[?&]mockUpdate=(\w+)/.exec(location.search)?.[1] ?? '');
const STEP_MS = 1500;
const LABELS = ['Checking for a new version', 'Downloading', 'Building', 'Downloading the services', 'Restarting', 'Starting up', 'Connecting the services'];
let current = 'v1.4.2';
const latest = UPD ? 'v1.5.0' : 'v1.4.2';
let began = 0;
let result: UpdateResult | undefined;
const log: string[] = [];
/** where the pretend update is now; its end is noted once */
const updateStep = (): { step: number; frac?: number } | undefined => {
  if (!began) return undefined;
  const t = (Date.now() - began) / STEP_MS;
  const last = latest === current ? 1 : UPD === 'silent' ? 3 : UPD === 'fail' ? 6 : 7;
  if (t < last) return { step: Math.floor(t) + 1, ...(t >= 1 && t < 4 ? { frac: Math.round((t % 1) * 100) / 100 } : {}) };
  const from = current;
  began = 0;
  if (last === 1) result = { at: Date.now(), state: 'current', from, to: from };
  else if (UPD === 'fail') result = { at: Date.now(), state: 'failed', code: 'unhealthy', from, to: latest };
  else if (UPD !== 'silent') result = { at: Date.now(), state: 'updated', from, to: (current = latest) };
  if (result) log.push(UPD === 'fail' ? `${latest} did not turn healthy: rolling back` : `now on ${current}`);
  return undefined;
};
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
const updates = (): Updates => {
  const at = updateStep();
  return { auto, present: true, current, latest, checkedAt: Date.now(), requested: requested || undefined, key: key || undefined, ...(at ? { progress: { ...at, steps: UPDATE_STEPS.length, label: LABELS[at.step - 1]! } } : result ? { result } : {}) };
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
    const u = updates();
    return { current, update: latest === current ? undefined : latest, updating: !!u.progress || undefined, services, attention: services.filter((x) => x.state === 'bad' && !(paused && x.id === 'indexer')).map(({ id, label, detail }) => ({ id, label, detail })).concat(result?.state === 'failed' ? [{ id: 'updates', label: 'Updates', detail: 'rolled back: not healthy' }] : []) };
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
    const was = updates();
    requested = true;
    log.push('update requested on Settings > Software update');
    setTimeout(() => ((began = Date.now()), (requested = false), (result = undefined), log.push(latest === current ? `nothing newer than ${current}` : `installing ${latest} (from ${current})`)), 400);
    return { ...was, requested: true };
  },
  softwareUpdate: async () => {
    // the restart: the server answers nobody
    if (began && Math.floor((Date.now() - began) / STEP_MS) === 4) throw new Error("Can't reach your server");
    return { ...updates(), log: [...log] };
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
