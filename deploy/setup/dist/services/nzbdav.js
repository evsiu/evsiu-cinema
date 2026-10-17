// NzbDav (no published API spec; checked against a schema derived from nzbdav-dev/nzbdav@0c7d8e21 (v0.6.4)
// backend/Api/Controllers/{GetConfig,UpdateConfig,IsOnboarding,CreateAccount} — specs/derived/nzbdav.json).
// The backend answers on the frontend's port 3000 for /api/* and accepts the FRONTEND_BACKEND_API_KEY as x-api-key.
import { change, note, envOrThrow } from '../framework.js';
import { deepEqual } from '../diff.js';
import { get } from '../env.js';
import { nzbdavHost } from './servarr.js';
// Queue rules from NzbDav's setup guide (docs/setup-guide.md, "Automatic Queue Management"); QueueAction enum:
// 0 DoNothing, 1 Remove, 2 RemoveAndBlocklist, 3 RemoveAndBlocklistAndSearch (backend/Config/ArrConfig.cs).
export const QUEUE_RULES = [
    { Message: 'Found matching series via grab history, but release was matched to series by ID. Automatic import is not possible.', Action: 0 },
    { Message: 'Found matching movie via grab history, but release was matched to movie by ID. Manual Import required.', Action: 0 },
    { Message: 'Episode was not found in the grabbed release.', Action: 0 },
    { Message: 'Episode was unexpected considering the folder name.', Action: 0 },
    { Message: 'Invalid season or episode.', Action: 0 },
    { Message: 'Unable to determine if file is a sample.', Action: 0 },
    { Message: 'No files found are eligible for import.', Action: 3 },
    { Message: 'No audio tracks detected.', Action: 3 },
    { Message: 'Sample.', Action: 3 },
    { Message: 'Not an upgrade for existing episode file(s).', Action: 2 },
    { Message: 'Not an upgrade for existing movie file.', Action: 2 },
    { Message: 'Not a Custom Format upgrade.', Action: 2 },
    { Message: 'Episode file already imported.', Action: 1 },
];
const SECRET_ITEMS = new Set(['webdav.pass', 'usenet.providers', 'arr.instances', 'api.key']);
export function nzbdavDesiredConfig(ctx) {
    const d = ctx.desired.nzbdav;
    const arr = ctx.desired.arr;
    const providers = {
        Providers: [
            {
                Type: 1, // Pooled
                Host: envOrThrow(ctx, 'USENET_HOST'),
                Port: Number(get(ctx.env, 'USENET_PORT', '563')),
                UseSsl: get(ctx.env, 'USENET_SSL', 'true') !== 'false',
                User: envOrThrow(ctx, 'USENET_USER'),
                Pass: envOrThrow(ctx, 'USENET_PASS'),
                MaxConnections: Number(get(ctx.env, 'USENET_CONNECTIONS', String(d.connections))),
            },
        ],
    };
    const instances = {
        RadarrInstances: arr.filter((a) => a.kind === 'radarr').map((a) => ({ Host: a.url, ApiKey: envOrThrow(ctx, a.apiKeyEnv) })),
        SonarrInstances: arr.filter((a) => a.kind === 'sonarr').map((a) => ({ Host: a.url, ApiKey: envOrThrow(ctx, a.apiKeyEnv) })),
        QueueRules: QUEUE_RULES,
    };
    return {
        'api.key': envOrThrow(ctx, 'NZBDAV_API_KEY'),
        'api.categories': d.categories.join(','),
        'api.import-strategy': 'symlinks',
        'rclone.mount-dir': d.mountDir,
        'media.library-dir': d.libraryDir,
        'repair.enable': 'true',
        'webdav.user': envOrThrow(ctx, 'NZBDAV_WEBDAV_USER'),
        'webdav.enforce-readonly': 'true',
        'usenet.providers': JSON.stringify(providers),
        'usenet.max-download-connections': String(providers.Providers[0].MaxConnections),
        'usenet.streaming-priority': String(d.streamingPriority),
        'arr.instances': JSON.stringify(instances),
    };
}
function sameValue(key, cur, want) {
    if (cur === undefined)
        return false;
    if (key === 'usenet.providers' || key === 'arr.instances') {
        try {
            return deepEqual(JSON.parse(cur), JSON.parse(want));
        }
        catch {
            return false;
        }
    }
    return cur === want;
}
export const nzbdavService = {
    name: 'nzbdav',
    async plan(ctx) {
        const base = `http://${nzbdavHost(ctx)}:${ctx.desired.nzbdav.port}`;
        const c = ctx.clientFactory('nzbdav', base, { 'x-api-key': envOrThrow(ctx, 'NZBDAV_BACKEND_API_KEY') });
        const changes = [];
        const onboarding = (await c.post('/api/is-onboarding', { form: {} })).body;
        if (onboarding.isOnboarding) {
            const user = envOrThrow(ctx, 'NZBDAV_ADMIN_USER');
            changes.push(change('nzbdav', 'admin account', 'create', [`username: ${user}`, 'password: ‹secret›'], async () => {
                await c.post('/api/create-account', { form: { username: user, password: envOrThrow(ctx, 'NZBDAV_ADMIN_PASSWORD'), type: 'admin' } });
            }));
        }
        const want = nzbdavDesiredConfig(ctx);
        const keys = [...Object.keys(want), 'webdav.pass'];
        const cur = (await c.post('/api/get-config', { form: { 'config-keys': keys } })).body;
        const current = new Map((cur.configItems ?? []).map((i) => [i.configName, i.configValue]));
        const update = {};
        const details = [];
        for (const [k, v] of Object.entries(want)) {
            if (!sameValue(k, current.get(k), v)) {
                update[k] = v;
                details.push(SECRET_ITEMS.has(k) ? `${k}: ‹secret›` : `${k}: ${current.get(k) ?? '(unset)'} → ${v}`);
            }
        }
        // webdav.pass is stored as a hash: only (re)send it when unset or when --force-secrets is given
        if (!current.get('webdav.pass') || ctx.forceSecrets) {
            update['webdav.pass'] = envOrThrow(ctx, 'NZBDAV_WEBDAV_PASSWORD');
            details.push('webdav.pass: ‹secret›');
        }
        if (details.length) {
            changes.push(change('nzbdav', 'settings', 'update', details, async () => {
                await c.post('/api/update-config', { form: update });
            }));
        }
        note(ctx, 'nzbdav', 'info', `rclone mounts ${base} WebDAV at ${ctx.desired.nzbdav.mountDir}; arrs add it as SABnzbd ${nzbdavHost(ctx)}:${ctx.desired.nzbdav.port}`);
        return changes;
    },
};
