// Shared by e2e/r47-sports-layout.spec.ts (the gate) and scripts/sports-audit/sports-layout.spec.ts (the full audit with pictures):
// the sports pages, the viewports, and ONE in-page measurement that returns every layout defect it can find as plain data.
import { expect, type BrowserContext, type Page } from '@playwright/test';

export interface Vp { name: string; w: number; h: number; tv: boolean; touch: boolean; scale: number }
/** scale = CSS px per 1920-wide px: a 1280x720 Fire TV viewport is the 1080p UI at DPR 1.5, so its safe zone and text floors are 2/3 of the 1080p ones */
export const VPS: Vp[] = [
  { name: 'tv1080', w: 1920, h: 1080, tv: true, touch: false, scale: 1 },
  { name: 'tv720', w: 1280, h: 720, tv: true, touch: false, scale: 1280 / 1920 },
  { name: 'desk1080', w: 1920, h: 1080, tv: false, touch: false, scale: 1 },
  { name: 'tablet', w: 820, h: 1180, tv: false, touch: true, scale: 1 },
  { name: 'phone', w: 390, h: 844, tv: false, touch: true, scale: 1 },
  { name: 'small', w: 360, h: 640, tv: false, touch: true, scale: 1 },
];

/**
 * The app decides its own layout (web/src/app/layout.ts): a TV user agent, or `?layout=tv|web` (remembered). The audit takes the SAME path, so it sees real TV
 * mode (html.layout-tv + kbd + the glass mode the app picks), never a class it pasted on. `quiet` is the mock's real-shaped off day (nothing live anywhere,
 * no scripted guide event: the empty timeline, F1 between sessions); the default mock keeps a game in progress by the clock.
 */
/**
 * The layout gates must not depend on the hour they run. The mock derives game states from the clock (web/src/data/mock/sportsHub.ts: games from
 * 17:00 ET, 75 min apart), so a live NHL game's "P1 6:11" kicker only existed around 23:00 UTC and the gate failed only then (12 Dec, integration
 * 3368cdc). Pin the browser clock to 18:30 ET of the mock's current day: the busiest moment (several games in progress, the longest kickers), and
 * the time then flows naturally from there. Call before the first page of the context opens.
 */
export const SPORTS_GATE_TIME = (now = Date.now()) => new Date(`${new Date(now - 5 * 3600_000).toISOString().slice(0, 10)}T23:30:00Z`);
export async function pinSportsClock(ctx: BrowserContext) {
  await ctx.clock.install({ time: SPORTS_GATE_TIME() });
}
export const entryQuery = (vp?: Vp, quiet = false) => `mockSpeed=6${quiet ? '&mockQuiet=1' : '&mockQuiet=0'}${vp ? `&layout=${vp.tv ? 'tv' : 'web'}` : ''}`;
export async function signIn(page: Page, vp?: Vp, quiet = false) {
  await page.addInitScript(() => {
    (window as any).__cls = 0;
    try { new PerformanceObserver((l) => { for (const e of l.getEntries() as any[]) if (!e.hadRecentInput) { (window as any).__cls += e.value; const w = window as any; w.__clsSrc = (w.__clsSrc ?? []).concat((e.sources ?? []).map((x: any) => `${x.node?.className ?? x.node?.nodeName}:${Math.round(e.value * 1000) / 1000}@${Math.round(e.startTime)}ms y${Math.round(x.previousRect?.y ?? 0)}>${Math.round(x.currentRect?.y ?? 0)} h${Math.round(x.previousRect?.height ?? 0)}>${Math.round(x.currentRect?.height ?? 0)}`)).slice(0, 6); } }).observe({ type: 'layout-shift', buffered: true } as any); } catch { /* not supported */ }
  });
  await page.goto(`/profiles?${entryQuery(vp, quiet)}`);
  await page.evaluate(() => localStorage.clear());
  await page.goto(`/profiles?${entryQuery(vp, quiet)}`);
  await page.getByTestId('profile-edison').click();
  await expect(page.getByTestId('home')).toBeVisible();
  // scores shown: spoiler-free hides the numerals, which are the widest things on the page
  await page.goto('/settings/sports');
  await page.getByTestId('setting-spoilerFree').click();
  // park the pointer: the Sports pane's row sits where the Watch timeline's tiles open next, and a hovered tile lifts 2 px
  await page.mouse.move(0, 0);
}
export async function setVp(page: Page, vp: Vp) {
  await page.setViewportSize({ width: vp.w, height: vp.h });
  // the layout class comes from the app (UA / ?layout= via signIn(page, vp)); a mismatch is an audit setup bug, not something to paper over with a pasted class
  const tv = await page.evaluate(() => document.documentElement.classList.contains('layout-tv'));
  if (tv !== vp.tv) throw new Error(`audit viewport ${vp.name} wants layout-${vp.tv ? 'tv' : 'web'} but the app is in layout-${tv ? 'tv' : 'web'}: pass the viewport to signIn(page, vp)`);
}
export async function go(page: Page, url: string, vp?: Vp) {
  await page.evaluate(() => { (window as any).__cls = 0; (window as any).__clsSrc = []; });
  // an entry as the router writes it, with a key of its own: without one every page opened here is "default", and Back can't tell which one to restore
  await page.evaluate((u) => {
    const idx = ((history.state as { idx?: number } | null)?.idx ?? 0) + 1;
    history.pushState({ usr: null, key: Math.random().toString(36).slice(2, 10), idx }, '', u);
    window.dispatchEvent(new PopStateEvent('popstate'));
  }, url);
  await page.waitForTimeout(600);
  // the route swap itself (the old page's <main> giving way to the new one, a lazy chunk arriving) is not the page's own shift; what loads after it is
  await page.evaluate(() => { (window as any).__cls = 0; (window as any).__clsSrc = []; });
  await page.waitForTimeout(700);
  await page.evaluate(() => { window.scrollTo(0, 0); document.querySelectorAll('.page, main').forEach((e) => { (e as HTMLElement).scrollTop = 0; }); });
  if (vp) {
    // the harness's own class switch / resize is not the page's doing: its shift is taken back out
    const c0 = await page.evaluate(() => (window as any).__cls ?? 0);
    await setVp(page, vp);
    await page.waitForTimeout(250);
    await page.evaluate((c) => { (window as any).__cls = c; }, c0);
  }
}

