// The title page "..." menu: ONE big Liquid Glass sheet that opens right next to the "..." button (placeMenu: centred on it, just above or
// below it, always inside the TV safe area; phones get the centred full-width sheet), three columns, nothing scrolls: Audio language
// (wrapping chips), Subtitles (wrapping chips) and Options (the title's actions, passed as children, as a grid of big tiles). It is sized
// from the viewport inside the TV safe area; if a very long language list still would not fit, the type scale steps down (nextScale) until it
// does. D-pad focus is trapped inside (boundary section), first focus is the current audio language, Back / Escape / a tap outside / the
// round Close button close it and focus returns to the "..." button. Quality is not offered here (the app picks the best version itself).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { effectivePrefs, originalOf, withTitlePref, withoutTitlePref } from '../../../shared/title-prefs';
import type { AudioRequestState, TitlePrefs } from '../../../shared/types';
import { useApp } from '../app/context';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { Icon } from './Icon';
import { audioRequestNote, audioRows, moreAudioLangs, nextScale, placeMenu, scrollToFit, subtitleRows, type LangRow } from './titleMenuLogic';

export const MORE_KEY = 'TITLE-more-actions';

export function TitleMenu({ open, onClose, titleId, itemId, audioCodes, subtitleCodes, original, anchor, children }: { open: boolean; onClose: () => void; anchor?: () => Element | null; titleId: string; /** the copy Play starts (on the server): languages it lacks can be added */ itemId?: string; audioCodes?: string[]; subtitleCodes?: string[]; original?: string; children: ReactNode }) {
  const { settings, setSettings, source } = useApp();
  const [more, setMore] = useState(false);
  const [req, setReq] = useState<{ lang: string; st?: AudioRequestState }>();
  // a language being added: its state, again every 10 s while the menu is open
  useEffect(() => {
    if (!open || !itemId || !req || !source.audioRequest || (req.st && !['queued', 'working'].includes(req.st.status))) return;
    const k = setInterval(() => void source.audioRequest!(itemId, req.lang).then((st) => setReq((r) => (r?.lang === req.lang ? { ...r, st } : r))).catch(() => 0), 10_000);
    return () => clearInterval(k);
  }, [open, itemId, req, source]);
  const panel = useRef<HTMLDivElement>(null);
  const body = useRef<HTMLDivElement>(null);

  const close = useCallback(() => {
    onClose();
    setTimeout(() => setFocus(MORE_KEY), 30);
  }, [onClose]);
  useBackHandler(() => (close(), true), open);

  // fit: step the type scale down until the three columns fit the sheet without scrolling (phones may go a little lower, then scroll)
  const fit = useCallback(() => {
    const el = panel.current;
    const inner = body.current;
    if (!el || !inner) return;
    const floor = window.innerWidth <= 600 ? 0.72 : 0.55;
    let k = 1;
    el.style.setProperty('--tm-k', '1');
    for (let i = 0; i < 12; i++) {
      const n = nextScale(k, el.scrollHeight, el.clientHeight, floor);
      if (n === k) break;
      k = n;
      el.style.setProperty('--tm-k', String(k));
    }
  }, []);
  // layout: size the sheet in the middle first (its natural size), then move it next to the "..." button; when it only fits there at a
  // smaller height, give it that height and fit again. Runs again on resize and on scroll (the button moves with the page).
  const layout = useCallback(() => {
    const el = panel.current;
    if (!el) return;
    const st = el.style;
    el.classList.remove('anchored', 'below');
    st.left = st.top = st.bottom = st.maxHeight = '';
    fit();
    const btn = anchor?.();
    if (!btn) return;
    // the page is scrolled so the button sits mid-screen: scroll it (instantly) to where the sheet fits next to it, then place
    const dy = scrollToFit(window.innerWidth, window.innerHeight, btn.getBoundingClientRect(), el.offsetHeight);
    if (dy) window.scrollTo(0, Math.max(0, window.scrollY + dy));
    const p = placeMenu(window.innerWidth, window.innerHeight, btn.getBoundingClientRect(), el.offsetWidth, el.offsetHeight);
    if (p.side === 'center') return;
    el.classList.add('anchored');
    if (p.side === 'below') el.classList.add('below');
    st.left = `${p.left}px`;
    if (p.side === 'above') st.bottom = `${window.innerHeight - p.edge}px`;
    else st.top = `${p.edge}px`;
    st.setProperty('--tm-ox', `${p.originX}px`);
    if (p.maxH) {
      st.maxHeight = `${p.maxH}px`;
      fit();
    }
  }, [fit, anchor]);
  useLayoutEffect(() => {
    if (!open) return;
    layout();
  }, [open, layout, settings, children]);
  useEffect(() => {
    if (!open) return;
    let raf = 0;
    const later = () => {
      if (!raf) raf = requestAnimationFrame(() => ((raf = 0), layout()));
    };
    window.addEventListener('resize', later);
    window.addEventListener('scroll', later, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('resize', later);
      window.removeEventListener('scroll', later, true);
    };
  }, [open, layout]);
  // the menu opens on the current audio language (the thing most often changed)
  useEffect(() => {
    if (!open) return;
    const k = setTimeout(() => setFocus('TMENU-first'), 40);
    return () => clearTimeout(k);
  }, [open]);

  if (!open) return null;
  const eff = effectivePrefs(settings, titleId);
  const changed = !!settings.titlePrefs?.[titleId];
  const set = (patch: TitlePrefs) => setSettings(withTitlePref(settings, titleId, patch));
  const aud = audioRows(audioCodes, eff.audioLang, originalOf(titleId) ?? original);
  const sub = subtitleRows(subtitleCodes, eff.subtitleLang);
  const firstAud = Math.max(0, aud.findIndex((o) => o.on));
  const canAdd = !!itemId && !!source.requestAudio && !!audioCodes;
  // the one being added is already a chip of its own (the chosen language is always listed), so it leaves this list
  const extra = canAdd ? moreAudioLangs(audioCodes).filter((o) => o.v !== eff.audioLang) : [];
  const add = (lang: string) => {
    set({ audioLang: lang });
    setReq({ lang });
    void source.requestAudio!(itemId!, lang).then((st) => setReq({ lang, st })).catch(() => setReq({ lang, st: { status: 'failed' } }));
  };
  const note = req ? audioRequestNote(req.lang, req.st ?? { status: 'queued' }) : undefined;
  const why =
    eff.source === 'title'
      ? 'Just for this title.'
      : eff.source === 'original'
        ? 'Original language, with subtitles when it isn’t yours (Settings → Language).'
        : 'Your profile’s defaults.';
  const chip = (o: LangRow, kind: 'audioLang' | 'subtitleLang', prefix: string, focusKey?: string) => (
    <Focusable key={o.v} focusKey={focusKey} className={`tmenu-chip${o.on ? ' on' : ''}`} selected={o.on} label={`${prefix}: ${o.label}`} onEnter={() => set({ [kind]: o.v })} testId={`title-${kind}-${o.v}`}>
      {o.on && <Icon name="check" size={16} />}
      <span>{o.label}</span>
    </Focusable>
  );
  return createPortal(
    <div className="tmenu-scrim" onClick={close} data-testid="actions-scrim">
      <div ref={panel} className="tmenu" role="dialog" aria-modal="true" aria-label="More options" data-testid="actions-menu" onClick={(e) => e.stopPropagation()}>
        <FocusSection focusKey="TMENU" boundary className="tmenu-in">
          <div className="tmenu-body" ref={body}>
            <Focusable className="tmenu-x" onEnter={close} testId="actions-close" label="Close">
              <Icon name="close" size={20} />
            </Focusable>
            <section className="tmenu-col tmenu-col-aud" aria-label="Audio language" data-testid="playback-prefs">
              <h3 className="tmenu-h">Audio language</h3>
              <div className="tmenu-chips" data-testid="pref-audioLang">
                {aud.map((o, i) => chip(o, 'audioLang', 'Audio', i === firstAud ? 'TMENU-first' : undefined))}
                {canAdd && !more && extra.length > 0 && (
                  <Focusable className="tmenu-chip tmenu-more" onEnter={() => setMore(true)} testId="audio-more" label="More audio languages">
                    <Icon name="plus" size={16} />
                    <span>More</span>
                  </Focusable>
                )}
                {canAdd &&
                  more &&
                  extra.map((o) => (
                    <Focusable key={o.v} className="tmenu-chip tmenu-add" label={`Add ${o.label} audio`} onEnter={() => add(o.v)} testId={`audio-add-${o.v}`}>
                      <Icon name="plus" size={16} />
                      <span>{o.label}</span>
                    </Focusable>
                  ))}
              </div>
              {note && <p className="tmenu-note" data-testid="audio-add-note">{note}</p>}
            </section>
            <section className="tmenu-col tmenu-col-sub" aria-label="Subtitles">
              <h3 className="tmenu-h">Subtitles</h3>
              <div className="tmenu-chips" data-testid="pref-subtitleLang">
                {sub.map((o) => chip(o, 'subtitleLang', 'Subtitles'))}
              </div>
              <p className="tmenu-note">
                {why}{' '}
                {changed && (
                  <Focusable className="tmenu-link" onEnter={() => setSettings(withoutTitlePref(settings, titleId))} testId="pref-reset" label="Use the default language settings">
                    Use the default
                  </Focusable>
                )}
              </p>
            </section>
            <section className="tmenu-col tmenu-col-opt" aria-label="Actions">
              <h3 className="tmenu-h">Options</h3>
              <div className="tmenu-opts">{children}</div>
            </section>
          </div>
        </FocusSection>
      </div>
    </div>,
    document.body,
  );
}
