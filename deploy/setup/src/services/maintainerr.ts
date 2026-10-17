// Maintainerr 3.30 (no published OpenAPI document — the Swagger UI is generated at runtime; requests are checked
// against a schema derived from Maintainerr/Maintainerr@ad3911b8 packages/contracts (zod) + apps/server DTOs,
// specs/derived/maintainerr.json). Rules implement MAINTAINERR.md and README "Pre-warming".
import { type Ctx, type Change, type Service, change, note } from '../framework.js';
import { subsetDiff, deepEqual } from '../diff.js';
import { get } from '../env.js';
import { resolveSportarrKey } from './sportarr.js';

// packages/contracts/src/rules/constants.ts + apps/server/src/modules/rules/constants/rules.constants.ts
export const APP = { RADARR: 1, SONARR: 2, JELLYFIN: 6 } as const;
export const OP = { AND: 0, OR: 1 } as const;
export const ACT = { EQUALS: 2, CONTAINS: 4, BEFORE: 5, NOT_CONTAINS: 9 } as const;
export const PROP = {
  RADARR_TAGS: 2, // [list] Tags
  SONARR_TAGS: 2, // [list] Tags (show)
  JF_ADD_DATE: 0,
  JF_VIEW_COUNT: 5,
  JF_LAST_VIEWED: 7,
} as const;
const RULE_TYPE = { NUMBER: 0, TEXT: 2 } as const;
const DAY = 86400;

export interface RuleDto {
  operator: number | null;
  action: number;
  firstVal: [number, number];
  lastVal?: [number, number];
  customVal?: { ruleTypeId: number; value: string };
  section: number;
}

function rule(section: number, operator: number | null, app: number, prop: number, action: number, custom: { ruleTypeId: number; value: string }): RuleDto {
  return { operator, action, firstVal: [app, prop], customVal: custom, section };
}

/** pre-warmed by the BFF, nobody watched it, older than N days → delete (README "Pre-warming") */
export function prewarmRules(arrApp: number, tagProp: number, days: number): RuleDto[] {
  return [
    rule(0, null, arrApp, tagProp, ACT.CONTAINS, { ruleTypeId: RULE_TYPE.TEXT, value: 'prewarm' }),
    rule(0, OP.AND, APP.JELLYFIN, PROP.JF_VIEW_COUNT, ACT.EQUALS, { ruleTypeId: RULE_TYPE.NUMBER, value: '0' }),
    rule(0, OP.AND, APP.JELLYFIN, PROP.JF_ADD_DATE, ACT.BEFORE, { ruleTypeId: RULE_TYPE.NUMBER, value: String(days * DAY) }),
  ];
}

/** on-demand eviction that never touches what any profile is watching (MAINTAINERR.md: tag evsiu-keep) */
export function onDemandRules(arrApp: number, tagProp: number, days: number): RuleDto[] {
  const notKept = (section: number, operator: number | null) => rule(section, operator, arrApp, tagProp, ACT.NOT_CONTAINS, { ruleTypeId: RULE_TYPE.TEXT, value: 'evsiu-keep' });
  const added = (section: number) => rule(section, OP.AND, APP.JELLYFIN, PROP.JF_ADD_DATE, ACT.BEFORE, { ruleTypeId: RULE_TYPE.NUMBER, value: String(days * DAY) });
  return [
    // watched, last view older than N days
    notKept(0, null),
    added(0),
    rule(0, OP.AND, APP.JELLYFIN, PROP.JF_LAST_VIEWED, ACT.BEFORE, { ruleTypeId: RULE_TYPE.NUMBER, value: String(days * DAY) }),
    // OR never watched and older than N days
    notKept(1, OP.OR),
    added(1),
    rule(1, OP.AND, APP.JELLYFIN, PROP.JF_VIEW_COUNT, ACT.EQUALS, { ruleTypeId: RULE_TYPE.NUMBER, value: '0' }),
  ];
}

interface ServerEntry {
  id: number;
  serverName: string;
  url: string;
  apiKey?: string;
}

interface RuleGroup {
  id?: number;
  name: string;
  libraryId: string;
  rules?: { ruleJson?: string; section?: number }[];
  [k: string]: unknown;
}