const tomorrow = () => new Date(Date.now() - 5 * 3600_000 + 86400_000).toISOString().slice(0, 10);
const yesterday = () => new Date(Date.now() - 5 * 3600_000 - 86400_000).toISOString().slice(0, 10);
export interface PageDef { name: string; url: string; tab?: string; click?: string; /** testids clicked, in order, after `click` (a tab on the page that opened) */ then?: string[]; bracket?: boolean; hubView?: 'home' | 'watch' | 'scores'; /** the odds + win-probability switches are turned ON before the page opens (they stay on for the pages after it: keep these last) */ odds?: boolean }
export function pageDefs(): PageDef[] {
  const y = yesterday(), tm = tomorrow();
  const tabs = (id: string, name: string, which = ['scores', 'standings', 'leaders', 'news']): PageDef[] => which.map((t) => ({ name: `${name}-${t}`, url: `/sports/league/${id}`, tab: t }));
  return [
    { name: 'hub', url: '/sports' }, { name: 'hub-home', url: '/sports', hubView: 'home' }, { name: 'hub-watch', url: '/sports', hubView: 'watch' }, { name: 'hub-leagues', url: '/sports', hubView: 'scores' }, { name: 'olympics', url: '/sports/olympics' }, { name: 'f1-analytics', url: '/sports/f1' },
    ...tabs('nba', 'nba'), ...tabs('nhl', 'nhl', ['scores', 'standings']), ...tabs('mlb', 'mlb', ['scores', 'standings']), ...tabs('nfl', 'nfl', ['scores', 'standings']),
    ...tabs('eng.1', 'epl', ['scores', 'standings', 'leaders']), ...tabs('usa.1', 'mls', ['scores', 'standings']),
    ...tabs('atp', 'atp', ['scores', 'standings', 'leaders', 'news']), ...tabs('pga', 'pga', ['scores', 'standings', 'leaders']), ...tabs('ufc', 'ufc', ['scores', 'standings']),
    ...tabs('f1', 'f1', ['scores', 'standings', 'leaders']),
    { name: 'ncaa-bracket', url: '/sports/league/mens-college-basketball', tab: 'standings', bracket: true },
    { name: 'game-nba', url: `/sports/game/nba/nba-${y}-0` }, { name: 'game-nhl', url: `/sports/game/nhl/nhl-${y}-0` }, { name: 'game-mlb', url: `/sports/game/mlb/mlb-${y}-0` },
    { name: 'game-nfl', url: `/sports/game/nfl/nfl-${y}-0` }, { name: 'game-epl', url: `/sports/game/eng.1/eng.1-${y}-0` },
    { name: 'game-nba-pre', url: `/sports/game/nba/nba-${tm}-0` }, { name: 'game-nfl-pre', url: `/sports/game/nfl/nfl-${tm}-0` }, { name: 'game-epl-pre', url: `/sports/game/eng.1/eng.1-${tm}-0` },
    { name: 'team-nba', url: '/sports/league/nba', tab: 'standings', click: '[data-testid^="st-"]' },
    { name: 'player-nba', url: '/sports/league/nba', tab: 'leaders', click: '[data-testid^="leader-row-"]' },
    // batch 4: the game modules (a final and a game in progress), team depth / injuries / rank strips, the player career and season log, the playoff picture
    { name: 'game-nba-live', url: `/sports/game/nba/nba-${y}-0~in` }, { name: 'game-nfl-live', url: `/sports/game/nfl/nfl-${y}-0~in` },
    { name: 'team-nfl', url: '/sports/league/nfl', tab: 'standings', click: '[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])' },
    { name: 'team-nfl-depth', url: '/sports/league/nfl', tab: 'standings', click: '[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])', then: ['tp-tab-depth'] },
    { name: 'team-nfl-injuries', url: '/sports/league/nfl', tab: 'standings', click: '[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])', then: ['tp-tab-injuries'] },
    { name: 'team-nba-stats', url: '/sports/league/nba', tab: 'standings', click: '[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])', then: ['tp-tab-stats'] },
    { name: 'player-nfl', url: '/sports/league/nfl', tab: 'leaders', click: '[data-testid^="leader-row-"]' },
    { name: 'player-nfl-career', url: '/sports/league/nfl', tab: 'leaders', click: '[data-testid^="leader-row-"]', then: ['pp-tab-career'] },
    { name: 'player-nba-log', url: '/sports/league/nba', tab: 'leaders', click: '[data-testid^="leader-row-"]', then: ['pp-tab-log'] },
    { name: 'player-nba-splits', url: '/sports/league/nba', tab: 'leaders', click: '[data-testid^="leader-row-"]', then: ['pp-tab-splits'] },
    { name: 'nfl-playoff', url: '/sports/league/nfl', tab: 'standings', then: ['st-pic-picture'] }, { name: 'nba-playoff', url: '/sports/league/nba', tab: 'standings', then: ['st-pic-picture'] },
    { name: 'event-atp', url: '/sports/league/atp', tab: 'scores', click: '.sg-card' }, { name: 'event-pga', url: '/sports/league/pga', tab: 'scores', click: '.sg-card' }, { name: 'event-ufc', url: '/sports/league/ufc', tab: 'scores', click: '.sg-card' },
    { name: 'event-f1', url: '/sports/league/f1', tab: 'scores', click: '.sg-card' },
    // batch 13: every sport's own game page in progress (baseball diamond, hockey rink, soccer rail), rugby, cricket, a team and a player page of every team sport, the events with large cutouts
    { name: 'game-mlb-live', url: `/sports/game/mlb/mlb-${y}-0~in` }, { name: 'game-nhl-live', url: `/sports/game/nhl/nhl-${y}-0~in` }, { name: 'game-epl-live', url: `/sports/game/eng.1/eng.1-${y}-0~in` },
    { name: 'rugby-scores', url: '/sports/league/180659', tab: 'scores' }, { name: 'rugby-standings', url: '/sports/league/180659', tab: 'standings' }, { name: 'game-rugby', url: `/sports/game/180659/180659-${y}-0` },
    { name: 'cricket', url: '/sports/cricket' },
    ...(['mlb', 'nhl', 'eng.1', 'usa.1', '180659'] as const).flatMap((id) => [
      { name: `team-${id}`, url: `/sports/league/${id}`, tab: 'standings', click: '[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])' },
      { name: `player-${id}`, url: `/sports/league/${id}`, tab: 'leaders', click: '[data-testid^="leader-row-"]' },
    ] as PageDef[]),
    { name: 'team-mlb-roster', url: '/sports/league/mlb', tab: 'standings', click: '[data-testid^="st-"]:not([data-testid^="st-pic"]):not([data-testid^="st-group"])', then: ['tp-tab-roster'] },
    { name: 'player-mlb-log', url: '/sports/league/mlb', tab: 'leaders', click: '[data-testid^="leader-row-"]', then: ['pp-tab-log'] },
    // odds line movement, last: the switches stay on for what follows
    { name: 'game-epl-odds', url: `/sports/game/eng.1/eng.1-${y}-0`, odds: true }, { name: 'game-nba-pre-odds', url: `/sports/game/nba/nba-${tm}-0`, odds: true }, { name: 'game-nfl-odds', url: `/sports/game/nfl/nfl-${y}-0`, odds: true },
  ];
}

