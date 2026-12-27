// A friend's own changes survive updates. Setup runs again after every update; until Dec 2026 it put every setting back to
// the shipped value, so a choice made in Radarr or Jellyfin was lost each time. Now the values setup left in place are
// remembered (<appdata>/setup/choices.json) and a setting that no longer has the value setup gave it is the owner's: it
// stays, and setup says so. Addresses, keys and paths are not choices: those are always kept right.
//
// The first run after this arrived has nothing remembered yet. There a setting is changed only when it still has a value
// an earlier release shipped (`was`); anything else was set by the owner.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { note } from './framework.js';
import { subsetDiff } from './diff.js';
export class Choices {
    file;
    finishedBefore;
    saved;
    constructor(file, 
    /** setup finished on this computer before (install.sh and updater.sh write setup-done) */
    finishedBefore) {
        this.file = file;
        this.finishedBefore = finishedBefore;
        let saved = {};
        try {
            saved = JSON.parse(readFileSync(file, 'utf8'));
        }
        catch {
            /* the first run, or a damaged file: judged like an install from before the file existed */
        }
        this.saved = saved;
    }
    static in(appdata) {
        const root = appdata.replace(/\/+$/, '');
        return new Choices(`${root}/setup/choices.json`, existsSync(`${root}/evsiu/updater/setup-done`));
    }
    get(scope, key) {
        const s = this.saved[scope];
        return s && Object.hasOwn(s, key) ? { value: s[key] } : undefined;
    }
    remember(scope, values) {
        const next = { ...this.saved[scope], ...values };
        if (JSON.stringify(next) === JSON.stringify(this.saved[scope]))
            return;
        this.saved[scope] = next;
        mkdirSync(dirname(this.file), { recursive: true });
        writeFileSync(`${this.file}.tmp`, JSON.stringify(this.saved, null, 1));
        renameSync(`${this.file}.tmp`, this.file);
    }
}
/** What to change so `current` has the values in `want`, without the ones the owner chose. `want` comes back without those. */
export function settle(ctx, service, scope, current, want, opts) {
    const choices = ctx.choices;
    if (!choices)
        return { want, diffs: subsetDiff(current, want, opts) };
    const same = (key, value) => !subsetDiff({ [key]: current[key] }, { [key]: value }, opts).length;
    const keep = {};
    const ours = {};
    const kept = [];
    for (const [key, value] of Object.entries(want)) {
        if (value === undefined)
            continue;
        if (same(key, value)) {
            keep[key] = value;
            if (!opts.always?.includes(key))
                ours[key] = value;
            continue;
        }
        const last = choices.get(`${service}/${scope}`, key);
        const setByUs = last ? same(key, last.value) : !choices.finishedBefore || (opts.was?.[key] ?? []).some((v) => same(key, v));
        if (opts.always?.includes(key) || !opts.configured || setByUs)
            keep[key] = value;
        else
            kept.push(key);
    }
    if (ctx.mode === 'apply' && Object.keys(ours).length)
        choices.remember(`${service}/${scope}`, ours);
    if (kept.length)
        note(ctx, service, 'info', `${scope}: kept your own ${kept.join(', ')}`);
    return { want: keep, diffs: subsetDiff(current, keep, opts) };
}
