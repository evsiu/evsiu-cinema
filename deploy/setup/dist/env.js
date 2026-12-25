// .env handling: parse, look up, and write back generated values without disturbing comments or order.
// Secrets never leave this module in logs: every value whose key looks secret is registered with the redactor.
import { readFileSync, writeFileSync, existsSync, chmodSync, renameSync, unlinkSync } from 'node:fs';
import { registerSecret } from './log.js';
// names that hold secrets end in one of these (apiKey, api_key, WIREGUARD_PRIVATE_KEY, password, USENET_PASS, …)
const SECRET_KEY = /(key|pass|password|passwd|secret|token|obscured|cookie)$/i;
export function isSecretKey(key) {
    return SECRET_KEY.test(key);
}
export function parseEnv(text) {
    const out = new Map();
    for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line || line.startsWith('#'))
            continue;
        const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
        if (!m)
            continue;
        const key = m[1];
        let value = m[2];
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
            const quote = value[0];
            value = value.slice(1, -1);
            if (quote === '"')
                value = value.replace(/\\n/g, '\n').replace(/\\"/g, '"').replace(/\\\\/g, '\\');
            else
                value = value.replace(/\\'/g, "'");
        }
        else if (value.startsWith('#')) {
            value = ''; // "KEY=   # comment": empty here — but docker compose reads "# comment" as the value (seed warns)
        }
        else {
            // strip inline comments only when preceded by whitespace (a # inside a value stays)
            const hash = value.search(/\s#/);
            if (hash >= 0)
                value = value.slice(0, hash).trim();
        }
        out.set(key, value);
    }
    return out;
}
export function loadEnv(path, processEnv = process.env) {
    const lines = path && existsSync(path) ? readFileSync(path, 'utf8').split(/\r?\n/) : [];
    const values = parseEnv(lines.join('\n'));
    // process env wins over the file only for keys the file leaves empty (lets CI / tests inject)
    for (const [k, v] of Object.entries(processEnv)) {
        if (v === undefined)
            continue;
        if (!values.has(k) || values.get(k) === '') {
            if (k.startsWith('EVSIU_') || values.has(k))
                values.set(k, v);
        }
    }
    for (const [k, v] of values)
        if (v && isSecretKey(k))
            registerSecret(v);
    return { path, values, lines };
}
export function get(env, key, fallback) {
    const v = env.values.get(key);
    if (v === undefined || v === '') {
        if (fallback !== undefined)
            return fallback;
        return '';
    }
    return v;
}
export function require_(env, key) {
    const v = get(env, key);
    if (!v)
        throw new MissingEnvError(key);
    return v;
}
export class MissingEnvError extends Error {
    key;
    constructor(key) {
        super(`${key} is not set in .env`);
        this.key = key;
    }
}
// single quotes: docker compose reads the same file and fills in $NAME inside double quotes (deploy/home/install.sh writes the same form)
function quoteIfNeeded(v) {
    return /[\s#"'$`]/.test(v) ? `'${v.replace(/'/g, "\\'")}'` : v;
}
/** Set KEY=value in memory and (when the env has a file) persist it atomically with mode 600. */
export function setAndPersist(env, key, value) {
    env.values.set(key, value);
    if (isSecretKey(key))
        registerSecret(value);
    if (!env.path)
        return;
    const line = `${key}=${quoteIfNeeded(value)}`;
    const idx = env.lines.findIndex((l) => new RegExp(`^\\s*(?:export\\s+)?${key}\\s*=`).test(l));
    if (idx >= 0)
        env.lines[idx] = line;
    else {
        if (env.lines.length && env.lines[env.lines.length - 1] === '')
            env.lines.splice(env.lines.length - 1, 0, line);
        else
            env.lines.push(line);
    }
    const tmp = `${env.path}.tmp-${process.pid}`;
    writeFileSync(tmp, env.lines.join('\n'), { mode: 0o600 });
    try {
        renameSync(tmp, env.path);
    }
    catch {
        // .env bind-mounted as a single file: rename onto a mount point fails, write in place instead
        writeFileSync(env.path, env.lines.join('\n'), { mode: 0o600 });
        try {
            unlinkSync(tmp);
        }
        catch {
            /* ignore */
        }
    }
    chmodSync(env.path, 0o600);
}
