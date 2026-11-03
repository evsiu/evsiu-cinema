// The title page "..." menu: a roomy glass popover anchored to its button (flips / shifts to stay inside the TV safe area), with sections
// Audio language, Subtitles and the title's actions (passed as children). D-pad focus is trapped inside while it is open (boundary
// section), Back / Escape / a tap outside closes it and focus returns to the "..." button. Quality is not offered here: the app picks
// the best version automatically and the player has its own Quality governor.
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { effectivePrefs, withTitlePref, withoutTitlePref } from '../../../shared/title-prefs';
import type { TitlePrefs } from '../../../shared/types';
import { useApp } from '../app/context';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { Icon } from './Icon';
import { audioRows, placeMenu, subtitleRows, type Placement } from './titleMenuLogic';

export const MORE_KEY = 'TITLE-more-actions';

function safeInsets(): { x: number; y: number } {
  const tv = document.documentElement.classList.contains('layout-tv');
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  return tv ? { x: Math.round(vw * 0.06), y: Math.round(vh * 0.05) } : { x: 12, y: 12 };
}

export function TitleMenu({ open, onClose, titleId, audioCodes, subtitleCodes, children }: { open: boolean; onClose: () => void; titleId: string; audioCodes?: string[]; subtitleCodes?: string[]; children: ReactNode }) {
  const { settings, setSettings } = useApp();
  const panel = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<Placement | null>(null);

  const close = useCallback(() => {
    onClose();
    setTimeout(() => setFocus(MORE_KEY), 30);
  }, [onClose]);
  useBackHandler(() => (close(), true), open);

  const place = useCallback(() => {
    const anchor = document.querySelector(`[data-fk="${MORE_KEY}"]`);
    const el = panel.current;
    if (!anchor || !el) return;
    const r = anchor.getBoundingClientRect();
    const { x, y } = safeInsets();
    // natural width: the CSS --tmenu-w (rem), measured with any inline width from the last placement cleared
    el.style.width = '';
    const menuW = Math.min(window.innerWidth, el.getBoundingClientRect().width || 420);
    const menuH = (scroller.current?.scrollHeight ?? el.scrollHeight) + 2;
    setPos(placeMenu({ anchor: { left: r.left, top: r.top, right: r.right, bottom: r.bottom }, menuW, menuH, vw: window.innerWidth, vh: window.innerHeight, safeX: x, safeY: y }));
  }, []);
  useLayoutEffect(() => {
    if (!open) return void setPos(null);
    place();
  }, [open, place, settings]);
  useEffect(() => {
    if (!open) return;
    const on = () => place();
    window.addEventListener('resize', on);
    window.addEventListener('scroll', on, true);
    return () => {
      window.removeEventListener('resize', on);
      window.removeEventListener('scroll', on, true);
    };
  }, [open, place]);
  // the menu opens on the current audio row (the thing most often changed)
  useEffect(() => {
    if (!open) return;
    const k = setTimeout(() => setFocus('TMENU-first'), 40);
    return () => clearTimeout(k);
  }, [open]);
  // keep the focused row fully inside the scroll box (the page-level reveal only knows rails and .modal sheets)
  useEffect(() => {
    if (!open) return;
    const box = scroller.current;
    if (!box) return;
    const on = (e: FocusEvent) => {
      const el = e.target as HTMLElement;
      if (!box.contains(el)) return;
      const b = box.getBoundingClientRect();
      const r = el.getBoundingClientRect();
      const pad = 20;
      if (r.top < b.top + pad) box.scrollTop -= b.top + pad - r.top;
      else if (r.bottom > b.bottom - pad) box.scrollTop += r.bottom - (b.bottom - pad);
    };
    box.addEventListener('focusin', on);
    return () => box.removeEventListener('focusin', on);
  }, [open]);

  if (!open) return null;
  const eff = effectivePrefs(settings, titleId);
  const changed = !!settings.titlePrefs?.[titleId];
  const set = (patch: TitlePrefs) => setSettings(withTitlePref(settings, titleId, patch));
  const aud = audioRows(audioCodes, eff.audioLang);
  const sub = subtitleRows(subtitleCodes, eff.subtitleLang);
  const why =
    eff.source === 'title'
      ? 'Just for this title.'
      : eff.source === 'anime'
        ? 'Anime plays the way you set it for anime (Settings → Language).'
        : eff.source === 'foreign'
          ? 'Original audio with subtitles in your language (Settings → Language).'
          : 'Your profile’s defaults.';
  const style = pos ? { left: pos.left, top: pos.top, width: pos.width, maxHeight: pos.maxHeight } : { left: 0, top: 0, visibility: 'hidden' as const };
  return createPortal(
    <div className="tmenu-scrim" onClick={close} data-testid="actions-scrim">
      <div ref={panel} className={`tmenu${pos ? ` tmenu-${pos.side}` : ''}`} style={style} role="dialog" aria-modal="true" aria-label="More options" data-testid="actions-menu" onClick={(e) => e.stopPropagation()}>
        <FocusSection focusKey="TMENU" boundary className="tmenu-in">
          <div className="tmenu-scroll" ref={scroller}>
            <section className="tmenu-sec" aria-label="Audio language" data-testid="playback-prefs">
              <h3 className="tmenu-h">Audio language</h3>
              <div className="tmenu-list" data-testid="pref-audioLang">
                {aud.map((o, i) => (
                  <Focusable key={o.v} focusKey={i === 0 ? 'TMENU-first' : undefined} className={`tmenu-row${o.on ? ' on' : ''}`} selected={o.on} label={`Audio: ${o.label}`} onEnter={() => set({ audioLang: o.v })} testId={`title-audioLang-${o.v}`}>
                    <span>{o.label}</span>
                    {o.on && <Icon name="check" size={20} />}
                  </Focusable>
                ))}
              </div>
            </section>
            <section className="tmenu-sec" aria-label="Subtitles">
              <h3 className="tmenu-h">Subtitles</h3>
              <div className="tmenu-list" data-testid="pref-subtitleLang">
                {sub.map((o) => (
                  <Focusable key={o.v} className={`tmenu-row${o.on ? ' on' : ''}`} selected={o.on} label={`Subtitles: ${o.label}`} onEnter={() => set({ subtitleLang: o.v })} testId={`title-subtitleLang-${o.v}`}>
                    <span>{o.label}</span>
                    {o.on && <Icon name="check" size={20} />}
                  </Focusable>
                ))}
              </div>
              <p className="tmenu-note small muted">
                {why}{' '}
                {changed && (
                  <Focusable className="tmenu-link" onEnter={() => setSettings(withoutTitlePref(settings, titleId))} testId="pref-reset" label="Use the default language settings">
                    Use the default
                  </Focusable>
                )}
              </p>
            </section>
            <section className="tmenu-sec" aria-label="Actions">
              <h3 className="tmenu-h">Options</h3>
              <div className="tmenu-list">{children}</div>
            </section>
          </div>
        </FocusSection>
      </div>
    </div>,
    document.body,
  );
}
