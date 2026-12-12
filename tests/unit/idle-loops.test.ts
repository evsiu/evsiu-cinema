// 11 Dec 2026 ("hunt down extra blurs and slow loading", a friend's test notes): measured on desktop Chromium with Full glass.
//  - blurs that change no pixel: the brand / season tiles (their own fill is opaque) and selected chips (near-opaque white) each paid a
//    backdrop blur pass per frame for nothing; pinned off here.
//  - decorative loops (search-bar beam, Play ring spin, Ken Burns drift, seasonal motes) kept an idle page busy every frame (an idle Search
//    page ~1.5 CPU cores, a title page ~1.1); app/motionRest.ts pauses them after a quiet spell. Every loop must be in that rest block.
import { readFileSync, readdirSync } from 'node:fs';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';

const dir = 'web/src/styles/';
const sheets = readdirSync(dir).filter((x) => x.endsWith('.css')).map((f) => ({ f, root: postcss.parse(readFileSync(dir + f, 'utf8')) }));

describe('blurs that change no pixel stay off', () => {
  it('brand and season tiles have no backdrop-filter', () => {
    const hits: string[] = [];
    for (const { f, root } of sheets)
      root.walkDecls(/^(-webkit-)?backdrop-filter$/, (d) => {
        const sel = (d.parent as postcss.Rule).selector ?? '';
        if (sel.split(',').some((s) => /\.brand-tile(-season)?\s*$/.test(s.trim())) && d.value !== 'none') hits.push(`${f}: ${sel} ${d.value}`);
      });
    expect(hits).toEqual([]);
  });
  it('a selected chip drops the blur', () => {
    const liquid = sheets.find((s) => s.f === 'liquid.css')!.root;
    let off = false;
    liquid.walkRules('.chip.on', (r) => r.walkDecls('backdrop-filter', (d) => void (off ||= d.value === 'none')));
    expect(off).toBe(true);
  });
});

describe('decorative loops rest when idle', () => {
  const rest: string[] = [];
  sheets.find((s) => s.f === 'zl-black-glass.css')!.root.walkRules((r) => {
    if (r.selector.includes('html.motion-rest') && /animation-play-state:[^;]*paused/.test(r.toString())) rest.push(...r.selectors.map((s) => s.trim()));
  });
  it("the banner's fade-in keeps running at rest: only the drift (2nd animation) pauses (a paused fade left the banner blank, 12 Dec)", () => {
    const states: string[] = [];
    for (const { root } of sheets)
      root.walkRules((r) => {
        if (!/\.hero-img\.kenburns/.test(r.selector)) return;
        r.walkDecls('animation-play-state', (d) => void states.push(d.value.replace(/\s*!important/, '')));
      });
    expect(states.length).toBeGreaterThan(0);
    for (const v of states) expect(v).toBe('running, paused');
  });
  it.each([
    ['Play ring spin', 'html.motion-rest .metal-pill::before'],
    ['hero Ken Burns', 'html.motion-rest .hero-img.kenburns'],
    ['title Ken Burns', 'html.motion-rest .title-page .title-backdrop .art'],
    ['search beam', 'html.motion-rest .line-beam *'],
    ['seasonal motes', 'html.motion-rest .seasonal-backdrop .mote'],
  ])('%s', (_name, sel) => expect(rest).toContain(sel));
  it('the search beam carries the class the rest rule targets', () => {
    expect(readFileSync('web/src/fx/Libs.tsx', 'utf8')).toContain('className="line-beam"');
  });
});
