// What OK pressed vs. where the ring was (9 Dec 2026: on the Fire TV, OK with the ring on Severance opened The Greatest, a tile three
// rows up; on Dan Da Dan it opened Obsession). Every OK takes a small snapshot (the ring's key and tile, DOM focus, every lit control);
// every control that runs its action notes itself. A page change within a moment of an OK that was NOT made by the ring's control, and
// any stray web-view click the guard dropped (okPress installStrayGuard), is posted to /api/client-log with that snapshot, so the
// next one on a real device says exactly what happened. Pure helpers are unit-tested (tests/unit/ok-target.test.ts).
import { getCurrentFocusKey } from '@noriginmedia/norigin-spatial-navigation';
import { crumb, onRoute, sendClientLog } from '../app/crumbs';
import { onStray } from './okPress';

export interface OkSnap { at: number; ring: string | null; tile: string | null; dom: string | null; lit: string[] }
export interface Pressed { at: number; key: string; how: 'enter' | 'click' | 'key-click' }

/** how long after an OK a page change counts as that OK's doing */
export const OK_NAV_MS = 2500;

let snap: OkSnap | null = null;
let pressed: Pressed | null = null;

const fkOf = (el: Element | null): string | null => (el ? (el as HTMLElement).getAttribute('data-fk') ?? (el as HTMLElement).getAttribute('data-testid') ?? el.tagName.toLowerCase() : null);

/** OK keydown: where the ring is right now (before anything is pressed) */
export function auditOk(now = performance.now()): void {
  try {
    const ring = getCurrentFocusKey() || null;
    const el = ring ? document.querySelector(`[data-fk="${ring.replace(/["\\]/g, '\\$&')}"]`) : null;
    const lit = Array.from(document.querySelectorAll('[data-focused="true"]')).slice(0, 4).map((e) => fkOf(e) ?? '?');
    snap = { at: now, ring, tile: el?.getAttribute('data-testid') ?? null, dom: fkOf(document.activeElement), lit };
    pressed = null;
    crumb('ok', `${ring ?? '-'}${lit.length > 1 ? ` lit${lit.length}` : ''}${snap.dom !== ring ? ` dom:${snap.dom}` : ''}`);
  } catch { /* never throws */ }
}

/** a control ran its action (engine Enter, or a click: key-made or pointer) */
export function notePressed(key: string, how: Pressed['how'], now = performance.now()): void {
  pressed = { at: now, key, how };
}

/** the page changed: was it the ring's control that did it? (pure, exported for tests) */
export function mismatch(s: OkSnap | null, p: Pressed | null, now: number): boolean {
  if (!s || now - s.at > OK_NAV_MS || !s.ring) return false;
  if (!p || p.at < s.at) return false; // not caused by a press after this OK (a timer, a data refresh): not this audit's business
  return p.key !== s.ring;
}

let installed = false;
export function installOkAudit(): void {
  if (installed || typeof window === 'undefined') return;
  installed = true;
  onRoute((path) => {
    const now = performance.now();
    if (!mismatch(snap, pressed, now)) return;
    sendClientLog('ok:mismatch', { path: path.slice(0, 80), snap, pressed, sinceOk: Math.round(now - snap!.at) });
    snap = null;
  });
  onStray((target, ring) => {
    crumb('ok:stray', fkOf(target));
    sendClientLog('ok:stray', { target: fkOf(target), targetTile: target.closest('[data-testid]')?.getAttribute('data-testid') ?? null, ring: fkOf(ring), snap });
  });
}
