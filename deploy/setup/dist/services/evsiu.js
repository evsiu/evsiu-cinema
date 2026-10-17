// evsiu Cinema itself: nothing to configure over HTTP — it reads .env. This step writes the values the other steps
// discovered (pre-warm tag ids) and checks /healthz (the BFF's own route; no OpenAPI document exists for it).
import { change, note } from '../framework.js';
import { get, setAndPersist } from '../env.js';
export const evsiuService = {
    name: 'evsiu-cinema',
    async plan(ctx) {
        const changes = [];
        const wanted = [
            ['PREWARM_TAG_RADARR', ctx.state.arrTags['radarr']?.['prewarm']],
            ['PREWARM_TAG_SONARR', ctx.state.arrTags['sonarr']?.['prewarm']],
            ['PREWARM_TAG_RADARR_4K', ctx.state.arrTags['radarr-4k']?.['prewarm']],
            ['PREWARM_TAG_SONARR_4K', ctx.state.arrTags['sonarr-4k']?.['prewarm']],
        ];
        let wrote = false;
        for (const [k, id] of wanted) {
            if (id === undefined) {
                if (ctx.mode === 'plan')
                    changes.push(change('evsiu-cinema', k, 'write-env', ['tag id from Radarr/Sonarr once the "prewarm" tag exists'], async () => { }));
                continue;
            }
            if (get(ctx.env, k) !== String(id)) {
                wrote = true;
                changes.push(change('evsiu-cinema', k, 'write-env', [`${k}=${id}`], async () => setAndPersist(ctx.env, k, String(id))));
            }
        }
        for (const k of ['JELLYFIN_API_KEY', 'SEERR_API_KEY', 'RADARR_API_KEY', 'SONARR_API_KEY']) {
            if (!get(ctx.env, k))
                note(ctx, 'evsiu-cinema', 'blocked', `${k} not in .env yet`);
        }
        if (wrote)
            note(ctx, 'evsiu-cinema', 'manual', 'restart the BFF to pick up the new .env values: docker compose up -d evsiu-cinema');
        try {
            const c = ctx.clientFactory('evsiu-cinema', ctx.desired.evsiu.url);
            await c.get('/healthz');
        }
        catch {
            note(ctx, 'evsiu-cinema', 'warn', 'evsiu-cinema /healthz not answering (image not built yet? docker compose build evsiu-cinema)');
        }
        return changes;
    },
};
