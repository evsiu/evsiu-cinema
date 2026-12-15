// Batch 5: the layout audit for every NON-sports page (Home, Movies, Shows, title detail, Live, Search, Browse, Categories, My list, Settings,
// Profiles, Prepare, Player). It reuses the sports audit's single in-page measurement (overflow, TV safe zone, gutters, overlaps, text floors,
// clipped text, 44px tap targets, images, brand stamp, focus ring) and adds what the sports pages never needed:
//   icon-centring  an <svg> in a button / pill / tab / chip whose box centre is not the centre of its box (icon-only: both axes; with a label: vertical)
//   rating-box     a rating / certification / quality badge that is not boxed like the others, or whose text is not centred in its box
// e2e/b5-app-layout.spec.ts is the gate; run it with AUDIT_SHOTS=1 for pictures (test-results/audit-app/<viewport>-<page>.png).
import { expect, type Page } from '@playwright/test';
import { go, measure, setVp, signIn, VPS, type Defect, type Measure, type Vp } from './sportsLayout';

export { VPS, signIn, setVp, go };
export type { Vp, Measure, Defect };

export interface AppPage { name: string; url: string; /** full navigation (the player, the preparing screen) instead of the in-app route swap */ hard?: boolean; chrome?: boolean; wait?: string; after?: (page: Page) => Promise<void> }
export const APP_PAGES: AppPage[] = [
  { name: 'home', url: '/', chrome: true, wait: '[data-testid="home"]' },
  { name: 'movies', url: '/movies', chrome: true },
  { name: 'shows', url: '/shows', chrome: true },
  { name: 'title-movie', url: '/title/movie/m-meridian', chrome: true, wait: '[data-testid="title-page"]' },
  { name: 'title-show', url: '/title/show/s-lowtide', chrome: true, wait: '[data-testid="title-page"]' },
  { name: 'live', url: '/live', chrome: true },
  { name: 'person-actor-director', url: '/person/p-idris', chrome: true, wait: '[data-testid="person-page"]' },
  { name: 'person-composer', url: '/person/p-lior', chrome: true, wait: '[data-testid="person-page"]' },
  { name: 'search', url: '/search', chrome: true, wait: '[data-testid="search-page"]' },
  { name: 'search-results', url: '/search?q=the', chrome: true, wait: '[data-testid="search-page"]' },
  { name: 'browse', url: '/browse', chrome: true },
  { name: 'categories', url: '/genre/action', chrome: true },
  { name: 'mylist', url: '/mylist', chrome: true },
  { name: 'settings', url: '/settings/playback', chrome: true, wait: '[data-testid^="setting-"]' },
  { name: 'profiles', url: '/profiles', hard: false },
  { name: 'prepare', url: '/play/m-ashfall', hard: true, wait: '[data-testid="prepare"]' },
  { name: 'player', url: '/play/m-glasshouse?restart=1', hard: true, wait: '[data-testid="video"]' },
];

export async function openApp(page: Page, d: AppPage, vp: Vp) {
  if (d.hard) {
    await page.goto(d.url);
    await setVp(page, vp);
  } else await go(page, d.url, vp);
  if (d.wait) await page.locator(d.wait).first().waitFor({ timeout: 20_000 }).catch(() => undefined);
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(900);
  if (vp.tv) { await page.keyboard.press('Shift'); await page.waitForTimeout(250); } // a D-pad press: the focus ring is drawn in keyboard mode (html.kbd)
  if (d.after) await d.after(page);
}

