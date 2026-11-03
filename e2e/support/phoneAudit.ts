// Shared in-page measurements for the phone / tablet audit (e2e/r45-phone-tablet.spec.ts). Everything runs inside the page.
import type { Page } from '@playwright/test';

export interface AuditResult {
  overflowX: number; // document scrollWidth - viewport width (px, > 1 is a horizontal page scroll)
  wide: string[]; // elements poking out of the right edge that are not inside a scroller
  small: string[]; // hittable controls whose smaller side is under MIN px
  overlaps: string[]; // pairs of fixed bars that intersect
  clipped: string[]; // text cut off by an ellipsis where the cut text is longer than what is shown by > 40 %
  fixedBottom: number; // bottom-most fixed bar top edge vs the safe area, informational
}

export const MIN_TAP = 44;

export async function measure(page: Page, min = MIN_TAP): Promise<AuditResult> {
  return page.evaluate((MIN) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const name = (e: Element): string => {
      const h = e as HTMLElement;
      const t = h.getAttribute('data-testid');
      const c = typeof h.className === 'string' ? h.className.trim().split(/\s+/).slice(0, 3).join('.') : '';
      const txt = (h.getAttribute('aria-label') || h.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 24);
      return `${e.tagName.toLowerCase()}${t ? `[${t}]` : ''}${c ? `.${c}` : ''}${txt ? ` "${txt}"` : ''}`;
    };
    const visible = (e: Element, r: DOMRect): boolean => {
      if (r.width < 1 || r.height < 1) return false;
      const cs = getComputedStyle(e);
      if (cs.visibility === 'hidden' || cs.display === 'none' || parseFloat(cs.opacity) < 0.05) return false;
      return true;
    };
    const scrollerOf = (e: Element): HTMLElement | null => {
      for (let p = e.parentElement; p && p !== document.body; p = p.parentElement) {
        const ox = getComputedStyle(p).overflowX;
        if (ox === 'auto' || ox === 'scroll' || ox === 'hidden' || ox === 'clip') return p;
      }
      return null;
    };
    const root = document.documentElement;
    const overflowX = Math.max(root.scrollWidth, document.body.scrollWidth) - vw;

    const wide: string[] = [];
    const small: string[] = [];
    const seen = new Set<Element>();
    const sel = 'a[href], button, [role=button], [role=tab], [role=switch], [role=menuitem], input:not([type=hidden]), select, textarea, [data-fk]';
    for (const e of Array.from(document.querySelectorAll(sel))) {
      if (seen.has(e)) continue;
      seen.add(e);
      if (e.closest('[aria-hidden=true], [inert], .sr-only')) continue;
      const r = e.getBoundingClientRect();
      if (!visible(e, r)) continue;
      // wide: sticks out of the viewport and no scroller clips it
      if (r.right > vw + 1 && !scrollerOf(e)) wide.push(name(e));
      // tap size: only controls the finger can reach now (centre on screen, and the topmost thing at the centre is itself or a child)
      const cx = r.left + r.width / 2;
      const cy = r.top + r.height / 2;
      if (cx < 0 || cx > vw || cy < 0 || cy > vh) continue;
      const top = document.elementFromPoint(cx, cy);
      if (!top || !(top === e || e.contains(top))) continue;
      if (e.closest('.tv-only, [data-nofocus]')) continue;
      // the hit area is the element's box; a labelled row (checkbox / switch inside a label) counts as the label's box
      const lab = e.closest('label');
      const rr = lab ? lab.getBoundingClientRect() : r;
      // a ::after that stretches the hit box (position:absolute, inset < 0) counts
      const ps = getComputedStyle(e, '::after');
      const pw = ps.content !== 'none' && ps.position === 'absolute' ? parseFloat(ps.width) || 0 : 0;
      const ph = ps.content !== 'none' && ps.position === 'absolute' ? parseFloat(ps.height) || 0 : 0;
      if (e.closest('.hero-dots')) continue; // pager dots: the hero swipes; a 44 px dot would be a bar
      if (Math.min(Math.max(rr.width, pw), Math.max(rr.height, ph)) < MIN - 0.5) small.push(`${name(e)} ${Math.round(rr.width)}x${Math.round(rr.height)}`);
    }

    // fixed bars: anything position:fixed that is not a full-screen layer, not click-through, and has a visible box
    const fixed: { n: string; r: DOMRect }[] = [];
    for (const e of Array.from(document.body.querySelectorAll('*'))) {
      const cs = getComputedStyle(e);
      if (cs.position !== 'fixed') continue;
      if (cs.pointerEvents === 'none') continue;
      const r = e.getBoundingClientRect();
      if (!visible(e, r)) continue;
      if (r.width > vw * 0.92 && r.height > vh * 0.8) continue; // a full-screen layer (player, sheet scrim)
      if (e.closest('.modal, .sheet, [role=dialog]')) continue;
      if (fixed.some((f) => f.r.left === r.left && f.r.top === r.top && f.r.width === r.width && f.r.height === r.height)) continue;
      fixed.push({ n: name(e), r });
    }
    const overlaps: string[] = [];
    for (let i = 0; i < fixed.length; i++) for (let j = i + 1; j < fixed.length; j++) {
      const a = fixed[i].r, b = fixed[j].r;
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
      if (w > 2 && h > 2) overlaps.push(`${fixed[i].n}  X  ${fixed[j].n}  (${Math.round(w)}x${Math.round(h)})`);
    }

    const clipped: string[] = [];
    for (const e of Array.from(document.querySelectorAll<HTMLElement>('h1, h2, h3, .title, [class*=title], [class*=name], button, a'))) {
      const r = e.getBoundingClientRect();
      if (!visible(e, r) || r.right < 0 || r.left > vw) continue;
      const cs = getComputedStyle(e);
      if (cs.textOverflow === 'ellipsis' && e.scrollWidth > e.clientWidth + 2 && e.clientWidth > 0 && e.scrollWidth / e.clientWidth > 1.4 && e.clientWidth < 90) clipped.push(`${name(e)} ${e.clientWidth}/${e.scrollWidth}`);
    }
    const fixedBottom = fixed.length ? Math.max(...fixed.map((f) => f.r.bottom)) : 0;
    return { overflowX, wide: Array.from(new Set(wide)).slice(0, 12), small: Array.from(new Set(small)), overlaps, clipped: Array.from(new Set(clipped)).slice(0, 8), fixedBottom };
  }, min);
}
