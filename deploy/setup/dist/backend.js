import { get } from './env.js';
export function backendName(env) {
    const v = get(env, 'USENET_BACKEND', 'nzbdav').toLowerCase();
    if (v !== 'nzbdav' && v !== 'altmount')
        throw new Error(`USENET_BACKEND must be nzbdav or altmount (got "${v}")`);
    return v;
}
export function backend(env, d) {
    if (backendName(env) === 'altmount') {
        const u = new URL(d.altmount.url);
        return {
            name: 'altmount',
            label: 'AltMount',
            otherLabel: 'NzbDav',
            host: u.hostname,
            port: Number(u.port || 80),
            urlBase: '/sabnzbd',
            apiKeyEnv: 'ALTMOUNT_API_KEY',
            sportarrType: 5,
            davUrl: `${d.altmount.url.replace(/\/+$/, '')}/webdav/`,
            davUserEnv: 'ALTMOUNT_WEBDAV_USER',
            davPassEnv: 'ALTMOUNT_WEBDAV_PASSWORD',
            mountDir: d.altmount.mountDir,
            profiles: ['altmount'],
        };
    }
    const host = get(env, 'NZBDAV_HOST', 'nzbdav');
    return {
        name: 'nzbdav',
        label: 'NzbDav',
        otherLabel: 'AltMount',
        host,
        port: d.nzbdav.port,
        urlBase: '',
        apiKeyEnv: 'NZBDAV_API_KEY',
        sportarrType: 9,
        davUrl: `http://${host}:${d.nzbdav.port}/`,
        davUserEnv: 'NZBDAV_WEBDAV_USER',
        davPassEnv: 'NZBDAV_WEBDAV_PASSWORD',
        mountDir: d.nzbdav.mountDir,
        profiles: ['usenet-direct', 'usenet-vpn'],
    };
}
/** COMPOSE_PROFILES must run exactly the selected backend; returns a problem description or null */
export function profileMismatch(env, b) {
    const raw = get(env, 'COMPOSE_PROFILES');
    if (!raw)
        return null;
    const profiles = raw.split(',').map((s) => s.trim());
    const usenet = profiles.filter((p) => ['usenet-direct', 'usenet-vpn', 'altmount'].includes(p));
    if (usenet.length !== 1)
        return `COMPOSE_PROFILES has ${usenet.length ? usenet.join(' + ') : 'no Usenet profile'}: use exactly one of ${b.profiles.join(' / ')} for USENET_BACKEND=${b.name}`;
    if (!b.profiles.includes(usenet[0]))
        return `COMPOSE_PROFILES runs ${usenet[0]} but USENET_BACKEND=${b.name}: use ${b.profiles.join(' or ')}`;
    return null;
}