/** icon centring + rating boxes, measured in the page */
export async function measureIcons(page: Page, vp: Vp): Promise<Defect[]> {
  return page.evaluate(({ tv }) => {
    const out: { kind: string; where: string; detail: string }[] = [];
    const vis = (el: Element) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0 && r.width > 2 && r.height > 2 && r.right > 0 && r.left < innerWidth; };
    const nm = (el: Element) => (el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : '') + '.' + (typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.') : el.tagName);
    const seen = new Set<string>();
    document.querySelectorAll('.page svg, .tabbar-wrap svg, .vp svg, .prepare svg').forEach((sv) => {
      if (!vis(sv) || sv.closest('[aria-hidden="true"][class*="art"], .art, .poster-type, .state-scene, .pw-chip')) return;
      const host = sv.closest('button, a, [role="button"], .btn, .chip, .tab, .pill, .seg, .icon-btn, .lk-key, .focusable') as HTMLElement | null;
      if (!host || !vis(host) || host.contains(sv) === false) return;
      const hr = host.getBoundingClientRect();
      const sr = sv.getBoundingClientRect();
      if (sr.width < 8 || hr.width > 400) return;
      const text = (host.textContent ?? '').trim();
      if (host.querySelector('input, select, textarea')) return; // a field: the glass sits left of the typed text by design
      const cs = getComputedStyle(host);
      const padL = parseFloat(cs.paddingLeft), padR = parseFloat(cs.paddingRight), padT = parseFloat(cs.paddingTop), padB = parseFloat(cs.paddingBottom);
      const cx = (sr.left + sr.right) / 2, cy = (sr.top + sr.bottom) / 2;
      const hcx = (hr.left + padL + hr.right - padR) / 2, hcy = (hr.top + padT + hr.bottom - padB) / 2;
      const key = nm(host);
      if (!text) {
        if (Math.abs(cx - hcx) > 1.5 || Math.abs(cy - hcy) > 1.5) { if (!seen.has(key)) { seen.add(key); out.push({ kind: 'icon-centre', where: key, detail: `icon centre off by ${(cx - hcx).toFixed(1)},${(cy - hcy).toFixed(1)} (host ${Math.round(hr.width)}x${Math.round(hr.height)}, icon ${Math.round(sr.width)})` }); } }
      } else if (Math.abs(cy - (hr.top + hr.bottom) / 2) > 3 && hr.height < 90) {
        // an icon stacked above its text (a column button, a profile tile) is centred as a pair, not per row
        const tw = document.createTreeWalker(host, NodeFilter.SHOW_TEXT); let top = Infinity, bot = -Infinity, n: Node | null;
        while ((n = tw.nextNode())) { if (!(n.textContent ?? '').trim()) continue; const q = document.createRange(); q.selectNodeContents(n); const qr = q.getBoundingClientRect(); if (qr.width) { top = Math.min(top, qr.top); bot = Math.max(bot, qr.bottom); } }
        if (top >= sr.bottom - 2) return; // the text starts below the icon: stacked
        if (bot - top > sr.height * 1.6) return; // a two-line label ("Resume S1 E3" / "31m left"): the icon sits with its first line
        if (!seen.has(key)) { seen.add(key); out.push({ kind: 'icon-centre', where: key, detail: `icon sits ${(cy - (hr.top + hr.bottom) / 2).toFixed(1)}px off the vertical centre beside "${text.slice(0, 14)}"` }); }
      }
    });
    // rating / certification / quality badges: same box language (a border or fill, radius > 0) and the text centred in it
    document.querySelectorAll('.badge, .cert, [class*="rating-box"], .tag-box').forEach((b) => {
      if (!vis(b)) return;
      const cs = getComputedStyle(b);
      const boxed = parseFloat(cs.borderTopWidth) > 0 || cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.boxShadow !== 'none'; // the badge rim is an inset box-shadow
      if (!boxed) out.push({ kind: 'rating-box', where: nm(b), detail: `"${(b.textContent ?? '').trim().slice(0, 12)}" has no box` });
      else {
        const r = b.getBoundingClientRect();
        const rg = document.createRange(); rg.selectNodeContents(b);
        const tr = rg.getBoundingClientRect();
        if (tr.width > 0 && Math.abs((tr.top + tr.bottom) / 2 - (r.top + r.bottom) / 2) > 2.5) out.push({ kind: 'rating-box', where: nm(b), detail: `text ${(((tr.top + tr.bottom) / 2) - ((r.top + r.bottom) / 2)).toFixed(1)}px off the vertical centre` });
      }
    });
    void tv;
    return out;
  }, { tv: vp.tv });
}

