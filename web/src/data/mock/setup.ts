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
    fields: g.fields.map((f) => ({ env: f.env, label: f.label, kind: f.kind, placeholder: f.placeholder, set: vals.has(f.env), source: vals.has(f.env) ? 'saved' : null, hint: hint(f, vals.get(f.env)) })),
  })),
  restartPending: pending,
  canRestart: true,
  updates: { auto, present: true, current: 'v1.4.2', latest: 'v1.4.2', checkedAt: Date.now(), requested: requested || undefined, key: key || undefined },
});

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
  health: async () => ({
    current: 'v1.4.2',
    attention: SETUP_GROUPS.filter((g) => g.required && !g.fields.every((f) => vals.has(f.env))).map((g) => ({ id: g.id, label: g.label, detail: 'Add the key' })),
  }),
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
    return view().updates;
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