/** turn the two market switches on (Settings → Sports data), then come back to the page the caller opens next */
export async function setMarketOn(page: Page) {
  for (const key of ['sportsOdds', 'sportsWinProb']) {
    await page.goto('/settings/sports');
    const b = page.getByTestId(`setting-${key}`);
    await b.waitFor({ timeout: 8000 });
    for (let i = 0; i < 3 && !(await b.innerText()).includes('On'); i++) await b.click();
  }
}
const marketOn = new WeakSet<Page>();
export async function openPage(page: Page, d: PageDef, vp: Vp) {
  if (d.odds && !marketOn.has(page)) { await setMarketOn(page); marketOn.add(page); await go(page, '/sports', vp); }
  await go(page, d.url, vp);
  if (d.hubView) { await page.getByTestId(`sports-view-${d.hubView}`).click({ timeout: 2500 }).catch(() => undefined); await page.waitForTimeout(700); }
  if (d.tab) { await page.getByTestId(`league-tab-${d.tab}`).click({ timeout: 2500 }).catch(() => undefined); await page.waitForTimeout(500); }
  if (d.bracket) { await page.getByTestId('stview-bracket').click({ timeout: 2500 }).catch(() => undefined); await page.waitForTimeout(800); }
  if (d.click) { await page.locator(d.click).first().click({ timeout: 2500 }).catch(() => undefined); await page.waitForTimeout(1200); }
  for (const t of d.then ?? []) { await page.getByTestId(t).click({ timeout: 2500 }).catch(() => undefined); await page.waitForTimeout(900); }
  await page.waitForLoadState('networkidle').catch(() => undefined);
  await page.waitForTimeout(500);
}

export interface Defect { kind: string; where: string; detail: string }
export interface Measure { page: string; vp: string; scrollW: number; clientW: number; cls: number; minLeft: number; maxRight: number; radii: string[]; defects: Defect[] }

