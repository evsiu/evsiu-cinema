import { change, note, envOrThrow, hostPort } from '../framework.js';
import { subsetDiff, fieldsDiff, applyFields } from '../diff.js';
import { get } from '../env.js';
import { TRASH_NAMING } from './trash-naming.js';
import { backend } from '../backend.js';
const KEEP_TAGS = ['prewarm', 'evsiu-keep'];
export function nzbdavHost(ctx) {
    return get(ctx.env, 'NZBDAV_HOST', 'nzbdav');
}
export function servarrService(inst) {
    const svc = inst.key;
    const isRadarr = inst.kind === 'radarr';
    return {
        name: svc,
        async plan(ctx) {
            const apiKey = envOrThrow(ctx, inst.apiKeyEnv);
            const c = ctx.clientFactory(svc, inst.url, { 'X-Api-Key': apiKey });
            const changes = [];
            await c.get('/api/v3/system/status');
            // tags
            const tags = (await c.get('/api/v3/tag')).body;
            ctx.state.arrTags[svc] = Object.fromEntries(tags.map((t) => [t.label, t.id]));
            for (const label of KEEP_TAGS) {
                if (!tags.some((t) => t.label === label)) {
                    changes.push(change(svc, `tag ${label}`, 'create', [`label: ${label}`], async () => {
                        const r = await c.post('/api/v3/tag', { json: { label } });
                        ctx.state.arrTags[svc][label] = r.body.id;
                    }));
                }
            }
            // root folder
            const roots = (await c.get('/api/v3/rootfolder')).body;
            if (!roots.some((r) => r.path.replace(/\/+$/, '') === inst.rootFolder)) {
                changes.push(change(svc, `root folder ${inst.rootFolder}`, 'create', [`path: ${inst.rootFolder}`], async () => {
                    await c.post('/api/v3/rootfolder', { json: { path: inst.rootFolder } });
                }));
            }
            // download clients: the Usenet backend (NzbDav or AltMount, both SABnzbd API) first, qBittorrent behind Mullvad
            // second; the other backend's client is removed when USENET_BACKEND changes
            const clients = (await c.get('/api/v3/downloadclient')).body;
            const schema = (await c.get('/api/v3/downloadclient/schema')).body;
            const catField = isRadarr ? 'movieCategory' : 'tvCategory';
            const be = backend(ctx.env, ctx.desired);
            const qb = hostPort(ctx.desired.qbittorrent.url);
            const stale = clients.find((x) => x.name === be.otherLabel);
            if (stale) {
                changes.push(change(svc, `download client ${be.otherLabel}`, 'delete', [`USENET_BACKEND=${be.name}: ${be.otherLabel} is no longer used`], async () => {
                    await c.delete(`/api/v3/downloadclient/${stale.id}`);
                }));
            }
            const wanted = [
                {
                    name: be.label,
                    implementation: 'Sabnzbd',
                    priority: 1,
                    fields: { host: be.host, port: be.port, useSsl: false, urlBase: be.urlBase, apiKey: envOrThrow(ctx, be.apiKeyEnv), [catField]: inst.category },
                },
                {
                    name: 'qBittorrent (Mullvad)',
                    implementation: 'QBittorrent',
                    priority: 2,
                    fields: {
                        host: qb.host,
                        port: qb.port,
                        useSsl: false,
                        urlBase: '',
                        username: envOrThrow(ctx, 'QBIT_USER'),
                        password: envOrThrow(ctx, 'QBIT_PASSWORD'),
                        [catField]: inst.category,
                        initialState: 0,
                        sequentialOrder: false,
                        firstAndLast: false,
                        contentLayout: 0,
                    },
                },
            ];
            // no qBittorrent in this stack (home install: Usenet only): don't add a client that can't connect
            if (ctx.skipped?.includes('qbittorrent'))
                wanted.splice(1, 1);
            for (const w of wanted) {
                const top = { enable: true, priority: w.priority, removeCompletedDownloads: true, removeFailedDownloads: true };
                const existing = clients.find((x) => x.name === w.name);
                if (!existing) {
                    const tpl = schema.find((s) => s.implementation === w.implementation);
                    if (!tpl) {
                        note(ctx, svc, 'warn', `download client type ${w.implementation} not offered by this ${inst.kind} build`);
                        continue;
                    }
                    changes.push(change(svc, `download client ${w.name}`, 'create', [`implementation: ${w.implementation}`, `priority: ${w.priority}`, ...Object.keys(w.fields).map((k) => `fields.${k}`)], async () => {
                        const body = { ...tpl, ...top, name: w.name, tags: [], fields: applyFields(tpl.fields ?? [], w.fields) };
                        delete body.id;
                        delete body.presets;
                        await c.post('/api/v3/downloadclient', { json: body, query: { forceSave: true } });
                    }));
                }
                else {
                    const diffs = [...subsetDiff(existing, top, { forceSecrets: ctx.forceSecrets }), ...fieldsDiff(existing.fields, w.fields, { forceSecrets: ctx.forceSecrets })];
                    if (diffs.length) {
                        changes.push(change(svc, `download client ${w.name}`, 'update', diffs, async () => {
                            const body = { ...existing, ...top, fields: applyFields(existing.fields ?? [], w.fields) };
                            await c.put(`/api/v3/downloadclient/${existing.id}`, { json: body, query: { forceSave: true } });
                        }));
                    }
                }
            }
            // Usenet-first delay profile (the default profile, the one without tags)
            const delays = (await c.get('/api/v3/delayprofile')).body;
            const def = delays.find((d) => Array.isArray(d.tags) && d.tags.length === 0) ?? delays[0];
            const wantDelay = {
                enableUsenet: true,
                enableTorrent: true,
                preferredProtocol: 'usenet',
                usenetDelay: 0,
                torrentDelay: inst.is4k ? 60 : 10,
                bypassIfHighestQuality: true,
                bypassIfAboveCustomFormatScore: false,
            };
            if (def) {
                const diffs = subsetDiff(def, wantDelay);
                if (diffs.length)
                    changes.push(change(svc, 'delay profile (default)', 'update', diffs, async () => {
                        await c.put(`/api/v3/delayprofile/${def.id}`, { json: { ...def, ...wantDelay } });
                    }));
            }
            // media management
            const mm = (await c.get('/api/v3/config/mediamanagement')).body;
            const wantMm = {
                copyUsingHardlinks: true,
                downloadPropersAndRepacks: 'preferAndUpgrade',
                enableMediaInfo: true,
                importExtraFiles: true,
                extraFileExtensions: 'srt,ass,ssa,sub,idx,sup',
                deleteEmptyFolders: true,
                recycleBin: '',
                rescanAfterRefresh: 'afterManual',
                setPermissionsLinux: false,
                skipFreeSpaceCheckWhenImporting: false,
                minimumFreeSpaceWhenImporting: 100,
                fileDate: 'none',
                [isRadarr ? 'autoUnmonitorPreviouslyDownloadedMovies' : 'autoUnmonitorPreviouslyDownloadedEpisodes']: false,
                [isRadarr ? 'createEmptyMovieFolders' : 'createEmptySeriesFolders']: false,
            };
            const mmDiff = subsetDiff(mm, wantMm);
            if (mmDiff.length)
                changes.push(change(svc, 'media management', 'update', mmDiff, async () => {
                    await c.put(`/api/v3/config/mediamanagement/${mm.id}`, { json: { ...mm, ...wantMm } });
                }));
            // naming (TRaSH, Jellyfin variants)
            const naming = (await c.get('/api/v3/config/naming')).body;
            const wantNaming = isRadarr
                ? { renameMovies: true, replaceIllegalCharacters: true, colonReplacementFormat: 'smart', standardMovieFormat: TRASH_NAMING.radarr.file, movieFolderFormat: TRASH_NAMING.radarr.folder }
                : {
                    renameEpisodes: true,
                    replaceIllegalCharacters: true,
                    colonReplacementFormat: 4,
                    multiEpisodeStyle: 5,
                    standardEpisodeFormat: TRASH_NAMING.sonarr.standard,
                    dailyEpisodeFormat: TRASH_NAMING.sonarr.daily,
                    animeEpisodeFormat: TRASH_NAMING.sonarr.anime,
                    seriesFolderFormat: TRASH_NAMING.sonarr.series,
                    seasonFolderFormat: TRASH_NAMING.sonarr.season,
                };
            const nDiff = subsetDiff(naming, wantNaming);
            if (nDiff.length)
                changes.push(change(svc, 'naming', 'update', nDiff, async () => {
                    await c.put(`/api/v3/config/naming/${naming.id}`, { json: { ...naming, ...wantNaming } });
                }));
            // completed download handling
            const dcc = (await c.get('/api/v3/config/downloadclient')).body;
            const wantDcc = { enableCompletedDownloadHandling: true, autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: true };
            if (isRadarr)
                wantDcc.checkForFinishedDownloadInterval = 1;
            const dDiff = subsetDiff(dcc, wantDcc);
            if (dDiff.length)
                changes.push(change(svc, 'completed download handling', 'update', dDiff, async () => {
                    await c.put(`/api/v3/config/downloadclient/${dcc.id}`, { json: { ...dcc, ...wantDcc } });
                }));
            // Connect → Jellyfin library refresh
            const jfKey = get(ctx.env, 'JELLYFIN_API_KEY_ARR');
            const notifications = (await c.get('/api/v3/notification')).body;
            const jf = hostPort(ctx.desired.jellyfin.url);
            const events = isRadarr
                ? { onGrab: false, onDownload: true, onUpgrade: true, onRename: true, onMovieDelete: true, onMovieFileDelete: true, onMovieFileDeleteForUpgrade: true }
                : { onGrab: false, onDownload: true, onUpgrade: true, onImportComplete: true, onRename: true, onSeriesDelete: true, onEpisodeFileDelete: true, onEpisodeFileDeleteForUpgrade: true };
            const jfFields = { host: jf.host, port: jf.port, useSsl: false, urlBase: '', apiKey: jfKey, notify: false, updateLibrary: true };
            const existingJf = notifications.find((n) => n.name === 'Jellyfin');
            if (!jfKey && !existingJf) {
                if (ctx.mode === 'plan')
                    changes.push(change(svc, 'connect Jellyfin', 'create', ['after the Jellyfin step creates its "arr-connect" API key'], async () => { }));
                else
                    note(ctx, svc, 'blocked', 'Jellyfin connection skipped: JELLYFIN_API_KEY_ARR missing (run the jellyfin step first)');
            }
            else if (!existingJf) {
                changes.push(change(svc, 'connect Jellyfin', 'create', ['implementation: MediaBrowser', 'updateLibrary: true', ...Object.keys(events).filter((k) => events[k]).map((k) => `${k}: true`)], async () => {
                    const ns = (await c.get('/api/v3/notification/schema')).body;
                    const tpl = ns.find((s) => s.implementation === 'MediaBrowser');
                    if (!tpl)
                        throw new Error(`${svc}: MediaBrowser (Emby/Jellyfin) connection type missing`);
                    const body = { ...tpl, ...events, name: 'Jellyfin', tags: [], fields: applyFields(tpl.fields ?? [], jfFields) };
                    delete body.id;
                    delete body.presets;
                    await c.post('/api/v3/notification', { json: body, query: { forceSave: true } });
                }));
            }
            else {
                const want = { ...jfFields };
                if (!jfKey)
                    delete want.apiKey;
                const diffs = [...subsetDiff(existingJf, events), ...fieldsDiff(existingJf.fields, want, { forceSecrets: ctx.forceSecrets })];
                if (diffs.length)
                    changes.push(change(svc, 'connect Jellyfin', 'update', diffs, async () => {
                        await c.put(`/api/v3/notification/${existingJf.id}`, { json: { ...existingJf, ...events, fields: applyFields(existingJf.fields ?? [], want) }, query: { forceSave: true } });
                    }));
            }
            // quality profiles come from Recyclarr; Seerr needs them by name
            const profiles = (await c.get('/api/v3/qualityprofile')).body;
            ctx.state.arrQualityProfiles[svc] = profiles.map((p) => ({ id: p.id, name: p.name }));
            const idOf = (name) => profiles.find((p) => p.name === name)?.id;
            for (const name of [inst.qualityProfile, inst.animeQualityProfile]) {
                if (name && !idOf(name))
                    note(ctx, svc, 'blocked', `quality profile "${name}" missing — run: docker compose run --rm recyclarr sync`);
            }
            // titles added before the profiles above existed move over to them (only the setting: nothing is searched or replaced)
            const old = new Set(profiles.filter((p) => inst.replaceProfiles?.includes(p.name)).map((p) => p.id));
            if (old.size) {
                const [path, ids] = isRadarr ? ['movie', 'movieIds'] : ['series', 'seriesIds'];
                const titles = (await c.get(`/api/v3/${path}`)).body.filter((t) => old.has(t.qualityProfileId));
                const animeName = inst.animeQualityProfile ?? inst.qualityProfile;
                for (const [name, list] of [
                    [inst.qualityProfile, titles.filter((t) => t.seriesType !== 'anime')],
                    [animeName, titles.filter((t) => t.seriesType === 'anime')],
                ]) {
                    const to = idOf(name);
                    if (!to || !list.length)
                        continue;
                    changes.push(change(svc, `titles on "${name}"`, 'update', [`${list.length} ${path === 'movie' ? 'films' : 'shows'} on an older profile → ${name}`], async () => {
                        await c.put(`/api/v3/${path}/editor`, { json: { [ids]: list.map((t) => t.id), qualityProfileId: to } });
                    }));
                }
            }
            return changes;
        },
    };
}
