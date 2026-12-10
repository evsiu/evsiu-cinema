// Local NZBs: a release AltMount imported once can be handed to Radarr / Sonarr again without asking an indexer.
//
// Why (9 Dec 2026, Wildwood): the idle clean-up removed a film 12 h after its last play, as it should. When it was asked for again the next
// morning, NZBgeek was unreachable and Usenet-Crawler had spent its daily API limit, so every search came back empty and the app said
// "not found on your indexers", although the very release that played the day before was still in AltMount's `.nzbs` folder. The ledger
// push (release-prefilter.ts pushKnown) could not help either: it re-used the arr's grab history (gone with the deleted movie) and an
// indexer download link (unreachable).
//
// Now the BFF serves that stored NZB itself (GET /api/hooks/nzb/<release>.nzb, token-protected like the arr webhook) and the push hands the
// arr that URL. The arr fetches it, its decision engine still decides, and AltMount imports it as a normal grab: no indexer, no download.
//
// LOCAL_NZB=off disables it. LOCAL_NZB_URL = the BFF as the arrs reach it (default http://$NAS_IP:$LOCAL_NZB_PORT, port 8473, the
// published port the arr webhook already uses). Needs ARR_WEBHOOK_TOKEN and AltMount's `.nzbs` mounted (INTEGRITY_NZB_DIR, /altmount-nzbs).
import { readFile } from 'node:fs/promises';
import { toNzbXml } from '../usenet/nzb';
import { findNzbz, parseNzbz } from '../usenet/nzbz';

export interface LocalNzbConfig {
  enabled: boolean;
  dir: string;
  baseUrl: string;
  token: string;
}

export function localNzbConfigFromEnv(env: NodeJS.ProcessEnv = process.env): LocalNzbConfig {
  const dir = (env.INTEGRITY_NZB_DIR ?? '/altmount-nzbs').trim();
  const token = (env.ARR_WEBHOOK_TOKEN ?? '').trim();
  const nasIp = (env.NAS_IP ?? '').trim();
  const baseUrl = ((env.LOCAL_NZB_URL ?? '').trim() || (nasIp ? `http://${nasIp}:${(env.LOCAL_NZB_PORT ?? '8473').trim()}` : '')).replace(/\/+$/, '');
  const off = /^(off|0|false|no)$/i.test((env.LOCAL_NZB ?? '').trim());
  return { enabled: !off && !!dir && !!token && !!baseUrl, dir, baseUrl, token };
}

/** a release folder name as AltMount and the arrs use it: one path segment, printable, no traversal */
export function safeReleaseName(name: string): boolean {
  return name.length > 0 && name.length <= 300 && !/[/\\\0\r\n<>"]/.test(name) && name !== '.' && name !== '..' && !name.startsWith('..');
}

export class LocalNzb {
  constructor(readonly cfg: LocalNzbConfig) {}

  get enabled(): boolean {
    return this.cfg.enabled;
  }

  /** the stored .nzbz of this release, or null */
  async find(release: string): Promise<string | null> {
    if (!this.enabled || !safeReleaseName(release)) return null;
    return findNzbz(this.cfg.dir, release).catch(() => null);
  }

  /** the URL an arr can fetch this release's NZB from, when it is stored here; null otherwise */
  async urlFor(release: string): Promise<string | null> {
    if (!(await this.find(release))) return null;
    return `${this.cfg.baseUrl}/api/hooks/nzb/${encodeURIComponent(release)}.nzb?token=${encodeURIComponent(this.cfg.token)}`;
  }

  /** the URL an arr can fetch an NZB triage downloaded moments ago from (release-triage.ts freshNzb): the grab skips a second indexer download */
  freshUrlFor(sig: string): string | null {
    if (!this.enabled || !/^[0-9a-f]{8,64}$/.test(sig)) return null;
    return `${this.cfg.baseUrl}/api/hooks/nzb-fresh/${sig}.nzb?token=${encodeURIComponent(this.cfg.token)}`;
  }

  /** the NZB document of a stored release, or null (not stored / does not decode) */
  async xml(release: string): Promise<string | null> {
    const path = await this.find(release);
    if (!path) return null;
    try {
      return toNzbXml(parseNzbz(await readFile(path)), { name: release });
    } catch {
      return null;
    }
  }
}
