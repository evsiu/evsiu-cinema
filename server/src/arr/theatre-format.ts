// Radarr's own searches follow its quality profiles, not this app's filter, so the rule against cinema recordings and screeners
// (theatreCopy in release-rank.ts) is given to Radarr as a custom format that every profile scores far below its minimum. The app keeps it
// in place on every install, Edison's and friends', because Recyclarr's nightly sync puts scores it doesn't know back to 0.
// THEATRE_FORMAT=off stops it (what is in Radarr already stays).
import type { ArrEndpoint } from './arrstatus';
import { arrCall } from './arrhttp';

export const THEATRE_FORMAT = 'Cinema recording or screener';
const SCORE = -10000;
/** the same tags as theatreCopy: the sure ones anywhere, the short ones only after the last year ("Cam" is a film). Radarr ignores case. */
const A = '(?<![a-z0-9])';
const Z = '(?![a-z0-9])';
export const THEATRE_REGEX = `${A}(?:(?:HD|HQ)CAM(?:RIP)?|CAMRIP|HDTS|TELESYNC|TELECINE|DVDSCR)${Z}|${A}(?:19|20)\\d\\d${Z}(?!.*${A}(?:19|20)\\d\\d${Z}).*${A}(?:CAM|(?:HD)?TS(?:RIP)?|(?:HD)?TC|(?:DVD|BD|WEB)?SCR(?:EENER)?|PDVD|PREDVD(?:RIP)?|WORKPRINT)${Z}`;

interface Format { id: number; name: string; specifications?: { fields?: { name: string; value?: unknown }[] }[] }
interface Profile { id: number; name?: string; minFormatScore?: number; formatItems?: { format: number; name?: string; score: number }[] }

/** puts the rule in one Radarr; returns what it changed */
export async function ensureTheatreFormat(fetchImpl: typeof fetch, e: ArrEndpoint): Promise<string[]> {
  const did: string[] = [];
  const body = {
    name: THEATRE_FORMAT,
    includeCustomFormatWhenRenaming: false,
    specifications: [{ name: 'Cinema or screener tag', implementation: 'ReleaseTitleSpecification', negate: false, required: true, fields: [{ name: 'value', value: THEATRE_REGEX }] }],
  };
  let cf = (await arrCall<Format[]>(fetchImpl, e, 'GET', '/api/v3/customformat')).find((x) => x.name === THEATRE_FORMAT);
  if (!cf) {
    cf = await arrCall<Format>(fetchImpl, e, 'POST', '/api/v3/customformat', {}, body);
    did.push('format added');
  } else if (cf.specifications?.[0]?.fields?.find((x) => x.name === 'value')?.value !== THEATRE_REGEX) {
    await arrCall(fetchImpl, e, 'PUT', `/api/v3/customformat/${cf.id}`, {}, { id: cf.id, ...body });
    did.push('format updated');
  }
  const id = cf.id;
  for (const p of await arrCall<Profile[]>(fetchImpl, e, 'GET', '/api/v3/qualityprofile')) {
    const items = p.formatItems ?? [];
    const now = items.find((x) => x.format === id);
    if (now && now.score !== 0) continue; // in place, or a score somebody chose
    await arrCall(fetchImpl, e, 'PUT', `/api/v3/qualityprofile/${p.id}`, {}, { ...p, formatItems: [...items.filter((x) => x.format !== id), { format: id, name: THEATRE_FORMAT, score: SCORE }] });
    did.push(`profile ${p.name ?? p.id}`);
  }
  return did;
}

export interface TheatreKeeper { stop(): void }
/** soon after the start, then every hour */
export function keepTheatreFormat(radarrs: { name: string; e: ArrEndpoint }[], fetchImpl: typeof fetch, log: (msg: string, detail: Record<string, unknown>) => void): TheatreKeeper {
  const pass = async () => {
    for (const r of radarrs) {
      try {
        const did = await ensureTheatreFormat(fetchImpl, r.e);
        if (did.length) log('Radarr refuses cinema recordings', { app: r.name, did });
      } catch (err) {
        log('Radarr: could not set the cinema recording rule, trying again in an hour', { app: r.name, error: String(err).slice(0, 160) });
      }
    }
  };
  const first = setTimeout(() => void pass(), 60_000);
  const every = setInterval(() => void pass(), 3600_000);
  first.unref?.();
  every.unref?.();
  return { stop: () => { clearTimeout(first); clearInterval(every); } };
}
