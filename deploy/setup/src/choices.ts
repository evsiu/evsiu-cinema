// A friend's own changes survive updates. Setup runs again after every update; until Dec 2026 it put every setting back to
// the shipped value, so a choice made in Radarr or Jellyfin was lost each time. Now the values setup left in place are
// remembered (<appdata>/setup/choices.json) and a setting that no longer has the value setup gave it is the owner's: it
// stays, and setup says so. Addresses, keys and paths are not choices: those are always kept right.
//
// The first run after this arrived has nothing remembered yet. There a setting is changed only when it still has a value
// an earlier release shipped (`was`); anything else was set by the owner.
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { note, type Ctx } from './framework.js';
import { subsetDiff, type DiffOptions, type FieldDiff } from './diff.js';

type Values = Record<string, unknown>;

export class Choices {
  private readonly saved: Record<string, Values>;

  constructor(
    private readonly file: string,
    /** setup finished on this computer before (install.sh and updater.sh write setup-done) */
    readonly finishedBefore: boolean,
  ) {
    let saved: Record<string, Values> = {};
    try {
      saved = JSON.parse(readFileSync(file, 'utf8')) as Record<string, Values>;
    } catch {
      /* the first run, or a damaged file: judged like an install from before the file existed */
    }
    this.saved = saved;
  }

  static in(appdata: string): Choices {
    const root = appdata.replace(/\/+$/, '');
    return new Choices(`${root}/setup/choices.json`, existsSync(`${root}/evsiu/updater/setup-done`));
  }

  get(scope: string, key: string): { value: unknown } | undefined {
    const s = this.saved[scope];
    return s && Object.hasOwn(s, key) ? { value: s[key] } : undefined;
  }

  remember(scope: string, values: Values): void {
    const next = { ...this.saved[scope], ...values };
    if (JSON.stringify(next) === JSON.stringify(this.saved[scope])) return;
    this.saved[scope] = next;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(`${this.file}.tmp`, JSON.stringify(this.saved, null, 1));
    renameSync(`${this.file}.tmp`, this.file);
  }
}

export interface SettleOptions extends DiffOptions {
  /** setup reached this service before; false = it still has its factory settings */
  configured: boolean;
  /** values earlier releases shipped (or the service's own default, for a setting setup didn't touch before) */
  was?: Record<string, unknown[]>;
  /** not a choice: the address, key or path the services need to find each other, or what this computer's hardware needs */
  always?: string[];
}

/** What to change so `current` has the values in `want`, without the ones the owner chose. `want` comes back without those. */
export function settle<W extends Values>(ctx: Ctx, service: string, scope: string, current: Values, want: W, opts: SettleOptions): { want: Partial<W>; diffs: FieldDiff[] } {
  const choices = ctx.choices;
  if (!choices) return { want, diffs: subsetDiff(current, want, opts) };
  const same = (key: string, value: unknown) => !subsetDiff({ [key]: current[key] }, { [key]: value }, opts).length;
  const keep: Values = {};
  const ours: Values = {};
  const kept: string[] = [];
  for (const [key, value] of Object.entries(want)) {
    if (value === undefined) continue;
    if (same(key, value)) {
      keep[key] = value;
      if (!opts.always?.includes(key)) ours[key] = value;
      continue;
    }
    const last = choices.get(`${service}/${scope}`, key);
    const setByUs = last ? same(key, last.value) : !choices.finishedBefore || (opts.was?.[key] ?? []).some((v) => same(key, v));
    if (opts.always?.includes(key) || !opts.configured || setByUs) keep[key] = value;
    else kept.push(key);
  }
  if (ctx.mode === 'apply' && Object.keys(ours).length) choices.remember(`${service}/${scope}`, ours);
  if (kept.length) note(ctx, service, 'info', `${scope}: kept your own ${kept.join(', ')}`);
  return { want: keep as Partial<W>, diffs: subsetDiff(current, keep, opts) };
}
