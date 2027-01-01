// Bazarr 1.6 (no published spec: POST /api/system/settings is hidden from Bazarr's runtime Swagger; checked against a
// schema derived from morpheus65535/bazarr@bfe4593b bazarr/api/system/settings.py + app/config.py validators —
// specs/derived/bazarr.json). Bazarr supports one Radarr and one Sonarr: it serves the Play-now instances.
import { change, note, readKeyFromFile, hostPort, envOrThrow } from '../framework.js';
import { subsetDiff } from '../diff.js';
import { get, setAndPersist } from '../env.js';
import { settle } from '../choices.js';
/** the profile with every language. The app puts a title on it while somebody looks for another language (server/src/pipeline/subrequests.ts);
 *  new titles get profile 1, English: Bazarr takes a title's languages in no fixed order, and all 48 of one film used up OpenSubtitles.com's
 *  20 downloads a day before English had its turn (30 Dec 2026). The app asks for the languages people here watch in */
const EVERYTHING = 'Everything';
/** subf2m answers only a browser */
const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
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
        // sources that need no account; OpenSubtitles.com with a login. (Podnapisi left Bazarr in 1.6; a name it doesn't know finds nothing.)
        const withLogin = (free) => [...(osUser ? ['opensubtitlescom'] : []), ...free];
        const providers = withLogin(b.providers);
        const profiles = (await c.get('/api/system/languages/profiles')).body;
        const needProfile = !profiles.some((p) => p.profileId === 1);
        const every = b.everyLanguage ? profiles.find((p) => p.name === EVERYTHING) : undefined;
        // made once: an owner who removed it doesn't get it back
        const needEvery = b.everyLanguage && !every && !ctx.choices?.get('bazarr/languages', EVERYTHING);
        if (every && ctx.mode === 'apply')
            ctx.choices?.remember('bazarr/languages', { [EVERYTHING]: true });
        const everyId = every?.profileId ?? (needEvery ? Math.max(1, ...profiles.map((p) => p.profileId)) + 1 : undefined);
        const titleProfile = 1;
        // Bazarr itself rewrites "/" as "" once it has talked to Radarr/Sonarr: both mean "no path".
        const root = (section) => (s[section]?.base_url === '' ? '' : '/');
        const { want: general } = settle(ctx, 'bazarr', 'general', s.general ?? {}, {
            use_radarr: true,
            use_sonarr: true,
            serie_default_enabled: true,
            serie_default_profile: titleProfile,
            movie_default_enabled: true,
            movie_default_profile: titleProfile,
            enabled_providers: providers,
            // a title only stays for days: no waiting longer after each try that found nothing
            ...(b.everyLanguage ? { adaptive_searching: false } : {}),
        }, {
            configured: !needProfile,
            unorderedArrays: true,
            was: {
                ...(everyId ? { serie_default_profile: [everyId], movie_default_profile: [everyId] } : {}),
                enabled_providers: [['podnapisi'], ['gestdown', 'yifysubtitles']].flatMap((free) => [free, ['opensubtitlescom', ...free]]),
                adaptive_searching: [true],
            },
            always: ['use_radarr', 'use_sonarr'],
        });
        const want = {
            general,
            ...(providers.includes('subf2m') && !s.subf2m?.user_agent ? { subf2m: { user_agent: BROWSER } } : {}),
            radarr: { ip: r.host, port: r.port, base_url: root('radarr'), ssl: false, apikey: envOrThrow(ctx, radarr.apiKeyEnv) },
            sonarr: { ip: so.host, port: so.port, base_url: root('sonarr'), ssl: false, apikey: envOrThrow(ctx, sonarr.apiKeyEnv) },
            ...(osUser ? { opensubtitlescom: { username: osUser, password: envOrThrow(ctx, 'OPENSUBTITLES_PASSWORD') } } : {}),
        };
        const diffs = subsetDiff(s, want, { forceSecrets: ctx.forceSecrets, unorderedArrays: true });
        const form = {};
        for (const d of diffs) {
            const [section, k] = d.path.split('.');
            const v = d.to;
            form[`settings-${section}-${k}`] = Array.isArray(v) ? v.map(String) : String(v);
        }
        if (needProfile || needEvery) {
            const first = b.everyLanguage ? ['en'] : b.languages;
            const inUse = profiles.flatMap((p) => (p.items ?? []).map((i) => i.language).filter((l) => !!l));
            form['languages-enabled'] = [...new Set([...inUse, ...first, ...(needEvery ? b.languages : [])])];
            const profile = (profileId, name, languages) => ({
                profileId,
                name,
                cutoff: null,
                items: languages.map((code, i) => ({ id: i + 1, language: code, audio_exclude: 'False', audio_only_include: 'False', hi: 'False', forced: 'False' })),
                mustContain: [],
                mustNotContain: [],
                originalFormat: 0,
                tag: null,
            });
            // the form replaces the whole list: the profiles that are there go back in as they are
            form['languages-profiles'] = JSON.stringify([
                ...profiles,
                ...(needProfile ? [profile(1, first.join(' + ').toUpperCase(), first)] : []),
                ...(needEvery ? [profile(everyId, EVERYTHING, b.languages)] : []),
            ]);
        }
        if (Object.keys(form).length) {
            const details = [...diffs.map((d) => `${d.path}: ${d.secret ? '‹secret›' : JSON.stringify(d.to)}`), ...(needProfile ? ['language profile 1'] : []), ...(needEvery ? [`language profile ${EVERYTHING}: ${b.languages.length} languages`] : [])];
            changes.push(change('bazarr', 'settings', 'update', details, async () => {
                await c.post('/api/system/settings', { form });
            }));
        }
        if (!osUser)
            note(ctx, 'bazarr', 'manual', `subtitle providers: ${b.providers.join(', ')} are on; set OPENSUBTITLES_USER/PASSWORD in .env for OpenSubtitles.com (free account). The "embedded subtitles" provider stays off: it reads whole files through Usenet.`);
        return changes;
    },
};
