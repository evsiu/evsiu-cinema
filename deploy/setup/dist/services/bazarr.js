// Bazarr 1.6 (no published spec: POST /api/system/settings is hidden from Bazarr's runtime Swagger; checked against a
// schema derived from morpheus65535/bazarr@bfe4593b bazarr/api/system/settings.py + app/config.py validators —
// specs/derived/bazarr.json). Bazarr supports one Radarr and one Sonarr: it serves the Play-now instances.
import { change, note, readKeyFromFile, hostPort, envOrThrow } from '../framework.js';
import { subsetDiff } from '../diff.js';
import { get, setAndPersist } from '../env.js';
export function resolveBazarrKey(ctx) {
    const fromEnv = get(ctx.env, 'BAZARR_API_KEY');
    if (fromEnv)
        return fromEnv;
    const fromFile = readKeyFromFile(ctx, 'bazarr/config/config.yaml', 'yaml', 'apikey', 'auth');
    if (fromFile && ctx.mode === 'apply')
        setAndPersist(ctx.env, 'BAZARR_API_KEY', fromFile);
    else if (fromFile)
        ctx.env.values.set('BAZARR_API_KEY', fromFile);
    return fromFile ?? '';
}
export const bazarrService = {
    name: 'bazarr',
    async plan(ctx) {
        const b = ctx.desired.bazarr;
        const key = resolveBazarrKey(ctx);
        if (!key)
            throw new Error('bazarr: BAZARR_API_KEY not in .env and bazarr/config/config.yaml not readable under the appdata mount');
        const c = ctx.clientFactory('bazarr', b.url, { 'X-API-KEY': key });
        const changes = [];
        const s = (await c.get('/api/system/settings')).body;
        const radarr = ctx.desired.arr.find((a) => a.key === 'radarr');
        const sonarr = ctx.desired.arr.find((a) => a.key === 'sonarr');
        const r = hostPort(radarr.url);
        const so = hostPort(sonarr.url);
        const osUser = get(ctx.env, 'OPENSUBTITLES_USER');
        // No account needed: Gestdown for shows, YIFY for films. (Podnapisi left Bazarr in 1.6; a name it doesn't know finds nothing.)
        const providers = [...(osUser ? ['opensubtitlescom'] : []), 'gestdown', 'yifysubtitles'];
        // Bazarr itself rewrites "/" as "" once it has talked to Radarr/Sonarr: both mean "no path".
        const root = (section) => (s[section]?.base_url === '' ? '' : '/');
        const want = {
            general: {
                use_radarr: true,
                use_sonarr: true,
                serie_default_enabled: true,
                serie_default_profile: 1,
                movie_default_enabled: true,
                movie_default_profile: 1,
                enabled_providers: providers,
            },
            radarr: { ip: r.host, port: r.port, base_url: root('radarr'), ssl: false, apikey: envOrThrow(ctx, radarr.apiKeyEnv) },
            sonarr: { ip: so.host, port: so.port, base_url: root('sonarr'), ssl: false, apikey: envOrThrow(ctx, sonarr.apiKeyEnv) },
            ...(osUser ? { opensubtitlescom: { username: osUser, password: envOrThrow(ctx, 'OPENSUBTITLES_PASSWORD') } } : {}),
        };
        const diffs = subsetDiff(s, want, { forceSecrets: ctx.forceSecrets, unorderedArrays: true });
        const profiles = (await c.get('/api/system/languages/profiles')).body;
        const needProfile = !profiles.some((p) => p.profileId === 1);
        const form = {};
        for (const d of diffs) {
            const [section, k] = d.path.split('.');
            const v = d.to;
            form[`settings-${section}-${k}`] = Array.isArray(v) ? v.map(String) : String(v);
        }
        if (needProfile) {
            form['languages-enabled'] = b.languages;
            form['languages-profiles'] = JSON.stringify([
                {
                    profileId: 1,
                    name: b.languages.join(' + ').toUpperCase(),
                    cutoff: null,
                    items: b.languages.map((code, i) => ({ id: i + 1, language: code, audio_exclude: 'False', audio_only_include: 'False', hi: 'False', forced: 'False' })),
                    mustContain: [],
                    mustNotContain: [],
                    originalFormat: 0,
                    tag: null,
                },
            ]);
        }
        if (Object.keys(form).length) {
            const details = [...diffs.map((d) => `${d.path}: ${d.secret ? '‹secret›' : JSON.stringify(d.to)}`), ...(needProfile ? [`language profile 1: ${b.languages.join(', ')}`] : [])];
            changes.push(change('bazarr', 'settings', 'update', details, async () => {
                await c.post('/api/system/settings', { form });
            }));
        }
        if (!osUser)
            note(ctx, 'bazarr', 'manual', 'subtitle providers: Gestdown (shows) and YIFY (films) are on; set OPENSUBTITLES_USER/PASSWORD in .env for OpenSubtitles.com (free account). The "embedded subtitles" provider stays off: it reads whole files through Usenet.');
        return changes;
    },
};
