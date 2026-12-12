// Sportarr (native /api, no published OpenAPI document; requests are checked against a schema derived from
// Sportarr/Sportarr@66bbf979 src/Endpoints/*.cs + src/Sportarr.Data/Models — see specs/derived/sportarr.json).
import { type Ctx, type Change, type Service, change, note, readKeyFromFile } from '../framework.js';
import { subsetDiff } from '../diff.js';
import { get, setAndPersist } from '../env.js';
import { backend } from '../backend.js';

// Sportarr.Data/Models/Download.cs: enum DownloadClientType (serialised as a number)
const TYPE_QBITTORRENT = 0;
/** how often Sportarr reads the download client's queue (its default 30 s; measured 12 Dec 2026: the import waits on this) */
const DOWNLOAD_POLL_SECONDS = 5; // Sportarr's floor: a PUT of 3 reads back as 5 (4.1.13, 12 Dec 2026)
const TYPE_NAMES: Record<number, string> = { 0: 'QBittorrent', 5: 'Sabnzbd', 9: 'NZBdav' };

interface DownloadClient {
  id?: number;
  name: string;
  type: number;
  host: string;
  port: number;
  [k: string]: unknown;
}

export function resolveSportarrKey(ctx: Ctx): string {
  const fromEnv = get(ctx.env, 'SPORTARR_API_KEY');
  if (fromEnv) return fromEnv;
  const fromFile = readKeyFromFile(ctx, 'sportarr/config.xml', 'xml', 'ApiKey');
  if (fromFile && ctx.mode === 'apply') setAndPersist(ctx.env, 'SPORTARR_API_KEY', fromFile);
  else if (fromFile) ctx.env.values.set('SPORTARR_API_KEY', fromFile);
  return fromFile ?? '';
}

