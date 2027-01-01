// The title page "..." menu: ONE big Liquid Glass sheet that opens right next to the "..." button (placeMenu: centred on it, just above or
// below it, always inside the TV safe area; phones get the centred full-width sheet), three columns, nothing scrolls: Audio language
// (wrapping chips), Subtitles (wrapping chips) and Options (the title's actions, passed as children, as a grid of big tiles). It is sized
// from the viewport inside the TV safe area; if a very long language list still would not fit, the type scale steps down (nextScale) until it
// does. D-pad focus is trapped inside (boundary section), first focus is the current audio language, Back / Escape / a tap outside / the
// round Close button close it and focus returns to the "..." button. Quality is not offered here (the app picks the best version itself).
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { effectivePrefs, originalOf, withTitlePref, withoutTitlePref } from '../../../shared/title-prefs';
import type { AudioRequestState, LanguagesFound, TitlePrefs } from '../../../shared/types';
import { LANG_REGIONS } from '../../../shared/lang-catalog';
import { useApp } from '../app/context';
import { Focusable, FocusSection, setFocus, useBackHandler } from '../nav/spatial';
import { isTvLayout } from '../app/layout';
import { Icon } from './Icon';
import { audioRequestNote, audioRows, langLabel as pickName, nextScale, pickerLists, placeMenu, scrollToFit, subtitleRequestNote, shortRows, subtitleRows, type LangRow } from './titleMenuLogic';

export const MORE_KEY = 'TITLE-more-actions';

