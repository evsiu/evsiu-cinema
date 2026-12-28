import { usePageTitle } from '../app/pageTitle';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { isOnNas } from '../../../shared/filters';
import { useApp, useData } from '../app/context';
import { FxArt, PosterCard, titlePath } from '../components/cards';
import { PersonAura } from '../components/PersonAura';
import { loadPage, peekPage, registerAhead } from '../data/pages';
import { pressPrefetch } from '../data/prefetch';
import { usePageState, usePageStateOf } from '../nav/restore';
import { MoreOnScroll } from '../components/MoreOnScroll';
import { ComingBadge } from '../components/UnreleasedNote';
import { Art, AvailabilityMark, posterMarkShown, shownAvailability, ErrorNote, Spinner } from '../components/ui';
import { Focusable, FocusSection, setFocus, useInitialFocus } from '../nav/spatial';
import { lifeLine } from '../../../shared/facts';
import {
  CHIP_NAME, chipOfLabel, classifyCredit, countsAsActive, creditYear, filterCredits, groupByDecade, knownFor, oneRowPerTitle, parseRoleParam, primaryLine, sortCredits, summarizePerson, tvLine, yearLine,
  type PersonLife,
  type CreditClass, type CreditSort, type RoleChip,
} from '../../../shared/people';
import type { Person, PersonCollaborator, PersonCredit, TitleSummary } from '../../../shared/types';
import '../styles/people.css';
import { fadeSwap } from '../nav/pageFade';

type Cred = PersonCredit & { cls: CreditClass };
const SORTS: { key: CreditSort; name: string }[] = [
  { key: 'newest', name: 'Newest' }, { key: 'oldest', name: 'Oldest' }, { key: 'popular', name: 'Popularity' }, { key: 'rating', name: 'Rating' }, { key: 'library', name: 'Library first' },
];
const PAGE = 60;

/** credits from an older server / the TMDB demo source have no verdict yet: classify them here with the same rules */
function withClass(p: Person): Cred[] {
  return p.credits.map((c) => ({
    ...c,
    cls: c.cls ?? classifyCredit({ mediaType: c.title.kind === 'show' ? 'tv' : 'movie', side: c.side ?? (c.department === 'Acting' ? 'cast' : 'crew'), character: c.department === 'Acting' ? c.role : undefined, job: c.department === 'Acting' ? undefined : c.role, department: c.department, episodeCount: c.episodeCount, genres: c.title.genres }),
  }));
}

registerAhead('/person/', (source, id) => void source.getPerson(decodeURIComponent(id)));
export function PersonPage() {
  const { id } = useParams();
  const { source } = useApp();
  const { data: p, error, reload } = useData(() => source.getPerson(id!), [id], `person:${id}`);
  usePageTitle(p?.name);
  if (error) return <ErrorNote error={error} retry={reload} />;
  if (!p) return <Spinner />;
  return <PersonView key={p.id} p={p} />;
}