/** run inside the page: every check on the current document. `scale` shrinks the 1080p limits for the 720p TV viewport. */
export async function measure(page: Page, vp: Vp, name: string): Promise<Measure> {
  const r = await page.evaluate(({ tv, touch, scale, vpName }) => {
    // entrance animations (the F1 chart's labels pop in over ~2s with a scale) are measured at their resting state, not mid-flight
    try { document.getAnimations().forEach((an) => { try { an.finish(); } catch { /* infinite loop */ } }); } catch { /* old engine */ }
    const de = document.documentElement;
    const vw = de.clientWidth, vh = innerHeight;
    const defects: { kind: string; where: string; detail: string }[] = [];
    const add = (kind: string, where: string, detail: string) => defects.push({ kind, where, detail });
    const own = (el: Element) => (el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : '') + '.' + (typeof el.className === 'string' && el.className ? el.className.split(/\s+/).filter((c) => c && !/^(focusable|is-focused|fx)$/.test(c)).slice(0, 3).join('.') : el.tagName.toLowerCase());
    const cn = (el: Element) => (typeof el.className === 'string' && el.className) || el.getAttribute('data-testid') || !el.parentElement ? own(el) : `${own(el.parentElement)}>${el.tagName.toLowerCase()}`;
    const fixedOf = (el: Element) => { for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) if (getComputedStyle(a).position === 'fixed') return a; return null; };
    // aria-hidden hides from the accessibility tree, NOT from the eye: a decorative label ("Live", a team-code badge) is painted text and
    // must meet the floors. Only what is really not painted (display/visibility/opacity, sr-only clip, [hidden], script/style) is skipped.
    const visible = (el: Element) => {
      const cs = getComputedStyle(el);
      if (cs.visibility === 'hidden' || cs.display === 'none' || +cs.opacity === 0) return false;
      if (el.closest('script,style,.sr-only,[hidden],title,desc')) return false; // <title> / <desc> inside an svg are tooltips, never painted
      return true;
    };
    const SAFE_X = 96 * scale, SAFE_Y = 54 * scale;
    // the floors the CSS promises: 28 / 22px on a 1080p TV, 19 / 15px at a 1280x720 viewport (html.layout-tv --tv-dat / --tv-lab), 14px everywhere else
    const floorData = tv ? (scale < 1 ? 19 : 28) : 14, floorLabel = tv ? (scale < 1 ? 15 : 22) : 14;
    // overflow
    if (de.scrollWidth > de.clientWidth + 1) add('overflow-x', 'document', `scrollWidth ${de.scrollWidth} > ${de.clientWidth}`);
    if (document.body.scrollWidth > de.clientWidth + 1 && de.scrollWidth <= de.clientWidth + 1) add('overflow-x', 'body', `body scrollWidth ${document.body.scrollWidth}`);
    const wide: string[] = [];
    document.querySelectorAll('.page *').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width > vw + 2 && visible(el)) {
        let scroller = false; // wide on purpose: inside its own horizontal scroller (a line score, a bracket, a rail)
        for (let a = el.parentElement; a && a !== document.body; a = a.parentElement) { const o = getComputedStyle(a).overflowX; if (o === 'auto' || o === 'scroll' || o === 'hidden') { scroller = true; break; } }
        if (!scroller) wide.push(`${cn(el)} ${Math.round(r.width)}`);
      }
    });
    if (wide.length) add('overflow-x', 'wide-elements', [...new Set(wide)].slice(0, 5).join(' | '));
    // text nodes with their rects
    interface T { el: Element; text: string; r: DOMRect; fs: number; wm: boolean; raw: DOMRect }
    const texts: T[] = [];
    const w = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    for (let n = w.nextNode(); n; n = w.nextNode()) {
      const t = (n.textContent ?? '').trim(); const el = n.parentElement;
      if (!t || !el || !visible(el)) continue;
      const rg = document.createRange(); rg.selectNodeContents(n);
      const r = rg.getBoundingClientRect();
      const raw = r;
      if (r.width < 2 || r.height < 2) continue;
      // clipped away by a scroller / overflow:hidden ancestor, or off a horizontally scrolling rail
      let clipped = false;
      for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const ar = a.getBoundingClientRect();
          if (r.right < ar.left + 1 || r.left > ar.right - 1 || r.bottom < ar.top + 1 || r.top > ar.bottom - 1) { clipped = true; break; }
        }
      }
      if (clipped) continue;
      // the visible part: an ellipsised / overflow-hidden box shows only its own area
      let vr = r;
      // a tight line-height (score numerals) makes the glyph box taller than the line box: only the line box counts vertically
      if (getComputedStyle(el).display !== 'inline') { const er = el.getBoundingClientRect(); vr = new DOMRect(r.left, Math.max(r.top, er.top), r.width, Math.max(0, Math.min(r.bottom, er.bottom) - Math.max(r.top, er.top))); }
      for (let a: Element | null = el; a && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if ((cs.overflowX !== 'visible' || cs.overflowY !== 'visible') && cs.display !== 'inline') {
          const ar = a.getBoundingClientRect();
          if (cs.overflowX !== 'visible') vr = new DOMRect(Math.max(vr.left, ar.left), vr.top, Math.max(0, Math.min(vr.right, ar.right) - Math.max(vr.left, ar.left)), vr.height);
          // (and a vertical scroller: a row half scrolled past its top edge shows only the part inside it; the Sports v2 Games list)
          if (cs.overflowY !== 'visible') vr = new DOMRect(vr.left, Math.max(vr.top, ar.top), vr.width, Math.max(0, Math.min(vr.bottom, ar.bottom) - Math.max(vr.top, ar.top)));
        }
      }
      if (vr.width < 2 || vr.height < 2) continue;
      // text inside an <svg> is sized in user units: its painted size is font-size x the transform scale
      let fs = parseFloat(getComputedStyle(el).fontSize);
      if (el.closest('svg')) { const m = (el as unknown as SVGGraphicsElement).getScreenCTM?.(); if (m) fs *= Math.hypot(m.a, m.b); }
      // a watermark (giant, <=15% alpha, pointer-events none: .lm-mark, .f1h-mark) is decoration: it still owes the size floor, never the gutter / overlap checks
      const col = getComputedStyle(el).color.match(/rgba?\(([^)]+)\)/);
      const alpha = col && col[1]!.split(',').length > 3 ? parseFloat(col[1]!.split(',')[3]!) : 1;
      texts.push({ el, text: t, r: vr, raw, fs, wm: alpha <= 0.15 && getComputedStyle(el).pointerEvents === 'none' });
    }
    const onScreenX = (t: T) => t.r.right > 0 && t.r.left < vw;
    // safe zone / gutters
    let minLeft = 1e9, maxRight = 0, maxEl = '';
    const out = new Set<string>();
    for (const t of texts) {
      if (!onScreenX(t) || t.wm) continue;
      // .s4-bleed is NOT skipped: it only cancels the page gutter so a rail can scroll to the edge; any text that is not inside a real rail (a timeline's empty-state note) sits at the gutter
      if (t.el.closest('.sx-rail,[data-rail],.rail-scroll,.tl-rail,.tl-chips,.row-track,.s4-rail,.sg-days')) continue; // rails scroll to the edge by design
      { let sc: Element | null = t.el.parentElement, inSc = false; while (sc && sc !== document.body) { const o = getComputedStyle(sc).overflowX; if ((o === 'auto' || o === 'scroll') && sc.scrollWidth > sc.clientWidth + 2) { inSc = true; break; } sc = sc.parentElement; } if (inSc) continue; } // any horizontally scrolling strip runs to the edge by design
      if (t.r.left < minLeft) minLeft = t.r.left;
      if (t.r.right > maxRight) { maxRight = t.r.right; maxEl = cn(t.el); }
      const inRail = !!t.el.closest('.tl-rail,.tl-chips,.row-track,.s4-rail,.sg-days'); // a rail runs off the right edge by design; its first tile still starts at the gutter
      if (tv && (t.r.left < SAFE_X - 1 || (!inRail && t.r.right > vw - SAFE_X + 1))) out.add(`${cn(t.el)}@${Math.round(t.r.left)}-${Math.round(t.r.right)}`);
    }
    if (out.size) add('safe-zone-x', `${SAFE_X}px`, [...out].slice(0, 8).join(' | '));
    if (!tv && minLeft < 15) add('gutter', 'phone', `content starts at ${Math.round(minLeft)}px (want 16)`);
    if (!tv && vw - maxRight < 15 && maxRight > 0) add('gutter', 'phone', `content ends ${Math.round(vw - maxRight)}px from the right edge (want 16) by ${maxEl}`);
    // fixed / sticky chrome inside the top and bottom safe bands (TV)
    if (tv) {
      const fx = new Set<string>();
      document.querySelectorAll('body *').forEach((el) => {
        const cs = getComputedStyle(el);
        if (cs.position !== 'fixed') return; // sticky chrome flows with the page until it sticks; only pinned chrome holds the band
        if (!visible(el)) return;
        const tx = texts.filter((t) => el.contains(t.el));
        for (const t of tx) if (t.r.bottom > vh - SAFE_Y + 1 || t.r.top < SAFE_Y - 1) fx.add(`${cn(t.el)} y${Math.round(t.r.top)}-${Math.round(t.r.bottom)}`);
      });
      if (fx.size) add('safe-zone-y', `${SAFE_Y}px`, [...fx].slice(0, 6).join(' | '));
    }
    // text floors
    const low = new Map<string, number>();
    for (const t of texts) {
      if (!onScreenX(t)) continue;
      // data = a figure with no letters (a score, a stat, a rank); movement arrows and badges are marks, not data
      // Settings > About build lines are labels: a short git sha can be all digits (CI's merge commit 4398330), which is still an id, not a figure
      // a title's facts line is one line of words in one size (Ready · 2026 · Drama · 8.4): its year and score are read with it; so is the count beside a row's name (26 Dec 2026)
      const data = /\d/.test(t.text) && !/[A-Za-z]/.test(t.el.textContent ?? '') && !t.el.closest('small,sub,.sx-chip,.sg-state,.st-move,.lg-mini-mv,.f1-move,.sw-badge,.st-hint,.st-rank-sub,.tl-jump,.build-grid,.title-meta,.row-title');
      const floor = data ? floorData : floorLabel;
      if (t.el.closest('.st-move,.lg-mini-mv,.sw-badge')) continue; // directional glyphs / count badges: marks with an aria-label, not text
      if (t.fs < floor - 0.1) low.set(`${cn(t.el)}${data ? ' (data)' : ''}`, Math.round(t.fs * 10) / 10);
    }
    if (low.size) add('text-floor', tv ? `${Math.round(floorLabel)}/${Math.round(floorData)}px` : '14px', [...low.entries()].slice(0, 40).map(([k, v]) => `${k}=${v}`).join(' | '));
    // overlapping text boxes (siblings, not ancestors) — vertical or horizontal intersection of at least 3px each way
    const ov = new Set<string>();
    const vis = texts.filter(onScreenX);
    for (let i = 0; i < vis.length; i++) {
      for (let j = i + 1; j < vis.length; j++) {
        const a = vis[i]!, b = vis[j]!;
        if (a.wm || b.wm) continue;
        if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue;
        const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
        const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
        if (ix > 3 && iy > 3) {
          // different stacking layers (a sheet over the page, a hover card) are not layout overlaps
          const za = a.el.closest('.modal,.sheet,[role="dialog"]'), zb = b.el.closest('.modal,.sheet,[role="dialog"]');
          if (za !== zb || fixedOf(a.el) !== fixedOf(b.el)) continue;
          if (a.el.closest('.slide-btn') || b.el.closest('.slide-btn')) continue; // hover-only rail arrows float over the rail by design
          ov.add(`${cn(a.el)}:"${a.text.slice(0, 14)}" x ${cn(b.el)}:"${b.text.slice(0, 14)}" (${Math.round(ix)}x${Math.round(iy)})`);
        }
      }
    }
    if (ov.size) add('overlap', 'text', [...ov].slice(0, 6).join(' | '));
    // clipped / ellipsised text
    const cl = new Set<string>();
    for (const t of texts) {
      if (!onScreenX(t)) continue;
      const el = t.el as HTMLElement;
      const cs = getComputedStyle(el);
      const hidden = cs.overflowX !== 'visible' || cs.textOverflow === 'ellipsis';
      if (hidden && el.scrollWidth > el.clientWidth + 2 && el.clientWidth > 0) cl.add(`${cn(el)}:"${t.text.slice(0, 22)}" ${el.scrollWidth}>${el.clientWidth}${cs.textOverflow === 'ellipsis' ? ' ellipsis' : ''}`);
      // an inline span inside an ellipsis block: the block is the one that clips
      for (let an = el.parentElement, k = 0; an && k < 4; an = an.parentElement, k++) {
        const ac = getComputedStyle(an);
        if (ac.textOverflow === 'ellipsis' && an.scrollWidth > an.clientWidth + 2 && an.clientWidth > 0) { cl.add(`${cn(an)}:"${t.text.slice(0, 22)}" ${an.scrollWidth}>${an.clientWidth} ellipsis`); break; }
      }
      if ((cs.overflowY !== 'visible' || (cs as any).webkitLineClamp !== 'none') && el.scrollHeight > el.clientHeight + 3 && el.clientHeight > 0) cl.add(`${cn(el)}:"${t.text.slice(0, 22)}" h ${el.scrollHeight}>${el.clientHeight}`);
    }
    if (cl.size) add('clipped-text', 'text', [...cl].slice(0, 8).join(' | '));
    // text that spills out of its own card: the nearest ancestor that paints a background / border and is narrower than the screen is the card; a line that runs past its edge
    // is hidden by the next tile or the rail (a "Starts in 3 h 52 m" chip cut off at the tile's side)
    const spill = new Set<string>();
    for (const t of texts) {
      if (!onScreenX(t) || t.wm) continue;
      let card: Element | null = null;
      for (let a: Element | null = t.el; a && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        const ar = a.getBoundingClientRect();
        if (ar.width < 60 || ar.height < 30 || ar.width > vw - 4) continue;
        const painted = (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && +(cs.backgroundColor.match(/[\d.]+\)$/)?.[0].slice(0, -1) ?? 1) > 0.02) || cs.backgroundImage !== 'none' || parseFloat(cs.borderTopWidth) > 0;
        if (painted && a !== t.el && parseFloat(cs.borderTopLeftRadius) >= 6) { card = a; break; }
      }
      if (!card) continue;
      const cr = card.getBoundingClientRect();
      if (t.r.right > cr.right + 1.5 || t.r.left < cr.left - 1.5) spill.add(`${cn(t.el)}:"${t.text.slice(0, 22)}" ${Math.round(t.r.left)}-${Math.round(t.r.right)} outside ${cn(card)} ${Math.round(cr.left)}-${Math.round(cr.right)}`);
    }
    // ... and text cut by an overflow:hidden ancestor (its unclipped line is wider than the box that clips it); scrollers (auto / scroll) and ellipsis boxes are judged elsewhere
    for (const t of texts) {
      if (!onScreenX(t) || t.wm) continue;
      for (let a: Element | null = t.el; a && a !== document.body; a = a.parentElement) {
        const cs = getComputedStyle(a);
        if (cs.overflowX !== 'hidden' && cs.overflowX !== 'clip') continue;
        if (cs.textOverflow === 'ellipsis' || a.closest('.s4-pic,.art,.row-track,[data-rail]') === a) continue;
        const ar = a.getBoundingClientRect();
        if (ar.width > vw - 4 || ar.width < 30) continue;
        if (t.raw.right > ar.right + 1.5 || t.raw.left < ar.left - 1.5) { spill.add(`${cn(t.el)}:"${t.text.slice(0, 22)}" ${Math.round(t.raw.left)}-${Math.round(t.raw.right)} cut by ${cn(a)} ${Math.round(ar.left)}-${Math.round(ar.right)}`); break; }
      }
    }
    if (spill.size) add('spill', 'text', [...spill].slice(0, 6).join(' | '));
    // tap targets (touch only): anything focusable / clickable that is smaller than 44px in its short side
    if (touch) {
      const small = new Set<string>();
      document.querySelectorAll('.page button, .page a, .page [role="button"], .page .focusable, .tabbar-wrap button, .tabbar-wrap a, .tabbar-wrap .tab').forEach((el) => {
        if (!visible(el)) return;
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.right < 0 || r.left > vw) return;
        if (el.closest('.sx-rail,[data-rail]') && r.height > 60) return;
        if (el.closest('.pp-bars')) return; // ten form bars share one 358px row: a tall bar, tapped for its game; no room for 44px columns
        if (Math.min(r.width, r.height) < 43.5) small.add(`${cn(el)} ${Math.round(r.width)}x${Math.round(r.height)}`);
      });
      if (small.size) add('tap-target', '44px', [...small].slice(0, 10).join(' | '));
    }
    // the brand stamp (seal + wordmark) in the top bar stays: present, painted, the size its stylesheet gives it (TV seal 3 % of the width, 2.8rem on a narrow page: tv.css; the word is hidden by design only on a portrait tablet, 761-1100px)
    {
      const seal = document.querySelector('.tabbar-wrap .brand-seal') as HTMLElement | null;
      const word = document.querySelector('.tabbar-wrap .brand-word') as HTMLElement | null;
      const rem = parseFloat(getComputedStyle(de).fontSize);
      if (!seal || !visible(seal)) add('brand', 'seal', 'the brand seal is missing or hidden');
      else {
        const r = seal.getBoundingClientRect();
        if (r.width < 20 || Math.abs(r.width - r.height) > 2) add('brand', 'seal', `seal ${Math.round(r.width)}x${Math.round(r.height)}`);
        const want = vw > 1100 ? 0.03 * vw : 2.8 * rem;
        if (tv && Math.abs(r.width - want) > 1.5) add('brand', 'seal', `TV seal ${r.width.toFixed(1)}px, want ${want.toFixed(1)}`);
        if (r.left < 0 || r.right > vw || r.top < 0) add('brand', 'seal', `seal off screen at ${Math.round(r.left)},${Math.round(r.top)}`);
      }
      const hiddenByDesign = vw >= 761 && vw <= 1100;
      if (!hiddenByDesign && (!word || !visible(word) || word.getBoundingClientRect().width < 10)) add('brand', 'word', 'the brand wordmark is missing or hidden');
    }
    // images: an <img> with an empty / missing src is a request for the page itself (and a broken-image box); a same-origin image that failed to load is broken.
    // (cross-origin images cannot load in the offline mock, so only empty / template-placeholder URLs are judged for those)
    const badImg = new Set<string>();
    document.querySelectorAll('img').forEach((im) => {
      if (im.closest('[hidden]') || getComputedStyle(im).display === 'none') return;
      const raw = im.getAttribute('src');
      // src="" (or only blanks) is always a defect, and so is an <img> with no src attribute: a team or network logo with no URL must draw its badge, not an <img>.
      // The one exception is a lazy <Art> tile that has not scrolled near yet (art-loading); an <Art> in or next to the viewport after the page settled has no excuse.
      const r = im.getBoundingClientRect();
      const nearView = r.bottom > -vh && r.top < vh * 2 && r.right > -vw && r.left < vw * 2;
      if (raw === null ? !im.classList.contains('art') || nearView : raw.trim() === '') { badImg.add(`${cn(im)} ${raw === null ? 'no' : 'empty'} src${im.parentElement ? ` in ${cn(im.parentElement)}` : ''}`); return; }
      if (raw === null) return;
      if (/[?&]templateId=/i.test(raw)) { badImg.add(`${cn(im)} template placeholder ${raw.slice(-40)}`); return; }
      if (im.complete && im.naturalWidth === 0 && new URL(raw, location.href).origin === location.origin) badImg.add(`${cn(im)} broken ${raw.slice(0, 50)}`);
    });
    if (badImg.size) add('img', 'img', [...badImg].slice(0, 6).join(' | '));
    // radii of card-like boxes
    const radii = new Set<string>();
    document.querySelectorAll('.page *').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 140 || r.height < 56 || !visible(el)) return;
      const cs = getComputedStyle(el);
      const hasBg = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' || cs.backgroundImage !== 'none';
      const bd = parseFloat(cs.borderTopLeftRadius);
      if (hasBg && bd > 0 && bd < 200) radii.add(`${Math.round(bd)}`);
    });
    // focus ring (TV): the focused element has a visible outline or ring
    if (tv) {
      const f = document.querySelector('[data-focused="true"]') as HTMLElement | null;
      if (f) {
        const cs = getComputedStyle(f);
        const ring = (parseFloat(cs.outlineWidth) > 0 && cs.outlineStyle !== 'none') || (cs.boxShadow !== 'none' && /\d/.test(cs.boxShadow)) || cs.transform !== 'none';
        if (!ring) add('focus-ring', cn(f), `outline ${cs.outlineStyle} ${cs.outlineWidth}, shadow ${cs.boxShadow.slice(0, 30)}`);
      } else add('focus-ring', 'page', 'no element holds the D-pad focus');
    }
    return { scrollW: de.scrollWidth, clientW: de.clientWidth, cls: (window as any).__cls ?? 0, clsSrc: (window as any).__clsSrc ?? [], minLeft: Math.round(minLeft), maxRight: Math.round(maxRight), radii: [...radii].sort((a, b) => +a - +b), defects, vw, vh, vpName };
  }, { tv: vp.tv, touch: vp.touch, scale: vp.scale, vpName: vp.name });
  r.defects.push(...(await measureType(page)));
  if (r.cls > 0.1) r.defects.push({ kind: 'cls', where: 'page', detail: r.cls.toFixed(3) + ' ' + String(((r as any).clsSrc ?? []).join(' | ')) });
  return { page: name, vp: vp.name, scrollW: r.scrollW, clientW: r.clientW, cls: r.cls, minLeft: r.minLeft, maxRight: r.maxRight, radii: r.radii, defects: r.defects };
}