export function TitleMenu({ open, onClose, titleId, itemId, canAddAudio, lookup, audioCodes, subtitleCodes, original, anchor, children }: { open: boolean; onClose: () => void; anchor?: () => Element | null; titleId: string; /** the copy Play starts (on the server) */ itemId?: string; /** its missing audio languages can be added from another copy (server gate) */ canAddAudio?: boolean; /** what to look the title up by for "found for this title" */ lookup?: { query: string; kind: 'movie' | 'tv'; year?: number }; audioCodes?: string[]; subtitleCodes?: string[]; original?: string; children: ReactNode }) {
  const { settings, setSettings, source } = useApp();
  // "More languages" picker (Edison's card, 14 Dec): which column it serves, the region shown, the typed filter
  const [pick, setPick] = useState<'audio' | 'sub' | null>(null);
  const [region, setRegion] = useState(LANG_REGIONS[0]!.id);
  const [query, setQuery] = useState('');
  const [typing, setTyping] = useState(false);
  const findRef = useRef<HTMLInputElement>(null);
  const [found, setFound] = useState<{ audio?: string[] | 'checking'; sub?: string[] | 'checking' }>({});
  const [req, setReq] = useState<{ kind: 'audio' | 'sub'; lang: string; st?: AudioRequestState; pref?: boolean }>();
  // the picker never shrinks while open (a short region or a few Find hits would pull the menu up and down): it keeps its tallest height
  const pickRef = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const el = pickRef.current;
    if (el) el.style.minHeight = `${Math.max(parseFloat(el.style.minHeight) || 0, el.offsetHeight)}px`;
  }, [pick, region, query, typing, found]);
  useEffect(() => {
    if (!open) (setPick(null), setQuery(''), setTyping(false));
  }, [open]);
  // what copies of THIS title really carry: asked once the picker opens (an indexer search + the subtitle sites; the server caches a day)
  useEffect(() => {
    if (!open || !pick || found[pick] || !lookup || !source.languagesFound) return;
    const k = pick;
    setFound((f) => ({ ...f, [k]: 'checking' }));
    source
      .languagesFound({ ...lookup, ...(itemId ? { itemId } : {}), part: k === 'audio' ? 'audio' : 'subtitles' })
      .then((r: LanguagesFound) => (k === 'audio' ? r.audio : r.subtitles), () => [] as string[])
      .then((v) => setFound((f) => ({ ...f, [k]: v })));
  }, [open, pick, found, lookup, itemId, source]);
  // a language being added: its state, again every 10 s while the menu is open
  useEffect(() => {
    if (!open || !itemId || !req || req.pref || (req.st && !['queued', 'working'].includes(req.st.status))) return;
    const ask = req.kind === 'audio' ? source.audioRequest : source.subtitleRequest;
    if (!ask) return;
    const k = setInterval(() => void ask.call(source, itemId, req.lang).then((st) => setReq((r) => (r?.lang === req.lang && r.kind === req.kind ? { ...r, st } : r))).catch(() => 0), 10_000);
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
    const floor = window.innerWidth <= 600 ? 0.72 : isTvLayout() ? 0.85 : 0.7;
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
  const audShort = shortRows(aud, settings.defaultAudioLang);
  const subShort = shortRows(sub, settings.defaultSubtitleLang);
  const firstAud = Math.max(0, audShort.shown.findIndex((o) => o.on));
  const canAdd = !!itemId && !!canAddAudio && !!source.requestAudio && !!audioCodes;
  // a pick in the picker: the title's language from now on; on the server it is also fetched (audio: another copy's audio lined up with
  // ours; subtitles: a real track from the subtitle sites, a translated one meanwhile). Not on the server yet: the copy fetched carries it.
  const choose = (kind: 'audio' | 'sub', lang: string) => {
    set(kind === 'audio' ? { audioLang: lang } : { subtitleLang: lang });
    setPick(null);
    setQuery('');
    setTimeout(() => setFocus(kind === 'audio' ? 'TMENU-first' : 'TMENU-sub-more'), 40);
    if ((kind === 'audio' ? audioCodes : subtitleCodes)?.includes(lang)) return setReq(undefined); // the title has it already: a choice, nothing to fetch
    const ask = kind === 'audio' ? (canAdd ? source.requestAudio : undefined) : itemId ? source.requestSubtitle : undefined;
    if (!ask) return setReq({ kind, lang, pref: true });
    setReq({ kind, lang });
    void ask.call(source, itemId!, lang).then((st) => setReq({ kind, lang, st })).catch(() => setReq({ kind, lang, st: { status: 'failed' } }));
  };
  const reqNote = (kind: 'audio' | 'sub') => {
    if (!req || req.kind !== kind) return undefined;
    if (req.pref) return kind === 'audio' ? `${pickName(req.lang)} is this title’s audio now. The copy fetched for it carries ${pickName(req.lang)} when one exists.` : `${pickName(req.lang)} subtitles are this title’s choice now. Play adds a translated track when the file has none.`;
    return kind === 'audio' ? audioRequestNote(req.lang, req.st ?? { status: 'queued' }) : subtitleRequestNote(req.lang, req.st ?? { status: 'working' }, !!subtitleCodes?.length);
  };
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
            {pick ? (
              <section key={pick} ref={pickRef} className="tmenu-pick" aria-label={pick === 'audio' ? 'Audio in any language' : 'Subtitles in any language'} data-testid="lang-picker">
                <div className="tmenu-pick-head">
                  <Focusable className="tmenu-chip tmenu-back" focusKey="TMENU-pick-back" onEnter={() => (setPick(null), setQuery(''), setTimeout(() => setFocus(pick === 'audio' ? 'TMENU-first' : 'TMENU-sub-more'), 40))} testId="lang-picker-back" label="Back">
                    <Icon name="back" size={16} />
                    <span>Back</span>
                  </Focusable>
                  <h3 className="tmenu-h">{pick === 'audio' ? 'Audio in any language' : 'Subtitles in any language'}</h3>
                  {typing || query ? (
                    <input
                      ref={findRef}
                      className="tmenu-find"
                      value={query}
                      onChange={(e) => setQuery(e.target.value)}
                      onBlur={() => setTyping(false)}
                      onKeyDown={(e) => {
                        if (['Enter', 'Escape', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
                          e.preventDefault();
                          if (e.key === 'Escape') setQuery('');
                          findRef.current?.blur();
                          setFocus('TMENU-find');
                        }
                      }}
                      placeholder="Type a language"
                      aria-label="Find a language"
                      data-testid="lang-picker-find-input"
                      autoComplete="off"
                      spellCheck={false}
                      autoFocus
                    />
                  ) : null}
                  <Focusable className="tmenu-chip tmenu-findbtn" focusKey="TMENU-find" onEnter={() => (query ? setQuery('') : setTyping(true))} testId="lang-picker-find" label={query ? 'Clear the search' : 'Find a language'}>
                    <Icon name={query ? 'close' : 'search'} size={16} />
                    <span>{query ? 'Clear' : 'Find'}</span>
                  </Focusable>
                </div>
                {(() => {
                  const fp = found[pick];
                  const f = Array.isArray(fp) ? fp : undefined;
                  const L = pickerLists({ have: pick === 'audio' ? audioCodes : subtitleCodes, found: f, original: originalOf(titleId) ?? original, yours: pick === 'audio' ? settings.defaultAudioLang : settings.defaultSubtitleLang, region, query });
                  const rest = (pick === 'audio' ? audShort : subShort).rest;
                  const q = query.trim().toLowerCase();
                  const inFile = q ? rest.filter((o) => o.label.toLowerCase().includes(q)) : rest;
                  const opt = (o: { v: string; label: string }, i: number, first?: boolean) => (
                    <Focusable key={o.v} focusKey={first && i === 0 ? 'TMENU-pick-first' : undefined} className="tmenu-chip tmenu-add" label={`${pick === 'audio' ? 'Audio' : 'Subtitles'}: ${o.label}`} onEnter={() => choose(pick, o.v)} testId={`lang-pick-${o.v}`}>
                      <span>{o.label}</span>
                    </Focusable>
                  );
                  return (
                    <>
                      {!!inFile.length && (
                        <div className="tmenu-pick-sec" data-testid="lang-picker-infile">
                          <p className="tmenu-sub">Already in this title</p>
                          <div className="tmenu-chips">{inFile.map((o, i) => opt(o, i, true))}</div>
                        </div>
                      )}
                      {!query && (
                        <div className="tmenu-pick-sec" data-testid="lang-picker-found">
                          <p className="tmenu-sub">{found[pick] === 'checking' ? 'For this title · checking what copies carry…' : 'For this title'}</p>
                          <div className="tmenu-chips">{L.top.map((o, i) => opt(o, i, !inFile.length))}</div>
                        </div>
                      )}
                      {!query && (
                        <div className="tmenu-regions" role="tablist" aria-label="Regions">
                          {LANG_REGIONS.map((r) => (
                            <Focusable key={r.id} className={`tmenu-region${r.id === region ? ' on' : ''}`} selected={r.id === region} onEnter={() => setRegion(r.id)} onFocused={() => setRegion(r.id)} testId={`lang-region-${r.id}`} label={r.label}>
                              <span>{r.label}</span>
                            </Focusable>
                          ))}
                        </div>
                      )}
                      <div className="tmenu-chips tmenu-pick-list" data-testid="lang-picker-list">
                        {L.list.length ? L.list.map((o, i) => opt(o, i)) : <p className="tmenu-note">No language by that name.</p>}
                      </div>
                    </>
                  );
                })()}
              </section>
            ) : (
              <>
            <section className="tmenu-col tmenu-col-aud" aria-label="Audio language" data-testid="playback-prefs">
                <h3 className="tmenu-h">Audio language</h3>
                <div className="tmenu-chips" data-testid="pref-audioLang">
                  {audShort.shown.map((o, i) => chip(o, 'audioLang', 'Audio', i === firstAud ? 'TMENU-first' : undefined))}
                  <Focusable className="tmenu-chip tmenu-more" onEnter={() => setPick('audio')} testId="audio-more" label="More audio languages">
                    <Icon name="plus" size={16} />
                    <span>More</span>
                  </Focusable>
                </div>
                {reqNote('audio') && <p className="tmenu-note" data-testid="audio-add-note">{reqNote('audio')}</p>}
              </section>
              <section className="tmenu-col tmenu-col-sub" aria-label="Subtitles">
                <h3 className="tmenu-h">Subtitles</h3>
                <div className="tmenu-chips" data-testid="pref-subtitleLang">
                  {subShort.shown.map((o) => chip(o, 'subtitleLang', 'Subtitles'))}
                  <Focusable className="tmenu-chip tmenu-more" focusKey="TMENU-sub-more" onEnter={() => setPick('sub')} testId="sub-more" label="More subtitle languages">
                    <Icon name="plus" size={16} />
                    <span>More</span>
                  </Focusable>
                </div>
                {reqNote('sub') && <p className="tmenu-note" data-testid="sub-add-note">{reqNote('sub')}</p>}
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
              </>
            )}
          </div>
        </FocusSection>
      </div>
    </div>,
    document.body,
  );
}
