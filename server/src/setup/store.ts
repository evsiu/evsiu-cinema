// Settings > Setup storage: the values an admin saved, each sealed with AES-256-GCM (a key derived from the install's
// own secret, separate from the TOTP key), in setup-keys.json (mode 0600) next to the state database.
// applySavedKeys() runs once at start, before the config is read: a saved value overrides the environment.
// Nothing here ever logs or returns a value; callers get names, "set" and a hint (fields.ts hint()).
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { loadSecret } from '../security/security';
import { SecretBox } from '../security/totp';
import { SETUP_FIELDS } from '../../../shared/setup-fields';

const FILE = 'setup-keys.json';
const PURPOSE = { salt: 'evsiu-setup', info: 'setup-keys-v1' };

interface FileShape {
  v: 1;
  values: Record<string, string>;
  at: Record<string, number>;
}

/** where the state database lives (config.ts stateFile), so the keys sit on the same backed-up volume */
export function setupDir(env: NodeJS.ProcessEnv = process.env): string {
  return env.STATE_FILE ? dirname(env.STATE_FILE) : (env.STATE_DIR ?? env.CACHE_DIR ?? '/tmp/evsiu-cinema-cache');
}
const cacheDirOf = (env: NodeJS.ProcessEnv) => env.CACHE_DIR ?? '/tmp/evsiu-cinema-cache';

export class SetupStore {
  private box: SecretBox;
  private file: string;
  private data: FileShape = { v: 1, values: {}, at: {} };
  /** names whose saved value could not be opened (install secret changed): shown as not set */
  readonly unreadable = new Set<string>();

  constructor(dir: string, installSecret: Buffer) {
    this.box = new SecretBox(installSecret, PURPOSE);
    this.file = join(dir, FILE);
    try {
      if (existsSync(this.file)) {
        const raw = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<FileShape>;
        if (raw && typeof raw.values === 'object' && raw.values) this.data = { v: 1, values: { ...raw.values }, at: { ...(raw.at ?? {}) } };
      }
    } catch {
      /* a broken file reads as empty; the next save rewrites it */
    }
    // only names on the page are honoured, whatever the file says
    for (const k of Object.keys(this.data.values)) if (!SETUP_FIELDS.has(k)) delete this.data.values[k];
  }

  static fromEnv(env: NodeJS.ProcessEnv = process.env): SetupStore {
    return new SetupStore(setupDir(env), loadSecret(cacheDirOf(env), env));
  }

  get(name: string): string | undefined {
    const sealed = this.data.values[name];
    if (!sealed) return undefined;
    try {
      return this.box.open(sealed).toString('utf8');
    } catch {
      this.unreadable.add(name);
      return undefined;
    }
  }
  names(): string[] {
    return Object.keys(this.data.values);
  }
  savedAt(name: string): number | undefined {
    return this.data.at[name];
  }

  /** set (string) or remove (null) several values at once, then write the file */
  update(changes: Record<string, string | null>, now = Date.now()): void {
    for (const [name, v] of Object.entries(changes)) {
      if (!SETUP_FIELDS.has(name)) continue;
      if (v === null) {
        delete this.data.values[name];
        delete this.data.at[name];
      } else {
        this.data.values[name] = this.box.seal(Buffer.from(v, 'utf8'));
        this.data.at[name] = now;
      }
      this.unreadable.delete(name);
    }
    mkdirSync(dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${process.pid}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data), { mode: 0o600 });
    renameSync(tmp, this.file);
  }

  /** copy every saved value into `env` (they win over the environment); returns the names applied */
  applyTo(env: NodeJS.ProcessEnv): string[] {
    const applied: string[] = [];
    for (const name of this.names()) {
      const v = this.get(name);
      if (v !== undefined) {
        env[name] = v;
        applied.push(name);
      }
    }
    return applied;
  }
}

/** the environment as it was before saved values were applied, for "from the server's settings" vs "saved here" */
const bootEnv: Record<string, string | undefined> = {};
let bootTaken = false;
/** the server's own setting for `name` (its environment before Setup values were applied) */
export const serverValue = (name: string, env: NodeJS.ProcessEnv = process.env): string | undefined => ((bootTaken ? bootEnv[name] : env[name]) || undefined);

/** run once at start, before loadConfig() */
let bootProblem: string | undefined;
/** a saved value kept the server from starting, so it started with the server's own values instead (shown on Settings › Setup) */
export const setupBootProblem = (): string | undefined => bootProblem;

/** undo applySavedKeys: the boot environment comes back exactly as it was (values that were not set are removed) */
export function restoreBootEnv(problem: string, env: NodeJS.ProcessEnv = process.env): void {
  for (const name of SETUP_FIELDS.keys()) {
    const v = bootEnv[name];
    if (v === undefined) delete env[name];
    else env[name] = v;
  }
  bootProblem = problem.slice(0, 200);
}

export function applySavedKeys(env: NodeJS.ProcessEnv = process.env): string[] {
  for (const name of SETUP_FIELDS.keys()) bootEnv[name] = env[name];
  bootTaken = true;
  try {
    return SetupStore.fromEnv(env).applyTo(env);
  } catch {
    return [];
  }
}
