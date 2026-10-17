// `evsiu-setup seed`: run once BEFORE the first `docker compose up`. Fills empty secrets in .env with random values,
// derives rclone's obscured WebDAV password, and pre-writes qBittorrent.conf (WebUI user + PBKDF2 password hash,
// interface tun0) so the very first start is already locked down. Never prints a secret.
import { randomBytes, pbkdf2Sync, createCipheriv, createDecipheriv, timingSafeEqual } from 'node:crypto';
import { existsSync, mkdirSync, writeFileSync, readFileSync, chownSync } from 'node:fs';
import { dirname } from 'node:path';
import { get, setAndPersist } from './env.js';
import { out } from './log.js';
const HEX32 = () => randomBytes(16).toString('hex');
const HEX64 = () => randomBytes(32).toString('hex');
const PASSWORD = () => randomBytes(18).toString('base64url');
export const GENERATED = {
    RADARR_API_KEY: HEX32,
    RADARR_4K_API_KEY: HEX32,
    SONARR_API_KEY: HEX32,
    SONARR_4K_API_KEY: HEX32,
    PROWLARR_API_KEY: HEX32,
    NZBDAV_API_KEY: HEX32,
    NZBDAV_BACKEND_API_KEY: HEX64,
    NZBDAV_WEBDAV_PASSWORD: PASSWORD,
    NZBDAV_ADMIN_PASSWORD: PASSWORD,
    QBIT_PASSWORD: PASSWORD,
    JELLYFIN_ADMIN_PASSWORD: PASSWORD,
    CLEANUPARR_PASSWORD: PASSWORD,
};
// rclone fs/config/obscure/obscure.go (v1.75.2): AES-256-CTR with this fixed key, random IV, base64 RawURL
const RCLONE_KEY = Buffer.from([
    0x9c, 0x93, 0x5b, 0x48, 0x73, 0x0a, 0x55, 0x4d, 0x6b, 0xfd, 0x7c, 0x63, 0xc8, 0x86, 0xa9, 0x2b,
    0xd3, 0x90, 0x19, 0x8e, 0xb8, 0x12, 0x8a, 0xfb, 0xf4, 0xde, 0x16, 0x2b, 0x8b, 0x95, 0xf6, 0x38,
]);
export function rcloneObscure(plain, iv = randomBytes(16)) {
    const c = createCipheriv('aes-256-ctr', RCLONE_KEY, iv);
    const enc = Buffer.concat([c.update(Buffer.from(plain, 'utf8')), c.final()]);
    return Buffer.concat([iv, enc]).toString('base64url');
}
export function rcloneReveal(obscured) {
    const buf = Buffer.from(obscured, 'base64url');
    const d = createDecipheriv('aes-256-ctr', RCLONE_KEY, buf.subarray(0, 16));
    return Buffer.concat([d.update(buf.subarray(16)), d.final()]).toString('utf8');
}
// qBittorrent src/base/utils/password.cpp (release-5.2.4): PBKDF2-HMAC-SHA512, 100000 iterations, 16-byte salt,
// 64-byte key, stored as "<salt b64>:<key b64>" in WebUI\Password_PBKDF2="@ByteArray(...)"
export function qbitPasswordHash(password, salt = randomBytes(16)) {
    const key = pbkdf2Sync(password, salt, 100_000, 64, 'sha512');
    return `${salt.toString('base64')}:${key.toString('base64')}`;
}
export function qbitVerify(password, stored) {
    const [s, k] = stored.split(':');
    if (!s || !k)
        return false;
    const want = Buffer.from(k, 'base64');
    const got = pbkdf2Sync(password, Buffer.from(s, 'base64'), 100_000, want.length, 'sha512');
    return got.length === want.length && timingSafeEqual(got, want);
}
export function qbitConf(user, hash, savePath, iface) {
    return [
        '[BitTorrent]',
        `Session\\Interface=${iface}`,
        `Session\\InterfaceName=${iface}`,
        `Session\\DefaultSavePath=${savePath}`,
        'Session\\Port=6881',
        'Session\\QueueingSystemEnabled=true',
        '',
        '[LegalNotice]',
        'Accepted=true',
        '',
        '[Preferences]',
        'Connection\\UPnP=false',
        `WebUI\\Username=${user}`,
        `WebUI\\Password_PBKDF2="@ByteArray(${hash})"`,
        'WebUI\\Port=8080',
        'WebUI\\LocalHostAuth=true',
        'WebUI\\CSRFProtection=true',
        'WebUI\\UseUPnP=false',
        '',
    ].join('\n');
}
export function seed(env, appdataDir, opts) {
    const res = { generated: [], wrote: [], notes: [] };
    for (const [k, gen] of Object.entries(GENERATED)) {
        if (!get(env, k)) {
            setAndPersist(env, k, gen());
            res.generated.push(k);
        }
    }
    if (!get(env, 'NZBDAV_WEBDAV_USER')) {
        setAndPersist(env, 'NZBDAV_WEBDAV_USER', 'rclone');
        res.generated.push('NZBDAV_WEBDAV_USER');
    }
    const pass = get(env, 'NZBDAV_WEBDAV_PASSWORD');
    const obs = get(env, 'RCLONE_NZBDAV_PASS_OBSCURED');
    let ok = false;
    try {
        ok = !!obs && rcloneReveal(obs) === pass;
    }
    catch {
        ok = false;
    }
    if (!ok) {
        setAndPersist(env, 'RCLONE_NZBDAV_PASS_OBSCURED', rcloneObscure(pass));
        res.generated.push('RCLONE_NZBDAV_PASS_OBSCURED');
    }
    const conf = `${appdataDir.replace(/\/+$/, '')}/qbittorrent/qBittorrent/qBittorrent.conf`;
    const user = get(env, 'QBIT_USER', 'evsiu');
    if (!get(env, 'QBIT_USER'))
        setAndPersist(env, 'QBIT_USER', user);
    if (!existsSync(conf)) {
        mkdirSync(dirname(conf), { recursive: true });
        writeFileSync(conf, qbitConf(user, qbitPasswordHash(get(env, 'QBIT_PASSWORD')), opts.savePath, opts.iface), { mode: 0o600 });
        // the setup container runs as root; qBittorrent (linuxserver) runs as PUID:PGID
        if (process.getuid?.() === 0) {
            const uid = Number(get(env, 'PUID', '568'));
            const gid = Number(get(env, 'PGID', '568'));
            for (const p of [dirname(dirname(conf)), dirname(conf), conf])
                chownSync(p, uid, gid);
        }
        res.wrote.push(conf);
    }
    else {
        const m = /WebUI\\Password_PBKDF2="@ByteArray\(([^)]+)\)"/.exec(readFileSync(conf, 'utf8'));
        if (!m || !qbitVerify(get(env, 'QBIT_PASSWORD'), m[1])) {
            res.notes.push(`${conf} exists with a different WebUI password: stop qbittorrent, delete the file (or the Password_PBKDF2 line) and run seed again — or set QBIT_PASSWORD to the current password`);
        }
    }
    for (const k of res.generated)
        out(`  + ${k} generated (stored in .env, mode 600)`);
    for (const f of res.wrote)
        out(`  + wrote ${f}`);
    for (const n of res.notes)
        out(`  ! ${n}`);
    if (!res.generated.length && !res.wrote.length)
        out('  = nothing to seed: every secret is set and qBittorrent.conf matches');
    return res;
}