function PersonView({ p }: { p: Person }) {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const kids = !!profile?.isKids;
  const all = useMemo(() => withClass(p), [p]);
  const lib = useMemo(() => all.filter((c) => isOnNas(c.title)), [all]);
  const libTitles = useMemo(() => new Set(lib.map((c) => c.title.id)), [lib]);
  const inLib = (t: TitleSummary) => libTitles.has(t.id);

  const roleParam = parseRoleParam(params.get('role'));
  // scope: everything they've done by default; only the NAS when asked (?lib=1) and they have something there
  const [everything, setEverything] = useState(() => params.get('lib') !== '1' || !lib.length);
  const scope = everything ? all : lib;
  const life: PersonLife = useMemo(() => ({ birthday: p.birthday, deathday: p.deathday }), [p.birthday, p.deathday]);
  const header = useMemo(() => summarizePerson(all, p.knownFor, life), [all, p.knownFor, life]);
  const scoped = useMemo(() => summarizePerson(scope, p.knownFor, life), [scope, p.knownFor, life]);
  const headChip = header.primary[0] ? scoped.chips.find((c) => c.key === chipOfLabel(header.primary[0]!)) : undefined;
  const chips = useMemo(() => (headChip ? [headChip, ...scoped.chips.filter((c) => c.key !== headChip.key)] : scoped.chips), [scoped, headChip]);

  const [chip, setChip] = useState<RoleChip | 'all'>(() => (roleParam && (everything ? all : lib).some((c) => c.cls.chip === roleParam) ? roleParam : 'all'));
  const [sort, setSort] = usePageStateOf<CreditSort>('sort', 'newest', true);
  // what was picked is remembered with the visit: Back from a title is back to the same list, as far down as it had been opened
  const [kindV, setKindV] = usePageStateOf<'movie' | 'show' | null>('kind', null, true);
  const [decadeV, setDecadeV] = usePageStateOf<number | null>('decade', null, true);
  const [genreV, setGenreV] = usePageStateOf<string | null>('genre', null, true);
  const [kind, decade, genre] = [kindV ?? undefined, decadeV ?? undefined, genreV ?? undefined];
  const setKind = (v: 'movie' | 'show' | undefined) => setKindV(v ?? null);
  const setDecade = (v: number | undefined) => setDecadeV(v ?? null);
  const setGenre = (v: string | undefined) => setGenreV(v ?? null);
  const [text, setText] = usePageState('text', '', true);
  const [finding, setFinding] = useState(false);
  const [limit, setLimit] = usePageState('limit', PAGE, true);
  const [bioOpen, setBioOpen] = useState(false);
  const findRef = useRef<HTMLInputElement>(null);

  const syncUrl = (nextChip: RoleChip | 'all', nextAll: boolean) => {
    const q = new URLSearchParams(params);
    if (nextChip === 'all') q.delete('role');
    else q.set('role', nextChip);
    q.delete('all');
    if (nextAll) q.delete('lib');
    else q.set('lib', '1');
    setParams(q, { replace: true });
  };
  const pickChip = (k: RoleChip | 'all') => {
    setChip(k);
    setLimit(PAGE);
    syncUrl(k, everything);
  };
  const pickScope = (all_: boolean) => {
    setEverything(all_);
    setLimit(PAGE);
    const have = (all_ ? all : lib).some((c) => chip === 'all' || c.cls.chip === chip);
    const nextChip = have ? chip : 'all';
    setChip(nextChip);
    syncUrl(nextChip, all_);
  };

  const base = useMemo(() => filterCredits(scope, { chip: 'all', isLibrary: inLib }), [scope]); // eslint-disable-line react-hooks/exhaustive-deps
  const genres = useMemo(() => [...new Set(base.filter((c) => chip === 'all' || c.cls.chip === chip).flatMap((c) => c.title.genres))].sort(), [base, chip]);
  const decades = useMemo(() => [...new Set(base.map((c) => Math.floor(creditYear(c) / 10) * 10).filter((d) => d > 1800))].sort((a, b) => b - a), [base]);
  const shown = useMemo(() => {
    const f = filterCredits(scope, { chip, kind, yearFrom: decade, yearTo: decade ? decade + 9 : undefined, genre, text, isLibrary: inLib });
    return sortCredits(chip === 'all' ? oneRowPerTitle(sortCredits(f, 'newest', inLib)) : f, sort, inLib);
  }, [scope, chip, kind, decade, genre, text, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const alsoRoles = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const c of scope) m.set(c.title.id, [...new Set([...(m.get(c.title.id) ?? []), c.cls.label])]);
    return m;
  }, [scope]);

  const kf = useMemo(() => knownFor(scope.filter((c) => c.cls.label !== 'Thanks' && c.cls.label !== 'Archive footage'), 8), [scope]);
  const mine = useMemo(() => {
    const seen = new Set<string>();
    return all.filter((c) => (c.title.user?.inMyList || c.title.user?.played || (c.title.user?.progress ?? 0) > 0) && !seen.has(c.title.id) && (seen.add(c.title.id), true)).slice(0, 12);
  }, [all]);
  const [collab, setCollab] = useState<PersonCollaborator[]>(() => peekPage<PersonCollaborator[]>(`collab:${p.id}`)?.data ?? []);
  useEffect(() => {
    let on = true;
    // after the page has painted: the NAS titles' casts are read to find who turns up next to this person
    const t = setTimeout(() => void loadPage(`collab:${p.id}`, () => source.getPersonCollaborators(p.id)).then((c) => on && setCollab(c)).catch(() => undefined), 50);
    return () => {
      on = false;
      clearTimeout(t);
    };
  }, [p.id, source]);

  useInitialFocus(roleParam && chip === roleParam ? `PS-ROLE-${chip}` : kf.length ? 'PS-KF-0' : 'PS-SCOPE-all', [p.id]);

  const sortName = SORTS.find((s) => s.key === sort)!.name;
  const nextOf = <T,>(list: T[], cur: T | undefined): T | undefined => (cur === undefined ? list[0] : list[list.indexOf(cur) + 1]);
  const groups = useMemo(() => {
    const visible = shown.slice(0, limit);
    if (sort === 'library') {
      const a = visible.filter((c) => inLib(c.title));
      const b = visible.filter((c) => !inLib(c.title));
      return [a.length && b.length ? { head: 'Ready', n: shown.filter((c) => inLib(c.title)).length, items: a } : { head: '', n: 0, items: a }, { head: b.length && a.length ? 'On demand' : '', n: shown.length - a.length, items: b }].filter((g) => g.items.length);
    }
    if ((sort === 'newest' || sort === 'oldest') && shown.length >= 24) return groupByDecade(visible).map((g) => ({ head: g.decade, n: g.items.length, items: g.items }));
    return [{ head: '', n: 0, items: visible }];
  }, [shown, limit, sort]); // eslint-disable-line react-hooks/exhaustive-deps
  const roleCaption = (c: Cred) => {
    const labels = alsoRoles.get(c.title.id) ?? [c.cls.label];
    const r = c.role && c.cls.chip !== 'directing' ? c.role : '';
    if (chip === 'all') return [r || c.cls.label, labels.length > 1 ? `+${labels.length - 1}` : ''].filter(Boolean).join(' · ');
    return r || c.cls.label;
  };

  let flat = 0;
  return (
    <div className="page person-page psn" data-testid="person-page">
      <PersonAura photo={p.photo} />
      <header className="psn-head">
        <span className="person-photo xl">
          <Art image={p.photo} alt={p.name} eager fb="person" />
        </span>
        <div className="psn-head-text">
          <p className="kicker psn-kicker" data-testid="person-roles">
            {primaryLine(header) || 'Cast & crew'}
            {header.mixed && <span className="psn-mixed" data-testid="person-mixed">{header.mixed}</span>}
          </p>
          <h1 className="person-name">{p.name}</h1>
          {(lifeLine(p) ?? (p.born ? `Born ${p.born}` : undefined)) && <p className="muted" data-testid="person-life">{lifeLine(p) ?? `Born ${p.born}`}</p>}
          {!!p.alsoKnownAs?.length && <p className="muted person-aka">Also known as {p.alsoKnownAs.join(' · ')}</p>}
          {!kids && p.bio && (
            <>
              <p className={`person-bio psn-bio${bioOpen ? ' open' : ''}`} data-testid="person-bio">{p.bio}</p>
              {p.bio.length > 220 && (
                <Focusable className="chip psn-more" focusKey="PS-MORE" onEnter={() => setBioOpen((v) => !v)} testId="person-bio-more">
                  {bioOpen ? 'Less' : 'More'}
                </Focusable>
              )}
            </>
          )}
          {!kids && (p.imdbId || p.homepage) && (
            <p className="person-links">
              {p.imdbId && <a href={`https://www.imdb.com/name/${p.imdbId}/`} target="_blank" rel="noopener noreferrer">IMDb</a>}
              {p.homepage && <a href={p.homepage} target="_blank" rel="noopener noreferrer">Website</a>}
            </p>
          )}
          <div className="psn-card" data-testid="person-card">
            <p className="muted psn-stats" data-testid="person-stats">
              {new Set(all.map((c) => c.title.id)).size} titles · {new Set(lib.map((c) => c.title.id)).size} ready{header.years ? ` · active ${header.years[0]}${header.years[1] !== header.years[0] ? `–${header.years[1]}` : ''}` : ''}{header.upcoming ? ` · ${header.upcoming} upcoming` : ''}
            </p>
            {header.roles.length > 1 && (
              <p className="psn-tags" data-testid="person-role-tags">
                {header.roles.map((r) => (
                  <span key={r.label} className="psn-tag">{r.label} <b>{r.count}</b></span>
                ))}
              </p>
            )}
            {header.years && header.years[1] > header.years[0] && <Timeline credits={all.filter((c) => countsAsActive(c, life))} years={header.years} roles={header.roles.filter((r) => r.label !== 'Thanks' && r.label !== 'Archive footage').slice(0, 4).map((r) => r.label)} />}
          </div>
        </div>
      </header>

      {kf.length > 0 && (
        <FocusSection focusKey="PS-KF" className="row psn-kf" row testId="person-known-for">
          <div className="row-head"><h2 className="row-title">Known for</h2></div>
          <div className="row-track">
            {kf.map((c, i) => (
              <PosterCard key={c.title.id} t={c.title} focusKey={`PS-KF-${i}`} caption={[c.role && c.cls.chip !== 'directing' ? c.role : c.cls.label, creditYear(c) || ''].filter(Boolean).join(' · ')} />
            ))}
          </div>
        </FocusSection>
      )}

      {mine.length > 0 && (
        <FocusSection focusKey="PS-MINE" className="row" row testId="person-on-list">
          <div className="row-head"><h2 className="row-title">Also on your list</h2></div>
          <div className="row-track">
            {mine.map((c, i) => (
              <PosterCard key={c.title.id} t={c.title} focusKey={`PS-MINE-${i}`} caption={c.title.user?.inMyList ? 'On My List' : c.title.user?.played ? 'Watched' : 'In progress'} />
            ))}
          </div>
        </FocusSection>
      )}

      {collab.length > 0 && (
        <FocusSection focusKey="PS-COLLAB" className="row" row testId="person-collaborators">
          <div className="row-head"><h2 className="row-title">Frequent collaborators</h2></div>
          <div className="row-track flat">
            {collab.map((c, i) => (
              <Focusable key={c.personId} as="div" focusKey={`PS-COLLAB-${i}`} className="card person-card" testId={`collab-${c.personId}`} label={`${c.name}, ${c.role}, ${c.together} titles together`}
                onEnter={() => nav(`/person/${encodeURIComponent(c.personId)}${c.role === 'Director' ? '?role=directing' : ''}`)}>
                <span className="person-photo"><Art image={c.photo} alt={c.name} fb="person" /></span>
                <span className="card-title">{c.name}</span>
                <span className="card-caption">{c.role} · {c.together} together</span>
              </Focusable>
            ))}
          </div>
        </FocusSection>
      )}

      <section className="psn-credits" data-testid="person-credits">
        <div className="row-head"><h2 className="row-title">Filmography <span className="count">{shown.length}</span></h2></div>
        {!lib.length && <p className="muted psn-note" data-testid="person-nolib">None of {p.name}’s work is ready yet. Open a title and press Play to watch it.</p>}
        <FocusSection focusKey="PS-SCOPE" className="psn-bar" row testId="person-scope">
          <Focusable className={`chip${everything ? ' active' : ''}`} focusKey="PS-SCOPE-all" onEnter={() => fadeSwap(() => pickScope(true))} selected={everything} testId="person-scope-all">
            Everything they’ve done <span className="muted psn-n">{new Set(all.map((c) => c.title.id)).size}</span>
          </Focusable>
          <Focusable className={`chip${!everything ? ' active' : ''}`} focusKey="PS-SCOPE-lib" onEnter={() => fadeSwap(() => pickScope(false))} disabled={!lib.length} selected={!everything} testId="person-scope-lib">
            Ready <span className="muted psn-n">{new Set(lib.map((c) => c.title.id)).size}</span>
          </Focusable>
        </FocusSection>
        <FocusSection focusKey="PS-ROLES" className="psn-bar" row testId="person-role-chips" ariaLabel="Roles">
          <Focusable className={`chip${chip === 'all' ? ' active' : ''}`} focusKey="PS-ROLE-all" onEnter={() => fadeSwap(() => pickChip('all'))} selected={chip === 'all'} testId="role-chip-all">
            All <span className="muted psn-n">{new Set(scope.map((c) => c.title.id)).size}</span>
          </Focusable>
          {chips.map((c) => (
            <Focusable key={c.key} className={`chip${chip === c.key ? ' active' : ''}`} focusKey={`PS-ROLE-${c.key}`} onEnter={() => fadeSwap(() => pickChip(c.key))} selected={chip === c.key} testId={`role-chip-${c.key}`}>
              {CHIP_NAME[c.key]} <span className="muted psn-n">{c.count}</span>
            </Focusable>
          ))}
        </FocusSection>
        <FocusSection focusKey="PS-FILTERS" className="psn-bar" row testId="person-filters" ariaLabel="Sort and filter">
          <Focusable className="chip" focusKey="PS-SORT" onEnter={() => setSort(SORTS[(SORTS.findIndex((s) => s.key === sort) + 1) % SORTS.length]!.key)} testId="person-sort">
            <span className="muted">Sort</span> {sortName}
          </Focusable>
          <Focusable className={`chip${kind ? ' active' : ''}`} focusKey="PS-KIND" onEnter={() => fadeSwap(() => (setKind(kind === undefined ? 'movie' : kind === 'movie' ? 'show' : undefined), setLimit(PAGE)))} testId="person-kind">
            <span className="muted">Type</span> {kind === 'movie' ? 'Movies' : kind === 'show' ? 'Shows' : 'Movies & shows'}
          </Focusable>
          {decades.length > 1 && (
            <Focusable className={`chip${decade ? ' active' : ''}`} focusKey="PS-YEARS" onEnter={() => (setDecade(nextOf(decades, decade)), setLimit(PAGE))} testId="person-years">
              <span className="muted">Years</span> {decade ? `${decade}s` : 'Any'}
            </Focusable>
          )}
          {genres.length > 1 && (
            <Focusable className={`chip${genre ? ' active' : ''}`} focusKey="PS-GENRE" onEnter={() => (setGenre(nextOf(genres, genre)), setLimit(PAGE))} testId="person-genre">
              <span className="muted">Genre</span> {genre ?? 'Any'}
            </Focusable>
          )}
          {finding || text ? (
            <input
              ref={findRef}
              className="psn-find"
              value={text}
              onChange={(e) => (setText(e.target.value), setLimit(PAGE))}
              onBlur={() => !text && setFinding(false)}
              onKeyDown={(e) => {
                if (['Enter', 'Escape', 'ArrowDown', 'ArrowUp'].includes(e.key)) {
                  e.preventDefault();
                  findRef.current?.blur();
                  setFocus('PS-FIND');
                }
              }}
              placeholder="Filter within credits"
              aria-label="Filter within credits"
              data-testid="person-find-input"
              autoComplete="off"
              spellCheck={false}
              autoFocus
            />
          ) : null}
          <Focusable className={`chip${text ? ' active' : ''}`} focusKey="PS-FIND" onEnter={() => (setFinding(true), setTimeout(() => findRef.current?.focus(), 30))} testId="person-find">
            {text ? 'Edit filter' : 'Find'}
          </Focusable>
          {(kind || decade || genre || text) && (
            <Focusable className="chip" focusKey="PS-CLEAR" onEnter={() => (setKind(undefined), setDecade(undefined), setGenre(undefined), setText(''), setFinding(false))} testId="person-clear">
              Clear
            </Focusable>
          )}
        </FocusSection>

        {shown.length === 0 ? (
          <p className="empty" data-testid="person-empty">Nothing matches these filters.</p>
        ) : (
          <FocusSection focusKey="PS-GRID" className="title-grid psn-grid" testId="person-grid">
            {groups.map((g, gi) => (
              <GroupBlock key={`${g.head}-${gi}`} head={g.head} n={g.n}>
                {g.items.map((c) => {
                  const i = flat++;
                  return <CreditTile key={`${c.title.id}-${c.cls.label}-${c.role}-${i}`} c={c} focusKey={`PC-${i}`} caption={roleCaption(c)} lib={inLib(c.title)} />;
                })}
              </GroupBlock>
            ))}
            {shown.length > limit && <MoreOnScroll key={limit} testId="person-more-sentinel" onNear={() => setLimit((n) => n + PAGE)} />}
          </FocusSection>
        )}
      </section>
    </div>
  );
}

