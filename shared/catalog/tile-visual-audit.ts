// Per-page tile picture audit: does every VISIBLE tile resolve to a poster / still / logo (no blank, stuck-loading or broken image), and does a
// page with live previews stay inside the preview policy (shared/live/previewDevice.ts)? Pure and dependency-free:
//   · the browser spec (e2e/r44-tile-pages.spec.ts, any build incl. the NAS via playwright.audit.config.ts) feeds it probes read from the DOM;
//   · the CLI (`npm run audit:tiles:pages`) feeds it every /api/img URL found in the BFF's page payloads and the answers it got.
// Tile accuracy (is it the RIGHT title) stays in tile-audit.ts.
import type { PreviewPolicy } from '../live/previewDevice';

/** what one rendered tile shows, as read from the DOM */
export interface TileProbe {
  page: string;
  /** which rail / grid on the page (document order) */
  rail: number;
  index: number;
  label: string;
  /** img: a remote picture; data: generated placeholder art (an inline data: URL); empty: the blank art box; text: the title as text; none: no picture element in the tile */
  kind: 'img' | 'data' | 'empty' | 'text' | 'none';
  /** the <img> finished loading and was revealed (no art-loading class) */
  loaded: boolean;
  naturalWidth: number;
  /** the tile's picture box, css px */
  w: number;
  h: number;
  src: string;
}

export interface ProbeOptions {
  /** generated placeholder art counts as a finding (default: allowed, it is what a title without a poster is meant to show) */
  strictPlaceholders?: boolean;
}

export const MIN_PICTURE_PX = 24;

/** every problem with one tile's picture; empty = the tile resolves to something */
export function auditProbe(p: TileProbe, o: ProbeOptions = {}): string[] {
  switch (p.kind) {
    case 'none': return ['no picture element in the tile'];
    case 'empty': return ['blank tile (empty art box)'];
    case 'text': return [];
    case 'data': return o.strictPlaceholders ? ['placeholder art: the poster did not resolve'] : [];
    case 'img': {
      const out: string[] = [];
      if (!p.loaded) out.push('picture never finished loading (still on its placeholder colour)');
      else if (p.naturalWidth === 0) out.push('broken image (loaded with no pixels)');
      if (p.w < MIN_PICTURE_PX || p.h < MIN_PICTURE_PX) out.push(`picture box collapsed (${Math.round(p.w)}x${Math.round(p.h)})`);
      return out;
    }
  }
}

export interface ProbeFinding { page: string; rail: number; index: number; label: string; problems: string[] }

export function auditProbes(probes: readonly TileProbe[], o: ProbeOptions = {}): ProbeFinding[] {
  const out: ProbeFinding[] = [];
  for (const p of probes) {
    const problems = auditProbe(p, o);
    if (problems.length) out.push({ page: p.page, rail: p.rail, index: p.index, label: p.label, problems });
  }
  return out;
}

/** the previews a page is running, as read from the DOM */
export interface PreviewState {
  /** data-preview of the live strip: 'stream' | 'still:<reason>' ; undefined = no strip on the page */
  stripMode?: string;
  stripEngine?: string;
  stripDevice?: string;
  /** muted <video> elements in live / sports tiles that are actually playing */
  playing: number;
}

/** the page's previews against the policy the device's inputs give (previewPolicy(env)); empty = respected */
export function auditPreviewState(s: PreviewState, policy: PreviewPolicy): string[] {
  const out: string[] = [];
  if (policy.mode === 'still') {
    if (s.playing > 0) out.push(`policy is still (${policy.reason}) but ${s.playing} preview${s.playing === 1 ? ' is' : 's are'} playing`);
    if (s.stripMode !== undefined && s.stripMode !== `still:${policy.reason}`) out.push(`strip says "${s.stripMode}", policy says still:${policy.reason}`);
  } else {
    if (s.playing > policy.max) out.push(`${s.playing} previews playing, the budget is ${policy.max}`);
    if (s.stripMode !== undefined && s.stripMode !== 'stream') out.push(`strip says "${s.stripMode}", policy says stream`);
  }
  if (s.stripEngine !== undefined && s.stripEngine !== policy.engine) out.push(`strip engine ${s.stripEngine}, policy engine ${policy.engine}`);
  if (s.stripDevice !== undefined && s.stripDevice !== policy.device) out.push(`strip device ${s.stripDevice}, policy device ${policy.device}`);
  return out;
}

// ---------- the CLI side: pictures in API payloads ----------

/** every { kind: 'url', url: '/api/img?...' } picture in a JSON payload, with where it was found */
export function imageRefs(json: unknown, base = '$', out: { path: string; url: string }[] = [], depth = 0): { path: string; url: string }[] {
  if (depth > 12 || json === null || typeof json !== 'object') return out;
  if (Array.isArray(json)) {
    json.forEach((v, i) => imageRefs(v, `${base}[${i}]`, out, depth + 1));
    return out;
  }
  const o = json as Record<string, unknown>;
  if (o.kind === 'url' && typeof o.url === 'string' && o.url.includes('/api/img?')) out.push({ path: base, url: o.url });
  for (const [k, v] of Object.entries(o)) imageRefs(v, `${base}.${k}`, out, depth + 1);
  return out;
}

/** a placeholder (procedural) picture where a tile's poster should be: { kind: 'proc' } under a `poster` / `still` / `logo` key */
export function procPictures(json: unknown, base = '$', out: string[] = [], depth = 0): string[] {
  if (depth > 12 || json === null || typeof json !== 'object') return out;
  if (Array.isArray(json)) {
    json.forEach((v, i) => procPictures(v, `${base}[${i}]`, out, depth + 1));
    return out;
  }
  for (const [k, v] of Object.entries(json as Record<string, unknown>)) {
    if (k === 'poster' && v && typeof v === 'object' && (v as { kind?: string }).kind === 'proc') out.push(`${base}.${k}`);
    else procPictures(v, `${base}.${k}`, out, depth + 1);
  }
  return out;
}

/** what the image proxy answered for a picture: null = fine */
export function auditImageResponse(status: number, contentType: string | null, bytes: number): string | null {
  if (status !== 200) return `HTTP ${status}`;
  if (!contentType || !/^image\//i.test(contentType)) return `content-type ${contentType ?? 'missing'} is not an image`;
  if (bytes < 32) return `only ${bytes} bytes`;
  return null;
}
