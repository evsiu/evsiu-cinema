// Plan/apply framework. A service's plan() reads current state (GETs only) and returns Changes; apply runs
// each Change's run() and then plans again to confirm the service converged (no remaining diff).
import { readFileSync, existsSync } from 'node:fs';
import { get, MissingEnvError } from './env.js';
import { Client } from './http.js';
import { describeDiffs } from './diff.js';
export function newState() {
    return { jellyfin: { ready: false, libraries: [], users: [] }, arrQualityProfiles: {}, arrTags: {} };
}
export function defaultClientFactory(service, baseUrl, headers) {
    return new Client({ service, baseUrl, headers });
}
export function change(service, resource, action, details, run) {
    const d = details.length && typeof details[0] !== 'string' ? describeDiffs(details) : details;
    return { service, resource, action, details: d, run };
}
export function note(ctx, service, level, text) {
    if (!ctx.notes.some((n) => n.service === service && n.text === text))
        ctx.notes.push({ service, level, text });
}
export function envOrThrow(ctx, key) {
    const v = get(ctx.env, key);
    if (!v)
        throw new MissingEnvError(key);
    return v;
}
/** Read an XML element (config.xml) or a YAML-ish "key: value" under a section from a file in appdata. */
export function readKeyFromFile(ctx, relPath, kind, key, section) {
    const p = `${ctx.appdataDir.replace(/\/+$/, '')}/${relPath}`;
    if (!existsSync(p))
        return null;
    const text = readFileSync(p, 'utf8');
    if (kind === 'xml') {
        const m = new RegExp(`<${key}>([^<]+)</${key}>`).exec(text);
        return m ? m[1].trim() : null;
    }
    let inSection = !section;
    for (const line of text.split(/\r?\n/)) {
        if (section && /^\S/.test(line))
            inSection = line.trim() === `${section}:`;
        if (!inSection)
            continue;
        const m = new RegExp(`^\\s+${key}:\\s*(.+)$`).exec(line) ?? (section ? null : new RegExp(`^${key}:\\s*(.+)$`).exec(line));
        if (m)
            return m[1].trim().replace(/^['"]|['"]$/g, '');
    }
    return null;
}
/** "host:port" parts of a service URL */
export function hostPort(url) {
    const u = new URL(url);
    const ssl = u.protocol === 'https:';
    return { host: u.hostname, port: Number(u.port || (ssl ? 443 : 80)), ssl, base: u.pathname.replace(/\/+$/, '') };
}
