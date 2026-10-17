// The Usenet backend the *arrs send NZBs to and rclone mounts: NzbDav (unmaintained since 2026-09, pinned 0.6.4) or
// AltMount (maintained, SABnzbd-compatible API + WebDAV). Chosen by USENET_BACKEND in .env; everything that differs
// between the two is derived here so the services, seed and compose stay backend-agnostic.
import type { EnvFile } from './env.js';
import { get } from './env.js';
import type { Desired } from './desired.js';

export type BackendName = 'nzbdav' | 'altmount';

export interface Backend {
  name: BackendName;
  /** download-client name in Radarr/Sonarr/Sportarr */
  label: string;
  /** the other backend's label: a client with that name is removed when switching */
  otherLabel: string;
  host: string;
  port: number;
  /** SABnzbd API url base as the *arrs see it ('' for NzbDav, '/sabnzbd' for AltMount) */
  urlBase: string;
  /** .env key of the SABnzbd API key */
  apiKeyEnv: string;
  /** Sportarr DownloadClientType: 9 = NZBdav, 5 = Sabnzbd (Sportarr.Data/Models/Download.cs) */
  sportarrType: number;
  /** what rclone mounts (the remote "usenet:") */
  davUrl: string;
  davUserEnv: string;
  davPassEnv: string;
  /** where rclone mounts it, inside every container */
  mountDir: string;
  /** compose profiles that run this backend */
  profiles: string[];
}

export function backendName(env: EnvFile): BackendName {
  const v = get(env, 'USENET_BACKEND', 'nzbdav').toLowerCase();
  if (v !== 'nzbdav' && v !== 'altmount') throw new Error(`USENET_BACKEND must be nzbdav or altmount (got "${v}")`);
  return v;
}

export function backend(env: EnvFile, d: Desired): Backend {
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
export function profileMismatch(env: EnvFile, b: Backend): string | null {
  const raw = get(env, 'COMPOSE_PROFILES');
  if (!raw) return null;
  const profiles = raw.split(',').map((s) => s.trim());
  const usenet = profiles.filter((p) => ['usenet-direct', 'usenet-vpn', 'altmount'].includes(p));
  if (usenet.length !== 1) return `COMPOSE_PROFILES has ${usenet.length ? usenet.join(' + ') : 'no Usenet profile'}: use exactly one of ${b.profiles.join(' / ')} for USENET_BACKEND=${b.name}`;
  if (!b.profiles.includes(usenet[0]!)) return `COMPOSE_PROFILES runs ${usenet[0]} but USENET_BACKEND=${b.name}: use ${b.profiles.join(' or ')}`;
  return null;
}
