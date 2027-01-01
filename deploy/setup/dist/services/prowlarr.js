// Prowlarr (API v1, validated against the published openapi.json): FlareSolverr proxy + app sync to the four
// *arr instances and Sportarr (through Prowlarr's Sonarr application type, as Sportarr's docs prescribe).
import { change, note, envOrThrow } from '../framework.js';
import { subsetDiff, fieldsDiff, applyFields } from '../diff.js';
import { get } from '../env.js';
import { HttpError } from '../http.js';
import { resolveSportarrKey } from './sportarr.js';
/** the proxy for Cloudflare-protected indexers, and the tag that sends an indexer through it */
async function solverChanges(c, url) {
    const changes = [];
    const tags = (await c.get('/api/v1/tag')).body;
    let fsTag = tags.find((t) => t.label === 'flaresolverr')?.id;
    if (fsTag === undefined) {
        changes.push(change('prowlarr', 'tag flaresolverr', 'create', ['label: flaresolverr'], async () => {
            fsTag = (await c.post('/api/v1/tag', { json: { label: 'flaresolverr' } })).body.id;
        }));
    }
    const proxies = (await c.get('/api/v1/indexerproxy')).body;
    const fsFields = { host: url, requestTimeout: 60 };
    const fs = proxies.find((p) => p.implementation === 'FlareSolverr');
    if (!fs) {
        changes.push(change('prowlarr', 'indexer proxy FlareSolverr', 'create', [`host: ${url}`, 'tags: [flaresolverr]'], async () => {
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
    return changes;
}
/** the address setup gave it while FlareSolverr was part of the stack */
const OUR_SOLVER = /^https?:\/\/flaresolverr:8191\/?$/;
/** The stack has no FlareSolverr (any more): take away the entry setup made for it, or Prowlarr keeps warning about it and an indexer
 *  with its tag stops working. One at another address is the owner's own and stays. */
async function solverLeftovers(ctx, c) {
    const proxies = (await c.get('/api/v1/indexerproxy')).body;
    const ours = proxies.filter((p) => p.implementation === 'FlareSolverr' && OUR_SOLVER.test(String(p.fields?.find((f) => f.name === 'host')?.value ?? '')));
    if (!ours.length)
        return [];
    const used = (await c.get('/api/v1/indexer')).body.filter((i) => i.enable && i.tags?.some((t) => ours.some((p) => p.tags?.includes(t))));
    if (used.length)
        note(ctx, 'prowlarr', 'info', `FlareSolverr is no longer part of the stack: ${used.map((i) => i.name).join(', ')} connects directly now`);
    return ours.map((p) => change('prowlarr', 'indexer proxy FlareSolverr', 'delete', ['no longer part of the stack'], async () => {
        await c.delete(`/api/v1/indexerproxy/${p.id}`);
    }));
}
export const prowlarrService = {
    name: 'prowlarr',
    async plan(ctx) {
        const d = ctx.desired.prowlarr;
        const c = ctx.clientFactory('prowlarr', d.url, { 'X-Api-Key': envOrThrow(ctx, 'PROWLARR_API_KEY') });
        const changes = [];
        await c.get('/api/v1/system/status');
        changes.push(...(d.flaresolverrUrl ? await solverChanges(c, d.flaresolverrUrl) : await solverLeftovers(ctx, c)));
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
            ...(ctx.skipped?.includes('sportarr') ? [] : [{ name: 'Sportarr', implementation: 'Sonarr', baseUrl: ctx.desired.sportarr.url, apiKey: resolveSportarrKey(ctx), categories: d.sportarrSyncCategories }]),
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
        // torrent indexers: never grab a release almost nobody seeds. Prowlarr's per-indexer "Minimum Seeders" is what the
        // apps get synced; raise it when it is lower (or unset), never lower a value the owner set higher.
        const indexers = (await c.get('/api/v1/indexer')).body;
        for (const ix of indexers) {
            const f = (ix.fields ?? []).find((x) => x.name === 'torrentBaseSettings.appMinimumSeeders');
            if (!f)
                continue; // Usenet indexer (or a type without the field)
            const cur = typeof f.value === 'number' ? f.value : 0;
            if (cur >= d.minSeeders)
                continue;
            changes.push(change('prowlarr', `indexer ${ix.name} min seeders`, 'update', [{ path: 'torrentBaseSettings.appMinimumSeeders', from: f.value ?? null, to: d.minSeeders, secret: false }], async () => {
                await c.put(`/api/v1/indexer/${ix.id}`, { json: { ...ix, fields: applyFields(ix.fields ?? [], { 'torrentBaseSettings.appMinimumSeeders': d.minSeeders }) }, query: { forceSave: true } });
            }));
        }
        // the owner's Usenet indexer(s), typed into the installer: added from Prowlarr's own definition (schema), never
        // from copied fields. Prowlarr tests the key when it saves, so a wrong key fails here with its reason, not later.
        const wanted = configuredIndexers(ctx);
        if (wanted.length) {
            const schema = (await c.get('/api/v1/indexer/schema')).body;
            for (const w of wanted) {
                const tpl = pickDefinition(schema, w);
                const have = indexers.find((ix) => sameIndexer(ix, w, tpl));
                if (have) {
                    const diffs = fieldsDiff(have.fields, { apiKey: w.apiKey }, { forceSecrets: ctx.forceSecrets });
                    if (have.enable === false)
                        diffs.push({ path: 'enable', from: false, to: true, secret: false });
                    if (diffs.length)
                        changes.push(change('prowlarr', `indexer ${have.name}`, 'update', diffs, async () => {
                            await saveIndexer(() => c.put(`/api/v1/indexer/${have.id}`, { json: { ...have, enable: true, fields: applyFields(have.fields ?? [], { apiKey: w.apiKey }) } }), String(have.name));
                        }));
                    continue;
                }
                if (!tpl) {
                    const known = schema.filter((s) => s.protocol === 'usenet' && s.name !== 'Generic Newznab').map((s) => s.name).sort().join(', ');
                    note(ctx, 'prowlarr', 'manual', `Prowlarr has no Usenet indexer called "${w.name}". Use one of: ${known}, or its web address (https://…). Or add it in Prowlarr → Indexers.`);
                    continue;
                }
                const label = w.url ? new URL(w.url).hostname : String(tpl.name);
                changes.push(change('prowlarr', `indexer ${label}`, 'create', [`definition: ${tpl.name}`, 'apiKey: ‹secret›'], async () => {
                    const profiles = (await c.get('/api/v1/appprofile')).body;
                    const body = {
                        ...tpl, name: label, enable: true, appProfileId: profiles[0]?.id ?? 1, tags: [],
                        fields: applyFields(tpl.fields ?? [], { apiKey: w.apiKey, ...(w.url ? { baseUrl: w.url } : {}) }),
                    };
                    delete body.id;
                    delete body.presets;
                    await saveIndexer(() => c.post('/api/v1/indexer', { json: body }), label);
                }));
            }
        }
        if (!indexers.length && !wanted.length) {
            note(ctx, 'prowlarr', 'manual', `no indexers yet: add your Usenet indexer(s)${d.flaresolverrUrl ? ' (and optional trackers)' : ''} in Prowlarr → Indexers${d.flaresolverrUrl ? '; give Cloudflare-protected ones the "flaresolverr" tag' : ''}. Prowlarr then syncs them to all five apps.`);
        }
        return changes;
    },
};
/** USENET_INDEXER_NAME/_API_KEY, USENET_INDEXER2_…, USENET_INDEXER3_…: the installer asks for these. A name is one of
 *  Prowlarr's Usenet indexers (NZBgeek, DrunkenSlug, NZBFinder…) or a web address for any other Newznab indexer. */
export function configuredIndexers(ctx) {
    const out = [];
    for (const n of ['', '2', '3']) {
        const name = get(ctx.env, `USENET_INDEXER${n}_NAME`).trim();
        const apiKey = get(ctx.env, `USENET_INDEXER${n}_API_KEY`).trim();
        if (!name || !apiKey)
            continue;
        out.push(/^https?:\/\//i.test(name) ? { name, apiKey, url: name.replace(/\/+$/, '') } : { name, apiKey });
    }
    return out;
}
const norm = (s) => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
const fieldValue = (r, name) => (r.fields ?? []).find((f) => f.name === name)?.value;
const host = (u) => {
    try {
        return new URL(String(u)).hostname.replace(/^(www|api)\./, '');
    }
    catch {
        return '';
    }
};
export function pickDefinition(schema, w) {
    const usenet = schema.filter((s) => s.protocol === 'usenet');
    if (w.url) {
        // a known indexer at that address keeps its own definition; anything else is a plain Newznab indexer
        return usenet.find((s) => host(fieldValue(s, 'baseUrl')) === host(w.url)) ?? usenet.find((s) => s.name === 'Generic Newznab' || (s.implementation === 'Newznab' && !fieldValue(s, 'baseUrl')));
    }
    return usenet.find((s) => norm(s.name) === norm(w.name));
}
function sameIndexer(ix, w, tpl) {
    if (ix.protocol !== undefined && ix.protocol !== 'usenet')
        return false;
    const at = host(fieldValue(ix, 'baseUrl'));
    if (w.url)
        return at === host(w.url);
    // added by hand under another name still counts when it points at the same site
    return norm(ix.name) === norm(w.name) || (!!at && at === host(tpl ? fieldValue(tpl, 'baseUrl') : ''));
}
/** Prowlarr tests the indexer as it saves (HTTP 400 + its reason when the key or site is wrong): say it plainly */
async function saveIndexer(send, label) {
    try {
        await send();
    }
    catch (e) {
        if (!(e instanceof HttpError) || e.status !== 400)
            throw e;
        let why = '';
        try {
            const j = JSON.parse(e.bodyText);
            why = Array.isArray(j) ? j.map((x) => x.errorMessage).filter(Boolean).join('; ') : (j.message ?? '');
        }
        catch {
            /* not JSON */
        }
        throw new Error(`indexer ${label}: the indexer refused the API key (a typo, or the account has no paid membership yet)${why ? `. Prowlarr: ${why.slice(0, 200)}` : ''}`);
    }
}