function GroupBlock({ head, n, children }: { head: string; n: number; children: React.ReactNode }) {
  return (
    <>
      {head && (
        <h3 className="psn-decade" data-testid="person-group">
          {head} {n > 0 && <span className="count">{n}</span>}
        </h3>
      )}
      {children}
    </>
  );
}

/** a filmography tile: light on purpose (a long filmography is a hundred of these): no tilt, no preview, transform / opacity only */
function CreditTile({ c, focusKey, caption, lib }: { c: Cred; focusKey: string; caption: string; lib: boolean }) {
  const nav = useNavigate();
  const { source } = useApp();
  const t = c.title;
  const tv = tvLine(c);
  const avail = shownAvailability(t);
  return (
    <Focusable as="div" focusKey={focusKey} className={`card poster-card psn-tile${lib ? ' in-lib' : ''}`} onPress={() => pressPrefetch(source, t.kind, t.id, t)} onEnter={() => nav(titlePath(t))} label={`${t.title}${yearLine(c) ? `, ${yearLine(c)}` : ''}, ${caption}`} testId={`card-${t.id}`}>
      <FxArt image={t.poster} title={t.title} variant="poster" w={220}>
        {posterMarkShown({ availability: avail, unreleased: t.unreleased }) && (
          <span className="poster-avail">
            <AvailabilityMark a={avail} compact unreleased={t.unreleased} />
          </span>
        )}
        <ComingBadge x={t} />
      </FxArt>
      <div className="card-meta">
        <span className="card-title">{t.title}</span>
        <span className="card-caption psn-role">{caption}</span>
        <span className="card-caption psn-sub">{tv ?? yearLine(c)}</span>
      </div>
    </Focusable>
  );
}

/** years active, one thin track per role: a mark for every year with a credit inside the active range (decoration; the numbers above say the same) */
function Timeline({ credits, years, roles }: { credits: Cred[]; years: [number, number]; roles: string[] }) {
  const span = Math.max(1, years[1] - years[0]);
  return (
    <div className="psn-timeline" aria-hidden="true" data-testid="person-timeline">
      {roles.map((label) => {
        const ys = [...new Set(credits.filter((c) => c.cls.label === label).map(creditYear))].filter((y) => y >= years[0] && y <= years[1]);
        return (
          <div key={label} className="psn-tl-row">
            <span className="psn-tl-label">{label}</span>
            <span className="psn-tl-track">
              {ys.map((y) => (
                <i key={y} style={{ left: `${((y - years[0]) / span) * 100}%` }} />
              ))}
            </span>
          </div>
        );
      })}
      <div className="psn-tl-row psn-tl-axis">
        <span className="psn-tl-label" />
        <span className="psn-tl-ends"><span>{years[0]}</span><span>{years[1]}</span></span>
      </div>
    </div>
  );
}
