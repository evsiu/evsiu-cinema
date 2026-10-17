// Cleanuparr 2.10 (no published spec; checked against a schema derived from Cleanuparr/Cleanuparr@9f324ead (v2.10.11)
// code/backend/Cleanuparr.Api/Features/{Auth,Arr,DownloadClient,QueueCleaner} — specs/derived/cleanuparr.json).
// Cleanuparr removes stalled / failed-import torrents and re-searches; for NzbDav, NzbDav's own queue rules do that.
import { type Ctx, type Change, type Service, change, envOrThrow } from '../framework.js';
import { subsetDiff } from '../diff.js';
import { get } from '../env.js';
import type { Client } from '../http.js';
import { resolveSportarrKey } from './sportarr.js';

interface ArrInstance {
  id?: string;
  name: string;
  url: string;
  apiKey: string;
  enabled: boolean;
  version: number;
}

async function login(ctx: Ctx, c: Client): Promise<void> {
  const r = await c.post<{ requiresTwoFactor: boolean; tokens?: { accessToken: string } }>('/api/auth/login', {
    json: { username: envOrThrow(ctx, 'CLEANUPARR_USER'), password: envOrThrow(ctx, 'CLEANUPARR_PASSWORD') },
  });
  if (r.body.requiresTwoFactor || !r.body.tokens) throw new Error('cleanuparr: account has 2FA enabled — set CLEANUPARR_API_KEY in .env instead (Settings → Account → API key)');
  c.headers.Authorization = `Bearer ${r.body.tokens.accessToken}`;
}

export const cleanuparrService: Service = {
  name: 'cleanuparr',
  async plan(ctx: Ctx): Promise<Change[]> {
    const cl = ctx.desired.cleanuparr;
    const c = ctx.clientFactory('cleanuparr', cl.url);
    const changes: Change[] = [];
    const status = (await c.get<{ setupCompleted: boolean }>('/api/auth/status')).body;
    if (!status.setupCompleted) {
      const user = envOrThrow(ctx, 'CLEANUPARR_USER');
      envOrThrow(ctx, 'CLEANUPARR_PASSWORD');
      changes.push(change('cleanuparr', 'admin account', 'create', [`username: ${user}`, 'password: ‹secret›', '2FA: not enabled by the CLI (enable it in the UI if Cleanuparr is ever exposed)'], async () => {
        await c.post('/api/auth/setup/account', { json: { username: user, password: envOrThrow(ctx, 'CLEANUPARR_PASSWORD') }, okStatuses: [409] });
        await c.post('/api/auth/setup/complete', { okStatuses: [409] });
      }));
      return changes;
    }
    const apiKey = get(ctx.env, 'CLEANUPARR_API_KEY');
    if (apiKey) c.headers['X-Api-Key'] = apiKey;
    else await login(ctx, c);

    const instances: { kind: 'radarr' | 'sonarr' | 'sportarr'; name: string; url: string; key: string; version: number }[] = [
      ...ctx.desired.arr.map((a) => ({ kind: a.kind, name: a.key, url: a.url, key: envOrThrow(ctx, a.apiKeyEnv), version: a.kind === 'radarr' ? 6 : 4 })),
      // versions as Cleanuparr's UI offers them (frontend/src/app/features/settings/arr/arr-app-meta.ts)
      { kind: 'sportarr' as const, name: 'sportarr', url: ctx.desired.sportarr.url, key: resolveSportarrKey(ctx), version: 3 },
    ];
    const configs: Record<string, { instances: ArrInstance[] }> = {};
    for (const kind of ['radarr', 'sonarr', 'sportarr'] as const) configs[kind] = (await c.get<{ instances: ArrInstance[] }>(`/api/configuration/${kind}`)).body;
    for (const i of instances) {
      if (!i.key) continue;
      const want = { enabled: true, name: i.name, url: i.url, apiKey: i.key, version: i.version };
      const cur = configs[i.kind]!.instances.find((x) => x.name === i.name);
      if (!cur) {
        changes.push(change('cleanuparr', `${i.kind} instance ${i.name}`, 'create', [`url: ${i.url}`], async () => {
          await c.post(`/api/configuration/${i.kind}/instances`, { json: want });
        }));
      } else {
        const d = subsetDiff(cur, want, { forceSecrets: ctx.forceSecrets });
        if (d.length) changes.push(change('cleanuparr', `${i.kind} instance ${i.name}`, 'update', d, async () => {
          await c.put(`/api/configuration/${i.kind}/instances/${cur.id}`, { json: want });
        }));
      }
    }

    const dl = (await c.get<{ clients: { id: string; name: string; typeName: string; host?: string; username?: string; enabled: boolean }[] }>('/api/configuration/download_client')).body.clients;
    const qb = ctx.desired.qbittorrent.url.replace(/\/+$/, '');
    const wantQb = { enabled: true, name: 'qBittorrent (Mullvad)', typeName: 'qBittorrent', host: qb, username: envOrThrow(ctx, 'QBIT_USER'), password: envOrThrow(ctx, 'QBIT_PASSWORD'), urlBase: '' };
    const curQb = dl.find((x) => x.name === wantQb.name);
    if (!curQb) {
      changes.push(change('cleanuparr', 'download client qBittorrent', 'create', [`host: ${qb}`], async () => {
        await c.post('/api/configuration/download_client', { json: wantQb });
      }));
    } else {
      const d = subsetDiff({ ...curQb, host: String(curQb.host ?? '').replace(/\/+$/, '') }, wantQb, { forceSecrets: ctx.forceSecrets });
      if (d.length) changes.push(change('cleanuparr', 'download client qBittorrent', 'update', d, async () => {
        await c.put(`/api/configuration/download_client/${curQb.id}`, { json: wantQb });
      }));
    }

    const qc = (await c.get<Record<string, unknown> & { failedImport?: Record<string, unknown>; errored?: Record<string, unknown> }>('/api/configuration/queue_cleaner')).body;
    const wantQc = { enabled: true, cronExpression: '0 0/5 * * * ?', failedImport: { maxStrikes: cl.maxStrikes, ignorePrivate: true, deletePrivate: false, patterns: [], patternMode: 'Exclude' }, errored: { maxStrikes: cl.maxStrikes, ignorePrivate: true, deletePrivate: false }, downloadingMetadataMaxStrikes: cl.maxStrikes };
    const qd = subsetDiff(qc, wantQc);
    if (qd.length) changes.push(change('cleanuparr', 'queue cleaner', 'update', qd, async () => {
      await c.put('/api/configuration/queue_cleaner', { json: { ...qc, ...wantQc, failedImport: { ...(qc.failedImport ?? {}), ...wantQc.failedImport }, errored: { ...(qc.errored ?? {}), ...wantQc.errored } } });
    }));
    return changes;
  },
};