/**
 * Type and collisions, shared by the sports and the app audits (batch 12: "fonts feel too thick", elements touching).
 *   heavy-type  painted text heavier than 500 (the thin Apple TV look is Regular body + Medium headings; the Fire TV WebView has Roboto 400 / 500 / 700 only, so
 *               600+ lands on 700 and, with font-synthesis on, a missing face is faked bold); html must also say font-synthesis: none
 *   collision   two pieces of text / icons that touch or overlap although they are separate things: the part-watched wheel and the tile title, a setting's
 *               label and its value, a standings team name and its figure, two of the six Preparing step labels
 */
export async function measureType(page: Page): Promise<Defect[]> {
  return page.evaluate(() => {
    const out: { kind: string; where: string; detail: string }[] = [];
    const nm = (el: Element) => (el.getAttribute('data-testid') ? `[${el.getAttribute('data-testid')}]` : '') + '.' + (typeof el.className === 'string' ? el.className.split(/\s+/).filter(Boolean).slice(0, 3).join('.') : el.tagName);
    const vis = (el: Element) => { const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.visibility !== 'hidden' && cs.display !== 'none' && +cs.opacity > 0 && r.width > 0 && r.height > 0; };
    const syn = (getComputedStyle(document.documentElement) as unknown as { fontSynthesis?: string }).fontSynthesis;
    if (syn !== undefined && syn !== 'none') out.push({ kind: 'heavy-type', where: 'html', detail: `font-synthesis is "${syn}": a missing weight is faked bold` });
    const heavy = new Map<string, string>();
    document.querySelectorAll('body *').forEach((el) => {
      if (el.closest('script,style,.sr-only,video,.poster-type') || !vis(el)) return;
      let own = false;
      el.childNodes.forEach((n) => { if (n.nodeType === 3 && (n.textContent ?? '').trim()) own = true; });
      if (!own) return;
      const fw = parseInt(getComputedStyle(el).fontWeight, 10);
      if (fw > 500) { const k = nm(el); if (!heavy.has(k)) heavy.set(k, `${fw} "${(el.textContent ?? '').trim().slice(0, 18)}"`); }
    });
    if (heavy.size) out.push({ kind: 'heavy-type', where: 'text', detail: Array.from(heavy.entries()).slice(0, 10).map(([k, v]) => `${k} ${v}`).join(' | ') });
    const textRect = (el: Element) => { const rg = document.createRange(); rg.selectNodeContents(el); const rs = Array.from(rg.getClientRects()).filter((q) => q.width > 0); if (!rs.length) return el.getBoundingClientRect(); let l = Infinity, t = Infinity, rt = -Infinity, b = -Infinity; rs.forEach((q) => { l = Math.min(l, q.left); t = Math.min(t, q.top); rt = Math.max(rt, q.right); b = Math.max(b, q.bottom); }); return { left: l, top: t, right: rt, bottom: b, width: rt - l, height: b - t } as DOMRect; };
    // two boxes side by side on one line: the horizontal gap must be at least `min` (negative = they overlap); boxes stacked above each other are fine
    const touch = (a: DOMRect, b: DOMRect, min: number) => { const vo = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top); if (vo < 4) return null; const gap = Math.max(b.left - a.right, a.left - b.right); return gap < min ? gap : null; };
    const pairs: [string, string, string, number, boolean][] = [
      ['.setting', '.setting-label', '.setting-val', 8, true],
      ['.lg-mini-row', 'span', 'em', 8, true],
    ];
    const seen = new Set<string>();
    for (const [box, A, B, min, text] of pairs) document.querySelectorAll(box).forEach((bx) => {
      const a = bx.querySelector(A), b = bx.querySelector(B);
      if (!a || !b || !vis(a) || !vis(b) || !vis(bx)) return;
      const r = bx.getBoundingClientRect();
      if (r.right < 0 || r.left > innerWidth) return;
      const g = touch(text ? textRect(a) : a.getBoundingClientRect(), text ? textRect(b) : b.getBoundingClientRect(), min);
      const k = `${box}|${A}|${B}`;
      if (g !== null && !seen.has(k)) { seen.add(k); out.push({ kind: 'collision', where: nm(bx), detail: `${A} and ${B} ${g < 0 ? 'overlap by ' + Math.round(-g) : 'are ' + Math.round(g) + 'px apart (min ' + min + ')'} in ${nm(bx)}` }); }
    });
    document.querySelectorAll('.prepare-steps').forEach((ol) => {
      const ls = Array.from(ol.querySelectorAll('.step-label')).filter(vis).map(textRect);
      for (let i = 1; i < ls.length; i++) { const g = touch(ls[i - 1], ls[i], 4); if (g !== null) { out.push({ kind: 'collision', where: nm(ol), detail: `step labels ${i} and ${i + 1} are ${Math.round(g)}px apart (min 4)` }); break; } }
    });
    return out;
  });
}
