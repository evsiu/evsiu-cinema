// Plan/apply framework. A service's plan() reads current state (GETs only) and returns Changes; apply runs
// each Change's run() and then plans again to confirm the service converged (no remaining diff).
import { readFileSync, existsSync } from 'node:fs';
import type { EnvFile } from './env.js';
import { get, MissingEnvError } from './env.js';
import type { Desired } from './desired.js';
import { Client } from './http.js';
import type { Choices } from './choices.js';
import { describeDiffs, type FieldDiff } from './diff.js';

export type Action = 'create' | 'update' | 'delete' | 'call' | 'write-env';

export interface Change {
  service: string;
  resource: string;
  action: Action;
  details: string[];
  run: () => Promise<void>;
}

export type NoteLevel = 'info' | 'warn' | 'manual' | 'blocked';

export interface Note {
  service: string;
  level: NoteLevel;
  text: string;
}

export interface SharedState {
  jellyfin: {
    ready: boolean;
    adminUserId?: string;
    libraries: { name: string; id: string; paths: string[]; type: string; profile: string }[];
    users: { id: string; name: string }[];
  };
  arrQualityProfiles: Record<string, { id: number; name: string }[]>;
  arrTags: Record<string, Record<string, number>>;
  /** connections put off because the app doesn't answer yet (app-link.ts); undefined = no Radarr or Sonarr in this run */
  waitsForApp?: string[];
}

export interface Ctx {
  env: EnvFile;
  desired: Desired;
  mode: 'plan' | 'apply';
  forceSecrets: boolean;
  /** services left out with --skip (the home stack has no qBittorrent or Sportarr): others don't wire to them */
  skipped?: readonly string[];
  /** the owner's own changes are kept (the home stack); without it every setting goes back to the desired one */
  choices?: Choices;
  state: SharedState;
  notes: Note[];
  /** directory where the services' appdata is visible (read-only) for API keys that only live in config files */
  appdataDir: string;
  clientFactory: (service: string, baseUrl: string, headers?: Record<string, string>) => Client;
}

export interface Service {
  name: string;
  plan(ctx: Ctx): Promise<Change[]>;
}

export function newState(): SharedState {
  return { jellyfin: { ready: false, libraries: [], users: [] }, arrQualityProfiles: {}, arrTags: {} };
}

export function defaultClientFactory(service: string, baseUrl: string, headers?: Record<string, string>): Client {
  return new Client({ service, baseUrl, headers });
}

export function change(service: string, resource: string, action: Action, details: string[] | FieldDiff[], run: () => Promise<void>): Change {
  const d = details.length && typeof details[0] !== 'string' ? describeDiffs(details as FieldDiff[]) : (details as string[]);
  return { service, resource, action, details: d, run };
}

export function note(ctx: Ctx, service: string, level: NoteLevel, text: string): void {
  if (!ctx.notes.some((n) => n.service === service && n.text === text)) ctx.notes.push({ service, level, text });
}

export function envOrThrow(ctx: Ctx, key: string): string {
  const v = get(ctx.env, key);
  if (!v) throw new MissingEnvError(key);
  return v;
}

/** Read an XML element (config.xml) or a YAML-ish "key: value" under a section from a file in appdata. */
export function readKeyFromFile(ctx: Ctx, relPath: string, kind: 'xml' | 'yaml', key: string, section?: string): string | null {
  const p = `${ctx.appdataDir.replace(/\/+$/, '')}/${relPath}`;
  if (!existsSync(p)) return null;
  const text = readFileSync(p, 'utf8');
  if (kind === 'xml') {
    const m = new RegExp(`<${key}>([^<]+)</${key}>`).exec(text);
    return m ? m[1]!.trim() : null;
  }
  let inSection = !section;
  for (const line of text.split(/\r?\n/)) {
    if (section && /^\S/.test(line)) inSection = line.trim() === `${section}:`;
    if (!inSection) continue;
    const m = new RegExp(`^\\s+${key}:\\s*(.+)$`).exec(line) ?? (section ? null : new RegExp(`^${key}:\\s*(.+)$`).exec(line));
    if (m) return m[1]!.trim().replace(/^['"]|['"]$/g, '');
  }
  return null;
}

/** "host:port" parts of a service URL */
export function hostPort(url: string): { host: string; port: number; ssl: boolean; base: string } {
  const u = new URL(url);
  const ssl = u.protocol === 'https:';
  return { host: u.hostname, port: Number(u.port || (ssl ? 443 : 80)), ssl, base: u.pathname.replace(/\/+$/, '') };
}
