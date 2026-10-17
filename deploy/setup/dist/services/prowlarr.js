// Prowlarr (API v1, validated against the published openapi.json): FlareSolverr proxy + app sync to the four
// *arr instances and Sportarr (through Prowlarr's Sonarr application type, as Sportarr's docs prescribe).
import { change, note, envOrThrow } from '../framework.js';
import { subsetDiff, fieldsDiff, applyFields } from '../diff.js';
import { get } from '../env.js';
import { resolveSportarrKey } from './sportarr.js';
export const prowlarrService = {
    name: 'prowlarr',
    async plan(ctx) {
        const d = ctx.desired.prowlarr;
        const c = ctx.clientFactory('prowlarr', d.url, { 'X-Api-Key': envOrThrow(ctx, 'PROWLARR_API_KEY') });
        const changes = [];
        await c.get('/api/v1/system/status');
        const tags = (await c.get('/api/v1/tag')).body;
        let fsTag = tags.find((t) => t.label === 'flaresolverr')?.id;
        if (fsTag === undefined) {
            changes.push(change('prowlarr', 'tag flaresolverr', 'create', ['label: flaresolverr'], async () => {
                fsTag = (await c.post('/api/v1/tag', { json: { label: 'flaresolverr' } })).body.id;
            }));
        }
        const proxies = (await c.get('/api/v1/indexerproxy')).body;
        const fsFields = { host: d.flaresolverrUrl, requestTimeout: 60 };
        const fs = proxies.find((p) => p.implementation === 'FlareSolverr');
        if (!fs) {
            changes.push(change('prowlarr', 'indexer proxy FlareSolverr', 'create', [`host: ${d.flaresolverrUrl}`, 'tags: [flaresolverr]'], async () => {
                const tpl = (await c.get('/api/v1/indexerproxy/schema')).body.find((s) => s.implementation === 'FlareSolverr');
                if (!tpl)
                    throw new Error('prowlarr: FlareSolverr proxy type missing');
                const body = { ...tpl, name: 'FlareSolverr', tags: fsTag !== undefined ? [fsTag] : [], fields: applyFields(tpl.fields ?? [], fsFields) };
                delete body.id;
                delete body.presets;
                await c.post('/api/v1/indexerproxy', { json: body });
            }));
        }
        else {
            const diffs = fieldsDiff(fs.fields, fsFields);
            if (fsTag !== undefined && !(fs.tags ?? []).includes(fsTag))
                diffs.push({ path: 'tags', from: fs.tags, to: [...(fs.tags ?? []), fsTag], secret: false });
            if (diffs.length)
                changes.push(change('prowlarr', 'indexer proxy FlareSolverr', 'update', diffs, async () => {
                    await c.put(`/api/v1/indexerproxy/${fs.id}`, { json: { ...fs, tags: [...new Set([...(fs.tags ?? []), fsTag])], fields: applyFields(fs.fields ?? [], fsFields) } });
                }));
        }
        const apps = (await c.get('/api/v1/applications')).body;
        let schema = null;
        const loadSchema = async () => (schema ??= (await c.get('/api/v1/applications/schema')).body);
        const targets = [
            ...ctx.desired.arr.map((a) => ({
                name: a.key === 'radarr' ? 'Radarr' : a.key === 'radarr-4k' ? 'Radarr 4K' : a.key === 'sonarr' ? 'Sonarr' : 'Sonarr 4K',
                implementation: a.kind === 'radarr' ? 'Radarr' : 'Sonarr',
                baseUrl: a.url,
                apiKey: get(ctx.env, a.apiKeyEnv),
                categories: undefined,
            })),
            { name: 'Sportarr', implementation: 'Sonarr', baseUrl: ctx.desired.sportarr.url, apiKey: resolveSportarrKey(ctx), categories: d.sportarrSyncCategories },
        ];
        for (const t of targets) {
            if (!t.apiKey) {
                note(ctx, 'prowlarr', 'blocked', `${t.name}: API key not in .env yet (sportarr step writes SPORTARR_API_KEY)`);
                if (ctx.mode === 'plan' && !apps.some((a) => a.name === t.name))
                    changes.push(change('prowlarr', `app ${t.name}`, 'create', ['after its API key is known'], async () => { }));
                continue;
            }
            const fields = { prowlarrUrl: d.url, baseUrl: t.baseUrl, apiKey: t.apiKey };
            if (t.categories)
                fields.syncCategories = t.categories;
            const existing = apps.find((a) => a.name === t.name);
            if (!existing) {
                changes.push(change('prowlarr', `app ${t.name}`, 'create', [`implementation: ${t.implementation}`, `baseUrl: ${t.baseUrl}`, 'syncLevel: fullSync'], async () => {
                    const tpl = (await loadSchema()).find((s) => s.implementation === t.implementation);
                    if (!tpl)
                        throw new Error(`prowlarr: application type ${t.implementation} missing`);
                    const body = { ...tpl, name: t.name, syncLevel: 'fullSync', tags: [], fields: applyFields(tpl.fields ?? [], fields) };
                    delete body.id;
                    delete body.presets;
                    await c.post('/api/v1/applications', { json: body, query: { forceSave: true } });
                }));
            }
            else {
                const diffs = [...subsetDiff(existing, { syncLevel: 'fullSync' }), ...fieldsDiff(existing.fields, fields, { forceSecrets: ctx.forceSecrets })];
                if (diffs.length)
                    changes.push(change('prowlarr', `app ${t.name}`, 'update', diffs, async () => {
                        await c.put(`/api/v1/applications/${existing.id}`, { json: { ...existing, syncLevel: 'fullSync', fields: applyFields(existing.fields ?? [], fields) }, query: { forceSave: true } });
                    }));
            }
        }
        const indexers = (await c.get('/api/v1/indexer')).body;
        if (!indexers.length) {
            note(ctx, 'prowlarr', 'manual', 'no indexers yet: add your Usenet indexer(s) (and optional trackers) in Prowlarr → Indexers; give Cloudflare-protected ones the "flaresolverr" tag. Prowlarr then syncs them to all five apps.');
        }
        return changes;
    },
};
