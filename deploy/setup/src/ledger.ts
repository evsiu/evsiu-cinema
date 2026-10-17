// `evsiu-setup ledger-restore` — put a nightly backup of the BFF's state file back (progress ledger, profile meta,
// invites, audit, 2FA). The BFF writes the backups itself: a nightly `VACUUM INTO` at STATE_BACKUP_AT onto tank
// (STATE_BACKUP_DIR, STATE_BACKUP_KEEP nights; server/src/state.ts). Run it with the app STOPPED — deploy/ledger-restore.sh
// does stop → restore → start → health check.
//   ledger-restore --list                       backups, newest first, each integrity-checked
//   ledger-restore --from latest|FILE [--yes]   verify, move the current file aside, install the backup
// Options: --backups DIR (default /backups)  --target FILE (default /appdata/evsiu-cinema/config/evsiu-state.db)  --force
import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, readdirSync, renameSync, statSync, unlinkSync, chownSync } from 'node:fs';
import { basename, join } from 'node:path';
import { out } from './log.js';

export const BACKUP_NAME = /^evsiu-state-(\d{8})-(\d{6})\.db$/;
const REQUIRED_TABLES = ['progress', 'profile_meta', 'invites', 'audit'];

export interface BackupInfo {
  file: string;
  name: string;
  at: string;
  bytes: number;
  ok: boolean;
  problem?: string;
  progressRows?: number;
  profiles?: number;
}

export function listBackups(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((f) => BACKUP_NAME.test(f)).sort().reverse().map((f) => join(dir, f));
}

/** integrity_check + the tables the BFF needs + row counts; works on a copy so a read never touches the backup */
export function inspect(file: string): BackupInfo {
  const name = basename(file);
  const m = BACKUP_NAME.exec(name);
  const at = m ? `${m[1]!.slice(0, 4)}-${m[1]!.slice(4, 6)}-${m[1]!.slice(6, 8)} ${m[2]!.slice(0, 2)}:${m[2]!.slice(2, 4)}:${m[2]!.slice(4, 6)} UTC` : '?';
  const info: BackupInfo = { file, name, at, bytes: existsSync(file) ? statSync(file).size : 0, ok: false };
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const check = db.prepare('PRAGMA integrity_check').all() as { integrity_check: string }[];
    if (check.length !== 1 || check[0]!.integrity_check !== 'ok') throw new Error(`integrity_check: ${check.map((r) => r.integrity_check).join('; ').slice(0, 200)}`);
    const tables = new Set((db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    const missing = REQUIRED_TABLES.filter((t) => !tables.has(t));
    if (missing.length) throw new Error(`not an evsiu state file (missing tables: ${missing.join(', ')})`);
    info.progressRows = Number((db.prepare('SELECT COUNT(*) AS n FROM progress').get() as { n: number }).n);
    info.profiles = Number((db.prepare('SELECT COUNT(DISTINCT profile) AS n FROM progress').get() as { n: number }).n);
    info.ok = true;
  } catch (e) {
    info.problem = (e as Error).message;
  } finally {
    db?.close();
  }
  return info;
}

export interface RestoreOptions {
  backups: string;
  target: string;
  from: string;
  force?: boolean;
  uid?: number;
  gid?: number;
  now?: Date;
}

export interface RestoreResult {
  restored: BackupInfo;
  previous: string | null;
}

export function restore(o: RestoreOptions): RestoreResult {
  const list = listBackups(o.backups);
  const src = o.from === 'latest' ? list[0] : existsSync(o.from) ? o.from : join(o.backups, o.from);
  if (!src || !existsSync(src)) throw new Error(o.from === 'latest' ? `no backups in ${o.backups}` : `backup ${o.from} not found`);
  const info = inspect(src);
  if (!info.ok) throw new Error(`${info.name} failed verification: ${info.problem} — pick another one (ledger-restore --list)`);
  const wal = `${o.target}-wal`;
  if (existsSync(wal) && statSync(wal).size > 0 && !o.force) {
    throw new Error(`${basename(wal)} is not empty: the app is still running (or crashed mid-write). Stop it first (docker compose stop evsiu-cinema); --force to override`);
  }
  // stage next to the target (same filesystem → atomic rename), verify the staged copy too
  const staged = `${o.target}.restore-tmp`;
  copyFileSync(src, staged);
  const again = inspect(staged);
  if (!again.ok) {
    unlinkSync(staged);
    throw new Error(`the copy of ${info.name} failed verification: ${again.problem}`);
  }
  let previous: string | null = null;
  if (existsSync(o.target)) {
    const stamp = (o.now ?? new Date()).toISOString().replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-');
    previous = `${o.target}.before-restore-${stamp}`;
    renameSync(o.target, previous);
  }
  for (const side of [wal, `${o.target}-shm`]) if (existsSync(side)) renameSync(side, `${previous ?? o.target}${side.slice(o.target.length)}`);
  renameSync(staged, o.target);
  if (o.uid !== undefined && o.gid !== undefined && process.getuid?.() === 0) chownSync(o.target, o.uid, o.gid);
  return { restored: info, previous };
}

export function ledgerMain(argv: string[], env: NodeJS.ProcessEnv = process.env): number {
  let backups = '/backups';
  let target = '/appdata/evsiu-cinema/config/evsiu-state.db';
  let from = '';
  let yes = false;
  let force = false;
  let list = false;
  for (let i = 0; i < argv.length; i++) {
    const k = argv[i]!;
    const v = () => {
      const x = argv[++i];
      if (x === undefined) throw new Error(`${k} needs a value`);
      return x;
    };
    if (k === '--backups') backups = v();
    else if (k === '--target') target = v();
    else if (k === '--from') from = v();
    else if (k === '--yes') yes = true;
    else if (k === '--force') force = true;
    else if (k === '--list') list = true;
    else throw new Error(`unknown option ${k}`);
  }
  if (list || !from) {
    const files = listBackups(backups);
    out(`ledger backups in ${backups} (${files.length}):`);
    for (const f of files) {
      const i = inspect(f);
      out(`  ${i.ok ? 'ok ' : 'BAD'}  ${i.name}  ${i.at}  ${(i.bytes / 1024).toFixed(0)} KiB${i.ok ? `  ${i.progressRows} progress rows, ${i.profiles} profiles` : `  ${i.problem}`}`);
    }
    if (!from) {
      out('restore with: ledger-restore --from latest --yes   (or --from <file name>)');
      return files.length ? 0 : 1;
    }
  }
  if (!yes) {
    const i = inspect(from === 'latest' ? listBackups(backups)[0] ?? '' : existsSync(from) ? from : join(backups, from));
    out(`would restore ${i.name} (${i.ok ? `${i.progressRows} progress rows` : i.problem}) over ${target} — add --yes`);
    return i.ok ? 0 : 1;
  }
  const r = restore({ backups, target, from, force, uid: Number(env.PUID ?? 568), gid: Number(env.PGID ?? 568) });
  out(`restored ${r.restored.name} (${r.restored.at}, ${r.restored.progressRows} progress rows, ${r.restored.profiles} profiles) → ${target}`);
  if (r.previous) out(`the replaced file is kept as ${r.previous}`);
  out('start the app: docker compose start evsiu-cinema');
  return 0;
}
