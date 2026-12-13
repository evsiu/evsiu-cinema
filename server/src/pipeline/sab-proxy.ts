// A pass-through in front of AltMount's SABnzbd API that repairs NZBs on their way in (rar-set.ts), for EVERY grab the arrs make: their own
// RSS / automatic / interactive searches send the indexer's raw NZB straight to the download client, so the app's own hand-off
// (/api/hooks/nzb-fresh) only covered grabs the app made itself.
// 13 Dec 2026: The Terror's complete KaKa copy (first RAR volume posted under another name) failed six times in one day, four of them grabs
// Radarr made on its own after the app gave up or a blocklist entry was lifted.
//
// Point a Radarr / Sonarr / Sportarr SABnzbd download client at the BFF with URL base /api/hooks/sab (the arr calls <base>/api?mode=...),
// keeping AltMount's API key: every call is forwarded to ALTMOUNT_URL/sabnzbd/api unchanged, and AltMount still checks the key. Only an
// uploaded NZB (mode=addfile) is read, and rewritten when one file needs renaming. SAB_REPAIR_PROXY=off turns the route off.
import { parseNzb } from '../usenet/nzb';
import { rarSetRename, renameInNzbXml } from '../usenet/rar-set';

export interface SabProxyConfig {
  enabled: boolean;
  /** AltMount's base URL (no /sabnzbd) */
  altmountUrl: string;
  timeoutMs: number;
}

export function sabProxyConfigFromEnv(env: NodeJS.ProcessEnv = process.env): SabProxyConfig {
  const url = (env.ALTMOUNT_URL ?? '').trim().replace(/\/+$/, '');
  const mode = (env.SAB_REPAIR_PROXY ?? 'on').toLowerCase();
  return { enabled: !!url && mode !== 'off', altmountUrl: url, timeoutMs: 120_000 };
}

/** the NZB text repaired, or undefined when nothing needs changing (or it is not an NZB at all: forwarded as it came) */
export function repairNzbText(xml: string): { xml: string; renamed: string } | undefined {
  try {
    const r = rarSetRename(parseNzb(xml));
    return r ? { xml: renameInNzbXml(xml, r), renamed: `${r.from} -> ${r.to}` } : undefined;
  } catch {
    return undefined;
  }
}

/**
 * A multipart upload (SAB addfile: the NZB in field "name" or "nzbfile") with every NZB file part repaired. Returns the form to send on, or
 * undefined when nothing changed (then the original bytes go through untouched).
 */
export async function repairSabUpload(contentType: string, body: Buffer): Promise<{ form: FormData; renamed: string[] } | undefined> {
  const form = await new Request('http://local/', { method: 'POST', headers: { 'content-type': contentType }, body: new Uint8Array(body) }).formData();
  const out = new FormData();
  const renamed: string[] = [];
  const parts: [string, FormDataEntryValue][] = [];
  form.forEach((v, k) => void parts.push([k, v]));
  for (const [k, v] of parts) {
    if (typeof v !== 'string') {
      const text = await v.text();
      const fixed = /<nzb[\s>]/i.test(text) ? repairNzbText(text) : undefined;
      if (fixed) {
        renamed.push(fixed.renamed);
        out.append(k, new Blob([fixed.xml], { type: v.type || 'application/x-nzb' }), v.name);
        continue;
      }
      out.append(k, new Blob([text], { type: v.type }), v.name);
    } else out.append(k, v);
  }
  return renamed.length ? { form: out, renamed } : undefined;
}

export interface SabForward {
  status: number;
  contentType: string;
  body: Buffer;
  renamed?: string[];
}

/** forward one SAB API call to AltMount; an addfile upload is repaired on the way */
export async function forwardSab(cfg: SabProxyConfig, fetchImpl: typeof fetch, req: { method: string; query: string; contentType?: string; body?: Buffer }): Promise<SabForward> {
  const url = `${cfg.altmountUrl}/sabnzbd/api${req.query ? `?${req.query}` : ''}`;
  let body: BodyInit | undefined;
  const headers: Record<string, string> = {};
  let renamed: string[] | undefined;
  if (req.method !== 'GET' && req.method !== 'HEAD' && req.body) {
    const ct = req.contentType ?? '';
    const fixed = /^multipart\/form-data/i.test(ct) ? await repairSabUpload(ct, req.body).catch(() => undefined) : undefined;
    if (fixed) {
      body = fixed.form; // fetch writes its own multipart boundary
      renamed = fixed.renamed;
    } else {
      body = new Uint8Array(req.body);
      if (ct) headers['content-type'] = ct;
    }
  }
  const r = await fetchImpl(url, { method: req.method, headers, ...(body !== undefined ? { body } : {}), signal: AbortSignal.timeout(cfg.timeoutMs) });
  return { status: r.status, contentType: r.headers.get('content-type') ?? 'application/json', body: Buffer.from(await r.arrayBuffer()), ...(renamed ? { renamed } : {}) };
}