function normalise(r: RuleDto | Record<string, unknown>): Record<string, unknown> {
  const x = r as Record<string, unknown>;
  return { operator: x.operator ?? null, action: x.action, firstVal: x.firstVal, lastVal: x.lastVal ?? null, customVal: x.customVal ?? null, section: x.section ?? 0 };
}

export const maintainerrService: Service = {
  name: 'maintainerr',
  async plan(ctx: Ctx): Promise<Change[]> {
    const m = ctx.desired.maintainerr;
    const c = ctx.clientFactory('maintainerr', m.url);
    const changes: Change[] = [];
    const settings = (await c.get<Record<string, unknown>>('/api/settings')).body;

    const jfKey = get(ctx.env, 'JELLYFIN_API_KEY_MAINTAINERR');
    const jfUrl = ctx.desired.jellyfin.url;
    if (!jfKey) {
      if (ctx.mode === 'plan') changes.push(change('maintainerr', 'media server Jellyfin', 'update', ['after the Jellyfin step creates its "maintainerr" API key'], async () => {}));
      else note(ctx, 'maintainerr', 'blocked', 'JELLYFIN_API_KEY_MAINTAINERR missing');
      return changes;
    }
    if (settings.media_server_type !== 'jellyfin') {
      changes.push(change('maintainerr', 'media server type', 'update', [`media_server_type: ${JSON.stringify(settings.media_server_type ?? null)} → "jellyfin"`], async () => {
        await c.patch('/api/settings', { json: { media_server_type: 'jellyfin' } });
      }));
    }
    const wantJf = { jellyfin_url: jfUrl, jellyfin_api_key: jfKey, jellyfin_user_id: ctx.state.jellyfin.adminUserId ?? '' };
    const jfDiff = subsetDiff(settings, wantJf, { forceSecrets: ctx.forceSecrets });
    if (jfDiff.length) changes.push(change('maintainerr', 'Jellyfin connection', 'update', jfDiff, async () => {
      await c.post('/api/settings/jellyfin', { json: wantJf });
    }));

    const seerrKey = get(ctx.env, 'SEERR_API_KEY');
    if (seerrKey) {
      const d = subsetDiff(settings, { seerr_url: ctx.desired.seerr.url, seerr_api_key: seerrKey }, { forceSecrets: ctx.forceSecrets });
      if (d.length) changes.push(change('maintainerr', 'Seerr connection', 'update', d, async () => {
        await c.post('/api/settings/seerr', { json: { url: ctx.desired.seerr.url, api_key: seerrKey } });
      }));
    } else note(ctx, 'maintainerr', 'blocked', 'Seerr connection waits for SEERR_API_KEY (seerr step)');

    // *arr servers
    const serverIds: Record<string, number | undefined> = {};
    const servers: { kind: 'radarr' | 'sonarr' | 'sportarr'; name: string; url: string; key: string }[] = [
      ...ctx.desired.arr.map((a) => ({ kind: a.kind, name: a.key, url: a.url, key: get(ctx.env, a.apiKeyEnv) })),
      { kind: 'sportarr' as const, name: 'sportarr', url: ctx.desired.sportarr.url, key: resolveSportarrKey(ctx) },
    ];
    const lists: Record<string, ServerEntry[]> = {};
    for (const kind of ['radarr', 'sonarr', 'sportarr'] as const) lists[kind] = (await c.get<ServerEntry[]>(`/api/settings/${kind}`)).body;
    for (const s of servers) {
      if (!s.key) {
        note(ctx, 'maintainerr', 'blocked', `${s.name}: API key not known yet`);
        continue;
      }
      const cur = lists[s.kind]!.find((x) => x.serverName === s.name);
      serverIds[s.name] = cur?.id;
      const body = { serverName: s.name, url: s.url, apiKey: s.key };
      if (!cur) {
        changes.push(change('maintainerr', `${s.kind} server ${s.name}`, 'create', [`url: ${s.url}`], async () => {
          await c.post(`/api/settings/${s.kind}`, { json: body });
          const after = (await c.get<ServerEntry[]>(`/api/settings/${s.kind}`)).body;
          serverIds[s.name] = after.find((x) => x.serverName === s.name)?.id;
        }));
      } else {
        const d = subsetDiff(cur, body, { forceSecrets: ctx.forceSecrets });
        if (d.length) changes.push(change('maintainerr', `${s.kind} server ${s.name}`, 'update', d, async () => {
          await c.put(`/api/settings/${s.kind}/${cur.id}`, { json: body });
        }));
      }
    }

    // rule groups: per on-demand library, (1) unwatched pre-warms after N days, (2) on-demand eviction w/o evsiu-keep
    const groups = (await c.get<RuleGroup[]>('/api/rules')).body ?? [];
    const libs = ctx.state.jellyfin.libraries;
    const targets = [
      { lib: 'Movies', arr: 'radarr', type: 'movie' as const },
      { lib: 'Shows', arr: 'sonarr', type: 'show' as const },
      { lib: 'Movies · Best quality', arr: 'radarr-4k', type: 'movie' as const },
      { lib: 'Shows · Best quality', arr: 'sonarr-4k', type: 'show' as const },
    ];
    for (const t of targets) {
      const lib = libs.find((l) => l.name === t.lib);
      if (!lib) {
        note(ctx, 'maintainerr', 'blocked', `rules for "${t.lib}" wait for the Jellyfin library to exist`);
        if (ctx.mode === 'plan') changes.push(change('maintainerr', `rules for ${t.lib}`, 'create', ['after the Jellyfin library exists'], async () => {}));
        continue;
      }
      const arrApp = t.type === 'movie' ? APP.RADARR : APP.SONARR;
      const tagProp = t.type === 'movie' ? PROP.RADARR_TAGS : PROP.SONARR_TAGS;
      const defs = [
        { name: `evsiu · ${t.lib} · unwatched pre-warms`, description: `Pre-warmed by evsiu Cinema, never played, added more than ${m.prewarmUnwatchedDays} days ago`, rules: prewarmRules(arrApp, tagProp, m.prewarmUnwatchedDays) },
        { name: `evsiu · ${t.lib} · on demand`, description: `Not kept for anyone (tag evsiu-keep) and idle for ${m.onDemandDeleteAfterDays} days`, rules: onDemandRules(arrApp, tagProp, m.onDemandDeleteAfterDays) },
      ];
      for (const def of defs) {
        const existing = groups.find((g) => g.name === def.name);
        const settingsKey = t.type === 'movie' ? 'radarrSettingsId' : 'sonarrSettingsId';
        const build = () => ({
          name: def.name,
          description: def.description,
          libraryId: lib.id,
          isActive: true,
          arrAction: 0, // ServarrAction.DELETE: unmonitor + delete files (for NzbDav only the symlink + mount entry)
          useRules: true,
          dataType: t.type,
          listExclusions: false,
          forceSeerr: true, // clear the Seerr request so the title can be requested again
          cleanupLeftoverFolders: true,
          [settingsKey]: serverIds[t.arr],
          collection: { visibleOnHome: false, visibleOnRecommended: false, deleteAfterDays: 1, manualCollection: false },
          rules: def.rules,
        });
        if (!existing) {
          changes.push(change('maintainerr', `rule group "${def.name}"`, 'create', [`library: ${t.lib}`, `server: ${t.arr}`, `${def.rules.length} conditions`, 'action: delete after 1 day in the collection'], async () => {
            await c.post('/api/rules', { json: build() });
          }));
        } else {
          const curRules = (existing.rules ?? []).map((r) => {
            try {
              return normalise(JSON.parse(r.ruleJson ?? '{}') as Record<string, unknown>);
            } catch {
              return {};
            }
          });
          const same = deepEqual(curRules, def.rules.map(normalise)) && existing.libraryId === lib.id && existing.isActive === true;
          if (!same) changes.push(change('maintainerr', `rule group "${def.name}"`, 'update', ['conditions / library differ from MAINTAINERR.md'], async () => {
            await c.put('/api/rules', { json: { id: existing.id, ...build() } });
          }));
        }
      }
    }
    return changes;
  },
};