export const sportarrService: Service = {
  name: 'sportarr',
  async plan(ctx: Ctx): Promise<Change[]> {
    const d = ctx.desired.sportarr;
    const key = resolveSportarrKey(ctx);
    if (!key) throw new Error('sportarr: SPORTARR_API_KEY not in .env and sportarr/config.xml not readable under the appdata mount');
    const c = ctx.clientFactory('sportarr', d.url, { 'X-Api-Key': key });
    const changes: Change[] = [];
    const status = (await c.get<{ appName?: string }>('/api/system/status')).body;
    if (status.appName && status.appName !== 'Sportarr') note(ctx, 'sportarr', 'warn', `unexpected appName ${status.appName}`);

    const roots = (await c.get<{ id: number; path: string }[]>('/api/rootfolder')).body;
    if (!roots.some((r) => r.path.replace(/\/+$/, '') === d.rootFolder)) {
      changes.push(change('sportarr', `root folder ${d.rootFolder}`, 'create', [`path: ${d.rootFolder}`], async () => {
        await c.post('/api/rootfolder', { json: { path: d.rootFolder } });
      }));
    }

    const clients = (await c.get<DownloadClient[]>('/api/downloadclient')).body;
    const qbUrl = new URL(ctx.desired.qbittorrent.url);
    const be = backend(ctx.env, ctx.desired);
    const stale = clients.find((x) => x.name === be.otherLabel);
    if (stale) {
      changes.push(change('sportarr', `download client ${be.otherLabel}`, 'delete', [`USENET_BACKEND=${be.name}: ${be.otherLabel} is no longer used`], async () => {
        await c.delete(`/api/downloadclient/${stale.id}`);
      }));
    }
    // the home stack has no qBittorrent (install.sh --skip qbittorrent): usenet only there
    const withQbit = !ctx.skipped?.includes('qbittorrent');
    const wanted: DownloadClient[] = [
      { name: be.label, type: be.sportarrType, host: be.host, port: be.port, apiKey: get(ctx.env, be.apiKeyEnv), urlBase: be.urlBase, category: d.category, useSsl: false, enabled: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true },
      { name: 'qBittorrent (Mullvad)', type: TYPE_QBITTORRENT, host: qbUrl.hostname, port: Number(qbUrl.port), username: get(ctx.env, 'QBIT_USER'), password: get(ctx.env, 'QBIT_PASSWORD'), urlBase: '', category: d.category, useSsl: false, enabled: true, priority: 2, removeCompletedDownloads: true, removeFailedDownloads: true },
    ].filter((w) => withQbit || w.type !== TYPE_QBITTORRENT);
    for (const w of wanted) {
      const existing = clients.find((x) => x.name === w.name);
      if (!existing) {
        changes.push(change('sportarr', `download client ${w.name}`, 'create', [`type: ${TYPE_NAMES[w.type] ?? w.type}`, `priority: ${w.priority}`, `category: ${d.category}`], async () => {
          await c.post('/api/downloadclient', { json: w });
        }));
      } else {
        const diffs = subsetDiff(existing, w, { forceSecrets: ctx.forceSecrets });
        if (diffs.length) changes.push(change('sportarr', `download client ${w.name}`, 'update', diffs, async () => {
          await c.put(`/api/downloadclient/${existing.id}`, { json: { ...existing, ...w } });
        }));
      }
    }

    const jfKey = get(ctx.env, 'JELLYFIN_API_KEY_ARR');
    const notifications = (await c.get<{ id: number; name: string; implementation: string; enabled: boolean; configJson: string; tags?: number[] }[]>('/api/notification')).body;
    const wantCfg = { host: ctx.desired.jellyfin.url, apiKey: jfKey, onDownload: true, onUpgrade: true, onRename: true, onEventFileDelete: true };
    const existingJf = notifications.find((n) => n.implementation === 'Jellyfin');
    if (!jfKey) {
      if (!existingJf && ctx.mode === 'plan') changes.push(change('sportarr', 'connect Jellyfin', 'create', ['after the Jellyfin step creates its "arr-connect" API key'], async () => {}));
    } else if (!existingJf) {
      changes.push(change('sportarr', 'connect Jellyfin', 'create', ['implementation: Jellyfin', 'onDownload/onUpgrade/onRename: true'], async () => {
        await c.post('/api/notification', { json: { name: 'Jellyfin', implementation: 'Jellyfin', enabled: true, configJson: JSON.stringify(wantCfg), tags: [] } });
      }));
    } else {
      let cur: Record<string, unknown> = {};
      try {
        cur = JSON.parse(existingJf.configJson || '{}') as Record<string, unknown>;
      } catch {
        cur = {};
      }
      const diffs = [...subsetDiff(cur, wantCfg, { forceSecrets: ctx.forceSecrets }), ...subsetDiff(existingJf, { enabled: true })];
      if (diffs.length) changes.push(change('sportarr', 'connect Jellyfin', 'update', diffs, async () => {
        await c.put(`/api/notification/${existingJf.id}`, { json: { ...existingJf, enabled: true, configJson: JSON.stringify({ ...cur, ...wantCfg }) } });
      }));
    }
    // names the app and Jellyfin can read: Sportarr renames imports to "<League> - S<season>E<n> - <event>" and writes Kodi NFOs
    // (the Sports library reads names from those files only; see jellyfin.ts localOnly)
    const settings = (await c.get<{ mediaManagementSettings?: string | Record<string, unknown>; downloadMonitorPollSeconds?: number }>('/api/settings')).body;
    const mmRaw = settings.mediaManagementSettings;
    let mm: Record<string, unknown> = {};
    try {
      mm = typeof mmRaw === 'string' ? (JSON.parse(mmRaw || '{}') as Record<string, unknown>) : (mmRaw ?? {});
    } catch {
      mm = {};
    }
    // 30 s by default: a replay someone is waiting for imports within this many seconds of AltMount finishing (one queue read each)
    const poll = settings.downloadMonitorPollSeconds;
    const settingDiffs = [
      ...(mm.renameEvents !== true ? [{ path: 'mediaManagementSettings.renameEvents', from: mm.renameEvents ?? false, to: true, secret: false }] : []),
      ...(typeof poll === 'number' && poll > DOWNLOAD_POLL_SECONDS ? [{ path: 'downloadMonitorPollSeconds', from: poll, to: DOWNLOAD_POLL_SECONDS, secret: false }] : []),
    ];
    if (settingDiffs.length) {
      changes.push(change('sportarr', 'imports (names, how soon)', 'update', settingDiffs, async () => {
        const next = { ...mm, renameEvents: true };
        await c.put('/api/settings', {
          json: { ...settings, mediaManagementSettings: typeof mmRaw === 'string' ? JSON.stringify(next) : next, ...(typeof poll === 'number' && poll > DOWNLOAD_POLL_SECONDS ? { downloadMonitorPollSeconds: DOWNLOAD_POLL_SECONDS } : {}) },
        });
      }));
    }
    const providers = (await c.get<{ id: number; name: string; enabled?: boolean }[]>('/api/metadata')).body;
    for (const m of providers.filter((x) => /^kodi/i.test(x.name) && !x.enabled)) {
      changes.push(change('sportarr', `metadata ${m.name}`, 'update', [{ path: 'enabled', from: false, to: true, secret: false }], async () => {
        await c.put(`/api/metadata/${m.id}`, { json: { ...m, enabled: true } });
      }));
    }
    // no leagues to follow: the app's Watch replay adds a league (unmonitored) and fetches one game when someone asks for it
    note(ctx, 'sportarr', 'manual', 'nothing to follow by hand: finished games get Watch replay in the app; quality profiles are Sportarr-native (TRaSH sync under Settings → TRaSH Guides)');
    return changes;
  },
};