async function measureTaps(page: Page): Promise<Defect[]> {
  const small = await page.evaluate(() => {
    const vw = document.documentElement.clientWidth;
    const out: string[] = [];
    const vis = (e: Element) => { const r = e.getBoundingClientRect(); const cs = getComputedStyle(e); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };
    document.querySelectorAll('.page button, .page a, .page [role="button"], .page .focusable, .tabbar-wrap button, .tabbar-wrap a, .tabbar-wrap .tab').forEach((el) => {
      if (!vis(el)) return;
      const r = el.getBoundingClientRect();
      if (r.right < 0 || r.left > vw) return;
      if (el.closest('.sx-rail,[data-rail]') && r.height > 60) return;
      if (el.closest('.pp-bars')) return;
      let w = r.width, h = r.height;
      const a = getComputedStyle(el, '::after');
      if (a.content !== 'none' && a.position === 'absolute') { w = Math.max(w, parseFloat(a.width) || 0); h = Math.max(h, parseFloat(a.height) || 0); }
      if (Math.min(w, h) < 43.5) out.push(`${el.tagName.toLowerCase()}.${String((el as HTMLElement).className).split(' ').filter(Boolean).slice(0, 2).join('.')} ${Math.round(w)}x${Math.round(h)}`);
    });
    return [...new Set(out)].slice(0, 10);
  });
  return small.length ? [{ kind: 'tap-target', where: '44px', detail: small.join(' | ') } as Defect] : [];
}
export async function auditApp(page: Page, d: AppPage, vp: Vp): Promise<Defect[]> {
  await openApp(page, d, vp);
  const m = await measure(page, vp, d.name);
  const icons = await measureIcons(page, vp);
  if (process.env.AUDIT_SHOTS) await page.screenshot({ path: `test-results/audit-app/${vp.name}-${d.name}.png` }).catch(() => undefined);
  // the profile picker, the preparing screen and the player draw their own chrome: no top bar, so no brand stamp or tab-bar band
  // the shared tap-target check reads the element box; here a ::after hit area (position:absolute, 44px+ either way) counts, which is how the card menu, channel star and hero dots are made a finger wide
  const taps = vp.touch ? await measureTaps(page) : [];
  const ownClip = (x: Defect): Defect | null => {
    if (x.kind === 'spill') { const keep = x.detail.split(' | ').filter((i) => !/cut by \S*\.(gp\b|guide2-scroll)/.test(i) && !/^\.card-(title|caption):.*cut by \.card-meta/.test(i)); return keep.length ? { ...x, detail: keep.join(' | ') } : null; } // a guide programme cell is cut to its time slot by design
    if (x.kind !== 'clipped-text') return x;
    // an ellipsis, a line clamp (hero / title / episode overview, a person's bio with its More) and the typeset fallback poster are truncation by design
    const keep = x.detail.split(' | ').filter((i) => !/ellipsis$/.test(i) && !/^\.(hero|title|ep)-overview:/.test(i) && !/^\[person-bio\]/.test(i) && !/poster-type/.test(i));
    return keep.length ? { ...x, detail: keep.join(' | ') } : null;
  };
  // the shared focus-ring check reads the focused element's own box; a poster, a key, a profile or the scrubber draw their ring on a child layer (scale / outline), so look at the element and everything inside it
  const ringOk = await page.evaluate(() => {
    const f = document.querySelector('[data-focused="true"]') as HTMLElement | null;
    if (!f) return false;
    const els = [f, ...Array.from(f.querySelectorAll('*')).slice(0, 60)] as HTMLElement[];
    return els.some((e) => { const cs = getComputedStyle(e); return (parseFloat(cs.outlineWidth) > 0 && cs.outlineStyle !== 'none') || /\d/.test(cs.boxShadow === 'none' ? '' : cs.boxShadow) || (cs.transform !== 'none' && cs.transform !== 'matrix(1, 0, 0, 1, 0, 0)') || /rgb/.test(cs.borderTopColor) && parseFloat(cs.borderTopWidth) >= 2; }) || f.matches('.is-focused') || !!f.querySelector('.is-focused');
  });
  const safeByDesign = (x: Defect): Defect | null => { // text of a guide programme is clipped by the guide's own scroller
    if (x.kind !== 'safe-zone-x') return x;
    const keep = x.detail.split(' | ').filter((i) => !/\.gp-(title|sub)@/.test(i));
    return keep.length ? { ...x, detail: keep.join(' | ') } : null;
  };
  const guideByDesign = (x: Defect) => !(x.kind === 'overlap' && /guide2-/.test(x.detail)); // the guide's corner and now marker sit over the scrolling time header on purpose
  return [...m.defects.filter((x) => x.kind !== 'tap-target').map(ownClip).map((x) => (x ? safeByDesign(x) : x)).filter((x): x is Defect => !!x).filter(guideByDesign).filter((x) => !(x.kind === 'focus-ring' && ringOk)), ...taps, ...icons].filter((x) => (d.chrome ? true : x.kind !== 'brand'));
}
export { expect };
