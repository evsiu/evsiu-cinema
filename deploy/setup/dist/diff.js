// Desired-vs-current comparison. Only the keys the CLI owns are compared ("subset" semantics), so settings a
// person changed by hand elsewhere are left alone. Masked secrets ("********") cannot be compared and are
// treated as equal unless --force-secrets is given.
import { isSecretKey } from './env.js';
export function isMasked(v) {
    // Servarr: "********"; Cleanuparr: "••••••••" (SensitiveDataHelper.Placeholder); prefix-masked keys ("ab12****")
    return typeof v === 'string' && (/^[*•]{4,}$/.test(v) || v === '‹redacted›' || /^[a-f0-9]{2,8}[*•]{4,}$/i.test(v));
}
function isPlainObject(v) {
    return typeof v === 'object' && v !== null && !Array.isArray(v);
}
export function deepEqual(a, b, unordered = false) {
    if (a === b)
        return true;
    if (typeof a === 'number' && typeof b === 'string')
        return String(a) === b;
    if (typeof a === 'string' && typeof b === 'number')
        return a === String(b);
    if (Array.isArray(a) && Array.isArray(b)) {
        if (a.length !== b.length)
            return false;
        if (unordered && a.every((x) => typeof x !== 'object')) {
            const sa = [...a].map(String).sort();
            const sb = [...b].map(String).sort();
            return sa.every((x, i) => x === sb[i]);
        }
        return a.every((x, i) => deepEqual(x, b[i], unordered));
    }
    if (isPlainObject(a) && isPlainObject(b)) {
        const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
        for (const k of keys)
            if (!deepEqual(a[k], b[k], unordered))
                return false;
        return true;
    }
    // null vs "" vs undefined are the same "unset" for settings purposes
    const empty = (x) => x === null || x === undefined || x === '';
    return empty(a) && empty(b);
}
export function subsetDiff(current, desired, opts = {}, path = '') {
    if (isPlainObject(desired)) {
        const cur = isPlainObject(current) ? current : {};
        const out = [];
        for (const [k, v] of Object.entries(desired)) {
            if (v === undefined)
                continue;
            out.push(...subsetDiff(cur[k], v, opts, path ? `${path}.${k}` : k));
        }
        return out;
    }
    const key = path.split('.').pop() ?? path;
    const secret = isSecretKey(key);
    if (secret && isMasked(current) && !opts.forceSecrets)
        return [];
    if (deepEqual(current, desired, opts.unorderedArrays))
        return [];
    return [{ path, from: current, to: desired, secret }];
}
export function fieldsDiff(current, desired, opts = {}) {
    const out = [];
    const byName = new Map((current ?? []).map((f) => [f.name, f]));
    for (const [name, want] of Object.entries(desired)) {
        const f = byName.get(name);
        const secret = isSecretKey(name) || (f?.privacy !== undefined && f.privacy !== 'normal' && f.privacy !== 'userName');
        if (secret && isMasked(f?.value) && !opts.forceSecrets)
            continue;
        if (!deepEqual(f?.value, want, true))
            out.push({ path: `fields.${name}`, from: f?.value, to: want, secret });
    }
    return out;
}
export function applyFields(template, desired) {
    const names = new Set(template.map((f) => f.name));
    const out = template.map((f) => (f.name in desired ? { ...f, value: desired[f.name] } : { ...f }));
    for (const [name, value] of Object.entries(desired))
        if (!names.has(name))
            out.push({ name, value });
    return out;
}
export function describeDiffs(diffs) {
    return diffs.map((d) => {
        const show = (v) => (d.secret ? (v === undefined || v === null || v === '' ? '(unset)' : '‹secret›') : short(v));
        return `${d.path}: ${show(d.from)} → ${show(d.to)}`;
    });
}
export function short(v) {
    if (v === undefined)
        return '(unset)';
    const s = typeof v === 'string' ? JSON.stringify(v) : JSON.stringify(v);
    if (s === undefined)
        return String(v);
    return s.length > 90 ? s.slice(0, 87) + '…' : s;
}
