// qBittorrent WebUI API v2 (no OpenAPI document is published; requests are checked against a schema generated
// from the official wiki page "WebUI API (qBittorrent 5.0)" — scripts/derive-qbittorrent-spec.mjs).
// The WebUI is reached through Gluetun (network_mode: service:gluetun), and the client is bound to tun0.
import { change, envOrThrow } from '../framework.js';
import { subsetDiff } from '../diff.js';
export function qbitPreferences(ctx) {
    const q = ctx.desired.qbittorrent;
    return {
        current_network_interface: q.interface, // kill switch #2: no tun0, no traffic (Gluetun's firewall is #1)
        save_path: q.savePath,
        temp_path_enabled: false,
        auto_tmm_enabled: true,
        torrent_changed_tmm_enabled: true,
        category_changed_tmm_enabled: true,
        save_path_changed_tmm_enabled: true,
        preallocate_all: false,
        incomplete_files_ext: true,
        queueing_enabled: true,
        max_active_downloads: q.maxActiveDownloads,
        max_active_torrents: q.maxActiveTorrents,
        max_active_uploads: q.maxActiveUploads,
        dont_count_slow_torrents: true,
        max_connec: q.maxConnections,
        max_ratio_enabled: true,
        max_ratio: q.maxRatio,
        max_seeding_time_enabled: true,
        max_seeding_time: q.maxSeedingMinutes,
        max_ratio_act: 0,
        upnp: false, // Mullvad has no port forwarding; UPnP on the LAN router must stay off
        random_port: false,
        web_ui_upnp: false,
        encryption: 0,
        dht: true,
        pex: true,
        lsd: false,
        bypass_local_auth: false,
        bypass_auth_subnet_whitelist_enabled: false,
        resolve_peer_countries: false,
    };
}
export const qbittorrentService = {
    name: 'qbittorrent',
    async plan(ctx) {
        const q = ctx.desired.qbittorrent;
        const c = ctx.clientFactory('qbittorrent', q.url);
        const login = await c.post('/api/v2/auth/login', { form: { username: envOrThrow(ctx, 'QBIT_USER'), password: envOrThrow(ctx, 'QBIT_PASSWORD') } });
        if (typeof login.body !== 'string' || !login.body.startsWith('Ok')) {
            throw new Error('qbittorrent: login refused — the WebUI password in qBittorrent.conf does not match QBIT_PASSWORD (run `evsiu-setup seed` before the first start, or set it in the WebUI)');
        }
        const changes = [];
        const prefs = (await c.get('/api/v2/app/preferences')).body;
        const want = qbitPreferences(ctx);
        const diffs = subsetDiff(prefs, want);
        if (diffs.length) {
            changes.push(change('qbittorrent', 'preferences', 'update', diffs, async () => {
                const subset = Object.fromEntries(diffs.map((d) => [d.path, want[d.path]]));
                await c.post('/api/v2/app/setPreferences', { form: { json: JSON.stringify(subset) } });
            }));
        }
        const cats = (await c.get('/api/v2/torrents/categories')).body;
        for (const [name, savePath] of Object.entries(q.categories)) {
            const cur = cats[name];
            if (!cur) {
                changes.push(change('qbittorrent', `category ${name}`, 'create', [`savePath: ${savePath}`], async () => {
                    await c.post('/api/v2/torrents/createCategory', { form: { category: name, savePath } });
                }));
            }
            else if (cur.savePath.replace(/\/+$/, '') !== savePath) {
                changes.push(change('qbittorrent', `category ${name}`, 'update', [`savePath: ${cur.savePath} → ${savePath}`], async () => {
                    await c.post('/api/v2/torrents/editCategory', { form: { category: name, savePath } });
                }));
            }
        }
        return changes;
    },
};
