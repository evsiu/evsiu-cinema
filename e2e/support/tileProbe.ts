// Reads what the tiles on a page show. Everything in `probeVisibleTiles` runs inside the page (self-contained: no imports, no closures).
import type { Page } from '@playwright/test';
import type { PreviewState, TileProbe } from '../../shared/catalog/tile-visual-audit';

export type RawProbe = Omit<TileProbe, 'page'>;

/** runs in the browser: one probe per tile whose box is on screen (and inside its rail's own scroll window) */
export function probeVisibleTiles(): RawProbe[] {
  const RAIL = '.row-track, .lps-row, .ld-grid, .tl-rail';
  const rails = Array.from(document.querySelectorAll<HTMLElement>(RAIL));
  const tiles = Array.from(document.querySelectorAll<HTMLElement>('#main .card, #main .lps-tile'));
  const out: RawProbe[] = [];
  const perRail = new Map<string, number>();
  for (const t of tiles) {
    const r = t.getBoundingClientRect();
    if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= window.innerHeight || r.right <= 0 || r.left >= window.innerWidth) continue;
    const rail = t.closest<HTMLElement>(RAIL);
    if (rail) {
      const rr = rail.getBoundingClientRect();
      if (r.right < rr.left + 8 || r.left > rr.right - 8) continue; // scrolled out of its rail
    }
    if (getComputedStyle(t).visibility === 'hidden' || t.classList.contains('skeleton')) continue;
    const railNo = rail ? rails.indexOf(rail) : -1;
    const key = String(railNo);
    const index = perRail.get(key) ?? 0;
    perRail.set(key, index + 1);
    const label = (t.querySelector('.card-title, .lps-name')?.textContent ?? t.getAttribute('aria-label') ?? '').trim().slice(0, 60);
    const art = t.querySelector<HTMLElement>('.card-art .art, .lps-pic .art, .art');
    const base = { rail: railNo, index, label, w: 0, h: 0, loaded: false, naturalWidth: 0, src: '' };
    // a collection hub tile is a generated SVG cover (drawn locally, it cannot fail to load)
    const gen = !art ? (t.classList.contains('ccover') ? t : t.querySelector<HTMLElement>('svg.ccover-art')) : null;
    if (gen) { out.push({ ...base, kind: 'data', w: gen.getBoundingClientRect().width, h: gen.getBoundingClientRect().height }); continue; }
    if (!art) { out.push({ ...base, kind: 'none' }); continue; }
    const ar = art.getBoundingClientRect();
    base.w = ar.width;
    base.h = ar.height;
    if (art instanceof HTMLImageElement) {
      const src = art.currentSrc || art.getAttribute('src') || '';
      const done = art.complete && !art.classList.contains('art-loading');
      out.push({ ...base, kind: src.startsWith('data:') ? 'data' : 'img', loaded: done, naturalWidth: art.naturalWidth, src: src.slice(0, 160) });
    } else if (art.classList.contains('art-empty')) out.push({ ...base, kind: 'empty' });
    else out.push({ ...base, kind: 'text' });
  }
  return out;
}

/** runs in the browser: the live strip's declared state and the live / sports previews actually playing */
export function previewStateInPage(): PreviewState {
  const strip = document.querySelector<HTMLElement>('[data-testid="live-preview-strip"]');
  const playing = Array.from(document.querySelectorAll<HTMLVideoElement>('.lps-pic video, .tl-tile video, .ld-tile video')).filter((v) => !v.paused && !v.ended && v.readyState >= 2).length;
  return { stripMode: strip?.dataset.preview, stripEngine: strip?.dataset.engine, stripDevice: strip?.dataset.device, playing };
}

/** the inputs shared/live/previewDevice.ts previewPolicy() takes, read from this browser */
export async function previewEnvOf(page: Page) {
  return page.evaluate(() => {
    const w = window as unknown as { MediaSource?: unknown; ManagedMediaSource?: unknown };
    const v = document.createElement('video');
    const nav = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean } };
    return {
      ua: navigator.userAgent,
      tvLayout: document.documentElement.classList.contains('layout-tv'),
      narrow: matchMedia('(max-width: 760px)').matches,
      touch: navigator.maxTouchPoints > 0,
      mse: w.MediaSource !== undefined,
      managedMse: w.ManagedMediaSource !== undefined,
      nativeHls: v.canPlayType('application/vnd.apple.mpegurl') !== '',
      deviceMemory: nav.deviceMemory,
      cores: navigator.hardwareConcurrency,
      saveData: nav.connection?.saveData,
      reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    };
  });
}

/**
 * Walk a page the way a person does: every rail from its start to its end in screen-wide steps, the page top to bottom, and at each stop wait
 * for the tiles in view to settle (their pictures load only when near the screen) before reading them. Returns every distinct tile seen.
 */
export async function walkPage(page: Page, name: string, o: { maxStops?: number; settleMs?: number } = {}): Promise<TileProbe[]> {
  const seen = new Map<string, TileProbe>();
  const settleMs = o.settleMs ?? 6000;
  const read = async () => {
    // pictures of the tiles in view: give them time to load, then read whatever the state is
    const deadline = Date.now() + settleMs;
    let probes = await page.evaluate(probeVisibleTiles);
    while (probes.some((p) => p.kind === 'img' && !p.loaded) && Date.now() < deadline) {
      await page.waitForTimeout(250);
      probes = await page.evaluate(probeVisibleTiles);
    }
    for (const p of probes) {
      const key = `${p.rail}|${p.label}|${p.index}`;
      const prev = seen.get(key);
      if (!prev || (!prev.loaded && p.loaded)) seen.set(key, { ...p, page: name });
    }
  };
  await page.waitForTimeout(1200);
  const stops = o.maxStops ?? 14;
  // vertical: down the page
  const pageH = await page.evaluate(() => document.documentElement.scrollHeight);
  const vh = page.viewportSize()?.height ?? 900;
  const vStops = Math.min(stops, Math.ceil(pageH / (vh * 0.8)));
  for (let s = 0; s < vStops; s++) {
    await page.evaluate((y) => window.scrollTo(0, y), Math.round(s * vh * 0.8));
    await page.waitForTimeout(350);
    // horizontal: every rail in view, start to end
    const rails = await page.evaluate(() => Array.from(document.querySelectorAll<HTMLElement>('.row-track, .ld-grid, .tl-rail, .lps-row')).map((el, i) => ({ i, top: el.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom, max: el.scrollWidth - el.clientWidth, w: el.clientWidth })).filter((r) => r.bottom > 0 && r.top < window.innerHeight));
    await read();
    for (const r of rails) {
      const steps = Math.min(8, Math.ceil(r.max / (r.w * 0.85)));
      for (let k = 1; k <= steps; k++) {
        await page.evaluate(([i, x]) => { document.querySelectorAll<HTMLElement>('.row-track, .ld-grid, .tl-rail, .lps-row')[i!]!.scrollLeft = x!; }, [r.i, Math.round(k * r.w * 0.85)] as const);
        await page.waitForTimeout(250);
        await read();
      }
      await page.evaluate((i) => { document.querySelectorAll<HTMLElement>('.row-track, .ld-grid, .tl-rail, .lps-row')[i]!.scrollLeft = 0; }, r.i);
    }
  }
  await page.evaluate(() => window.scrollTo(0, 0));
  return [...seen.values()];
}
