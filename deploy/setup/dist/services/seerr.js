// Seerr v3.5.0 (validated against seerr-api.yml at the v3.5.0 tag; where the server accepts fields the
// document does not list, the contract test reports them as "undocumented properties").
import { change, note, envOrThrow, hostPort } from '../framework.js';
import { subsetDiff } from '../diff.js';
import { get, setAndPersist } from '../env.js';
import { settle } from '../choices.js';
// server/lib/permissions.ts @ v3.5.0
export const P = {
    ADMIN: 2,
    REQUEST: 32,
    AUTO_APPROVE: 128,
    REQUEST_4K: 1024,
    AUTO_APPROVE_4K: 32768,
    REQUEST_MOVIE: 262144,
    REQUEST_TV: 524288,
    VIEW_ISSUES: 2097152,
    CREATE_ISSUES: 4194304,
    RECENT_VIEW: 67108864,
    WATCHLIST_VIEW: 134217728,
};
export const ROLE_PERMISSIONS = {
    admin: P.ADMIN,
    // everyone in the house: request + auto-approve, both lanes (regular = Best available, 4K = Best quality)
    family: P.REQUEST | P.AUTO_APPROVE | P.REQUEST_4K | P.AUTO_APPROVE_4K | P.VIEW_ISSUES | P.CREATE_ISSUES | P.RECENT_VIEW,
    // kids: regular lane only, every request waits for a parent
    kids: P.REQUEST_MOVIE | P.REQUEST_TV,
    // invited guests: requests need approval, no 4K
    guest: P.REQUEST | P.VIEW_ISSUES | P.CREATE_ISSUES,
};
const JELLYFIN = 2; // server/constants/server.ts MediaServerType
async function session(ctx, c) {
    const key = get(ctx.env, 'SEERR_API_KEY');
    if (key) {
        c.headers['X-Api-Key'] = key;
        return;
    }
    await c.post('/api/v1/auth/jellyfin', { json: { username: envOrThrow(ctx, 'JELLYFIN_ADMIN_USER'), password: envOrThrow(ctx, 'JELLYFIN_ADMIN_PASSWORD') } });
}
export const seerrService = {
    name: 'seerr',
    async plan(ctx) {
        const s = ctx.desired.seerr;
        const c = ctx.clientFactory('seerr', s.url);
        const changes = [];
        const pub = (await c.get('/api/v1/settings/public')).body;
        const jf = hostPort(ctx.desired.jellyfin.url);
        if (!pub.initialized) {
            // Not initialised yet. If an earlier run already connected Jellyfin, a plain sign-in works; otherwise the
            // first-time sign-in (with hostname) creates Seerr's admin from the Jellyfin admin — that is a change.
            const probe = await c.post('/api/v1/auth/jellyfin', {
                json: { username: envOrThrow(ctx, 'JELLYFIN_ADMIN_USER'), password: envOrThrow(ctx, 'JELLYFIN_ADMIN_PASSWORD') },
                okStatuses: [400, 401, 403, 500],
            });
            if (probe.status >= 400) {
                changes.push(change('seerr', 'first-time setup', 'call', [`sign in with the Jellyfin admin → Seerr admin`, `media server: Jellyfin at ${jf.host}:${jf.port}`, 'then: API key, servers, libraries, users, initialize'], async () => {
                    c.cookies.clear();
                    await c.post('/api/v1/auth/jellyfin', {
                        json: { username: envOrThrow(ctx, 'JELLYFIN_ADMIN_USER'), password: envOrThrow(ctx, 'JELLYFIN_ADMIN_PASSWORD'), hostname: jf.host, port: jf.port, useSsl: false, urlBase: '', email: get(ctx.env, 'SEERR_ADMIN_EMAIL', `${get(ctx.env, 'JELLYFIN_ADMIN_USER')}@evsiu.local`), serverType: JELLYFIN },
                    });
                }));
                return changes; // apply re-plans once the admin exists
            }
        }
        else {
            await session(ctx, c);
        }
        // main settings + the API key evsiu-cinema and Maintainerr use
        const main = (await c.get('/api/v1/settings/main')).body;
        const apiKey = String(main.apiKey ?? '');
        if (apiKey && get(ctx.env, 'SEERR_API_KEY') !== apiKey) {
            changes.push(change('seerr', 'API key', 'write-env', ['SEERR_API_KEY ← Seerr Settings → General'], async () => setAndPersist(ctx.env, 'SEERR_API_KEY', apiKey)));
        }
        const wantMain = {
            applicationTitle: s.applicationTitle,
            applicationUrl: s.applicationUrl,
            defaultPermissions: ROLE_PERMISSIONS[s.defaultRole],
            defaultQuotas: { movie: { quotaLimit: s.quotas.movie.limit, quotaDays: s.quotas.movie.days }, tv: { quotaLimit: s.quotas.tv.limit, quotaDays: s.quotas.tv.days } },
            hideAvailable: false,
            partialRequestsEnabled: true,
            enableSpecialEpisodes: false,
            localLogin: true,
            mediaServerLogin: true,
            discoverRegion: s.region,
            streamingRegion: s.region,
            cacheImages: false,
        };
        const { want: setMain, diffs: mDiff } = settle(ctx, 'seerr', 'main settings', main, wantMain, {
            configured: pub.initialized,
            was: {
                applicationTitle: ['evsiu requests'],
                applicationUrl: ['https://requests.evsiu.com'],
                defaultQuotas: [{ movie: { quotaLimit: 10, quotaDays: 7 }, tv: { quotaLimit: 4, quotaDays: 7 } }],
                discoverRegion: ['US'],
                streamingRegion: ['US'],
            },
        });
        if (mDiff.length)
            changes.push(change('seerr', 'main settings', 'update', mDiff, async () => {
                await c.post('/api/v1/settings/main', { json: setMain });
            }));
        // Jellyfin connection (API key instead of the admin's password session)
        const jfKey = get(ctx.env, 'JELLYFIN_API_KEY_SEERR');
        const jset = (await c.get('/api/v1/settings/jellyfin')).body;
        const wantJf = { ip: jf.host, port: jf.port, useSsl: false, urlBase: '', externalHostname: get(ctx.env, 'JELLYFIN_PUBLIC_URL', '') };
        if (jfKey)
            wantJf.apiKey = jfKey;
        const jDiff = subsetDiff(jset, wantJf, { forceSecrets: ctx.forceSecrets });
        if (jDiff.length)
            changes.push(change('seerr', 'Jellyfin connection', 'update', jDiff, async () => {
                await c.post('/api/v1/settings/jellyfin', { json: wantJf });
            }));
        // libraries: sync from Jellyfin, enable all of them (regular + Best-quality libraries → mediaInfo.status4k)
        const libs = (await c.get('/api/v1/settings/jellyfin/library')).body;
        // only libraries that exist in Jellyfin can be synced; until the jellyfin step created them, wait
        const wantNames = ctx.state.jellyfin.libraries.map((l) => l.name);
        if (!wantNames.length)
            note(ctx, 'seerr', 'blocked', 'library sync waits for the Jellyfin libraries (jellyfin step)');
        const missing = wantNames.filter((n) => !libs.some((l) => l.name === n));
        const disabled = libs.filter((l) => wantNames.includes(l.name) && !l.enabled);
        if (missing.length) {
            changes.push(change('seerr', 'library sync', 'call', [`sync from Jellyfin, then enable: ${missing.join(', ')}`], async () => {
                await c.post('/api/v1/settings/jellyfin/library/sync');
                const after = (await c.get('/api/v1/settings/jellyfin/library')).body;
                for (const l of after.filter((x) => wantNames.includes(x.name) && !x.enabled)) {
                    await c.put(`/api/v1/settings/jellyfin/library/${encodeURIComponent(l.id)}`, { json: { enabled: true } });
                }
            }));
        }
        else if (disabled.length) {
            changes.push(change('seerr', 'libraries', 'update', disabled.map((l) => `${l.name}: enabled false → true`), async () => {
                for (const l of disabled)
                    await c.put(`/api/v1/settings/jellyfin/library/${encodeURIComponent(l.id)}`, { json: { enabled: true } });
            }));
        }
        // Radarr / Sonarr servers: regular = Best available (default), 4K = Best quality
        // the app starts every film search itself, with its checked pick first (MOVIE_SEARCH_OWNER, deploy/home/compose.yml): Seerr only adds the film
        const appSearches = ctx.desired.arrTuning.viaApp && get(ctx.env, 'MOVIE_SEARCH_OWNER', 'app').toLowerCase() === 'app';
        for (const kind of ['radarr', 'sonarr']) {
            const existing = (await c.get(`/api/v1/settings/${kind}`)).body;
            for (const inst of ctx.desired.arr.filter((a) => a.kind === kind)) {
                const name = `${kind === 'radarr' ? 'Radarr' : 'Sonarr'}${inst.is4k ? ' 4K' : ''}`;
                const profiles = ctx.state.arrQualityProfiles[inst.key] ?? [];
                const profile = profiles.find((p) => p.name === inst.qualityProfile);
                const anime = profiles.find((p) => p.name === inst.animeQualityProfile) ?? profile;
                const cur = existing.find((x) => x.name === name);
                if (!profile || !anime) {
                    note(ctx, 'seerr', 'blocked', `${name}: quality profile "${inst.qualityProfile}" not found in ${inst.key} (Recyclarr sync, then re-run)`);
                    if (!cur && ctx.mode === 'plan')
                        changes.push(change('seerr', `${kind} server ${name}`, 'create', ['after Recyclarr creates the quality profile'], async () => { }));
                    continue;
                }
                const hp = hostPort(inst.url);
                const want = {
                    name,
                    hostname: hp.host,
                    port: hp.port,
                    apiKey: envOrThrow(ctx, inst.apiKeyEnv),
                    useSsl: false,
                    baseUrl: '',
                    activeProfileId: profile.id,
                    activeProfileName: profile.name,
                    activeDirectory: inst.rootFolder,
                    is4k: inst.is4k,
                    isDefault: true,
                    externalUrl: '',
                    syncEnabled: s.syncEnabled,
                    preventSearch: appSearches && kind === 'radarr' && !inst.is4k,
                    tagRequests: false,
                    tags: [],
                };
                if (kind === 'radarr')
                    want.minimumAvailability = 'released';
                else
                    Object.assign(want, { activeAnimeProfileId: anime.id, activeAnimeProfileName: anime.name, activeAnimeDirectory: inst.rootFolder, seriesType: 'standard', animeSeriesType: 'anime', enableSeasonFolders: true, monitorNewItems: 'none' });
                if (!cur) {
                    changes.push(change('seerr', `${kind} server ${name}`, 'create', [`${hp.host}:${hp.port}`, `profile: ${profile.name}`, `root: ${inst.rootFolder}`, `4K server: ${inst.is4k}`], async () => {
                        await c.post(`/api/v1/settings/${kind}`, { json: want });
                    }));
                }
                else {
                    const old = profiles.filter((p) => inst.replaceProfiles?.includes(p.name));
                    const { want: set, diffs: d } = settle(ctx, 'seerr', `${kind} server ${name}`, cur, want, {
                        configured: pub.initialized,
                        forceSecrets: ctx.forceSecrets,
                        always: ['name', 'hostname', 'port', 'apiKey', 'useSsl', 'baseUrl', 'is4k'],
                        was: {
                            activeProfileId: old.map((p) => p.id),
                            activeProfileName: old.map((p) => p.name),
                            activeAnimeProfileId: old.map((p) => p.id),
                            activeAnimeProfileName: old.map((p) => p.name),
                            syncEnabled: [true],
                            preventSearch: [false],
                        },
                    });
                    if (d.length)
                        changes.push(change('seerr', `${kind} server ${name}`, 'update', d, async () => {
                            await c.put(`/api/v1/settings/${kind}/${cur.id}`, { json: { ...cur, ...set } });
                        }));
                }
            }
        }
        // users: import every Jellyfin user, then set role permissions
        const listed = (await c.get('/api/v1/user', { query: { take: 200, skip: 0 } })).body.results ?? [];
        const jfUsers = ctx.state.jellyfin.users;
        const toImport = jfUsers.filter((u) => !listed.some((x) => x.jellyfinUserId === u.id));
        if (toImport.length) {
            changes.push(change('seerr', 'import Jellyfin users', 'call', toImport.map((u) => `import ${u.name}`), async () => {
                await c.post('/api/v1/user/import-from-jellyfin', { json: { jellyfinUserIds: toImport.map((u) => u.id) } });
            }));
        }
        for (const u of listed) {
            if (u.id === 1)
                continue; // the owner (admin) account
            const name = u.jellyfinUsername ?? u.displayName ?? '';
            const role = s.roles[name] ?? s.defaultRole;
            const want = ROLE_PERMISSIONS[role];
            if (settle(ctx, 'seerr', 'permissions', { [name]: u.permissions }, { [name]: want }, { configured: pub.initialized, was: { [name]: [P.REQUEST] } }).diffs.length) {
                changes.push(change('seerr', `permissions ${name}`, 'update', [`role ${role}: ${u.permissions} → ${want}`], async () => {
                    await c.post(`/api/v1/user/${u.id}/settings/permissions`, { json: { permissions: want } });
                }));
            }
        }
        if (!pub.initialized) {
            changes.push(change('seerr', 'finish setup', 'call', ['POST /settings/initialize'], async () => {
                await c.post('/api/v1/settings/initialize');
            }));
        }
        return changes;
    },
};
