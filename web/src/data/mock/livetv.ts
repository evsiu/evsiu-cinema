// The demo's Live TV: an invented lineup shaped like the real one would be — ATSC 1.0 sub-channels from an antenna
// through an HDHomeRun (numbers like 3.1) and free ad-supported streaming channels from an M3U playlist (1001+) —
// with a generated 26-hour guide, DVR timers and recordings kept in browser storage. Every name is made up; no
// network, station or service brand appears.
import type { LiveChannel, LiveProgram, Recording, RecordingsData, SeriesTimer, Timer } from '../../../../shared/types';
import { load, save } from '../store';
import { mockQuiet, mockSportsRec } from './quiet';
import { mockScoreboard, withMockBroadcasts } from './sportsHub';

interface ChannelSeed {
  n: string;
  name: string;
  source: 'antenna' | 'streaming';
  kind: 'local' | 'news' | 'kids' | 'sports' | 'movies' | 'docs' | 'food' | 'comedy' | 'mystery' | 'travel' | 'science' | 'music' | 'retro' | 'spanish' | 'public';
  hd?: boolean;
}

const CHANNELS: ChannelSeed[] = [
  { n: '3.1', name: 'Desert 3', source: 'antenna', kind: 'local', hd: true },
  { n: '3.2', name: 'Desert 3 Weather', source: 'antenna', kind: 'news' },
  { n: '5.1', name: 'Valley 5', source: 'antenna', kind: 'sports', hd: true },
  { n: '8.1', name: 'Mesa Public', source: 'antenna', kind: 'public', hd: true },
  { n: '8.2', name: 'Mesa Public Kids', source: 'antenna', kind: 'kids' },
  { n: '10.1', name: 'Sonoran 10', source: 'antenna', kind: 'local', hd: true },
  { n: '12.1', name: 'Canyon 12', source: 'antenna', kind: 'sports', hd: true },
  { n: '15.1', name: 'Saguaro 15', source: 'antenna', kind: 'local', hd: true },
  { n: '21.1', name: 'Metro 21', source: 'antenna', kind: 'retro' },
  { n: '33.1', name: 'Ciudad 33', source: 'antenna', kind: 'spanish', hd: true },
  { n: '39.1', name: 'Estrella Sur', source: 'antenna', kind: 'spanish' },
  { n: '45.1', name: 'Arroyo 45', source: 'antenna', kind: 'movies' },
  { n: '1001', name: 'Harbour News 24', source: 'streaming', kind: 'news', hd: true },
  { n: '1002', name: 'Racing Live', source: 'streaming', kind: 'sports', hd: true },
  { n: '1003', name: 'Cinema Classics', source: 'streaming', kind: 'movies' },
  { n: '1004', name: 'Nature & Sky', source: 'streaming', kind: 'docs', hd: true },
  { n: '1005', name: 'Kids Hour', source: 'streaming', kind: 'kids' },
  { n: '1006', name: 'Prairie Kitchen', source: 'streaming', kind: 'food' },
  { n: '1007', name: 'Laugh Track', source: 'streaming', kind: 'comedy' },
  { n: '1008', name: 'Mystery Hour', source: 'streaming', kind: 'mystery' },
  { n: '1009', name: 'Travel Window', source: 'streaming', kind: 'travel', hd: true },
  { n: '1010', name: 'Orbit Science', source: 'streaming', kind: 'science' },
  { n: '1011', name: 'Vinyl & Velvet', source: 'streaming', kind: 'music' },
  { n: '1012', name: 'Retro Game Shows', source: 'streaming', kind: 'retro' },
  { n: '1013', name: 'Court & Case', source: 'streaming', kind: 'mystery' },
  { n: '1014', name: 'Trailhead Outdoors', source: 'streaming', kind: 'sports' },
  { n: '1015', name: 'Porch & Patio', source: 'streaming', kind: 'food' },
  { n: '1016', name: 'Western Trails', source: 'streaming', kind: 'movies' },
  // the national networks a scoreboard names in its `broadcast` ("ESPN", "TNT", "NBC", "ABC"): a game that one of them carries gets a "Watch · ESPN" / "On · ESPN" button
  { n: '1101', name: 'ESPN', source: 'streaming', kind: 'sports', hd: true },
  { n: '1102', name: 'ABC', source: 'streaming', kind: 'sports', hd: true },
  { n: '1103', name: 'TNT', source: 'streaming', kind: 'sports', hd: true },
  { n: '1104', name: 'NBC', source: 'streaming', kind: 'sports', hd: true },
];

type Show = { t: string; len: number[]; ep?: boolean; sports?: boolean; news?: boolean; kids?: boolean; movie?: boolean };
const SHOWS: Record<ChannelSeed['kind'], Show[]> = {
  local: [{ t: 'Morning Desert', len: [60, 120], news: true }, { t: 'Valley Noon News', len: [30], news: true }, { t: 'The Workshop Hour', len: [60], ep: true }, { t: 'Desert Evening News', len: [30], news: true }, { t: 'Quiz Canyon', len: [30], ep: true }, { t: 'Lantern Street', len: [60], ep: true }, { t: 'Late Light', len: [60], ep: true }, { t: 'Tidewater Medical', len: [60], ep: true }],
  news: [{ t: 'Headlines', len: [30], news: true }, { t: 'Markets at Noon', len: [60], news: true }, { t: 'World Desk', len: [60], news: true }, { t: 'Weather Watch', len: [30], news: true }, { t: 'The Briefing', len: [60], news: true }, { t: 'Night Desk', len: [60], news: true }],
  kids: [{ t: 'Tinker & Tock', len: [30], ep: true, kids: true }, { t: 'Fernway Elementary', len: [30], ep: true, kids: true }, { t: 'Story Lanterns', len: [30], ep: true, kids: true }, { t: 'Bolt’s Workshop', len: [30], ep: true, kids: true }, { t: 'Puzzle Pals', len: [30], ep: true, kids: true }, { t: 'Goodnight Garden', len: [30], ep: true, kids: true }],
  sports: [{ t: 'Sports Desk', len: [60], news: true }, { t: 'Paddock Preview', len: [60], sports: true }, { t: 'Coastal Football League', len: [180], sports: true }, { t: 'Classic Laps', len: [60], sports: true }, { t: 'Post-Game Show', len: [30], sports: true }, { t: 'Desert Basketball Tonight', len: [150], sports: true }],
  movies: [{ t: 'Grainfield Nocturne', len: [120], movie: true }, { t: 'Saltgrass', len: [120], movie: true }, { t: 'Driftwood Saints', len: [150], movie: true }, { t: 'Hollow Pines Radio', len: [90], movie: true }, { t: 'Starling Junction', len: [120], movie: true }, { t: 'Polaris Hotel', len: [120], movie: true }],
  docs: [{ t: 'High Country', len: [60], ep: true }, { t: 'Riverine', len: [90] }, { t: 'Above the Treeline', len: [60], ep: true }, { t: 'Tidepools', len: [30], ep: true }, { t: 'Night Sky Live', len: [60] }, { t: 'Migration', len: [60], ep: true }],
  food: [{ t: 'Prairie Kitchen', len: [30], ep: true }, { t: 'Saltwater Kitchen', len: [30], ep: true }, { t: 'Smoke & Mesquite', len: [60], ep: true }, { t: 'Bread Hours', len: [30], ep: true }, { t: 'Garden to Table', len: [30], ep: true }],
  comedy: [{ t: 'Harbor Lights Bureau', len: [30], ep: true }, { t: 'Quartz Avenue', len: [30], ep: true }, { t: 'Sundial Street', len: [30], ep: true }, { t: 'Open Mic Nights', len: [60], ep: true }],
  mystery: [{ t: 'The Cobalt Files', len: [60], ep: true }, { t: 'Cold Case Archive', len: [60], ep: true }, { t: 'Neon Diner', len: [60], ep: true }, { t: 'Afterglow Station', len: [60], ep: true }],
  travel: [{ t: 'Rail Journeys', len: [60], ep: true }, { t: 'Island Hours', len: [30], ep: true }, { t: 'Desert Roads', len: [60], ep: true }, { t: 'Market Mornings', len: [30], ep: true }],
  science: [{ t: 'Orbit Nine: Behind the Signal', len: [60] }, { t: 'How Bridges Stand', len: [30], ep: true }, { t: 'The Quiet Arithmetic Hour', len: [60], ep: true }, { t: 'Launch Window', len: [30], ep: true }],
  music: [{ t: 'Vinyl Sessions', len: [60], ep: true }, { t: 'Desert Jazz Live', len: [90] }, { t: 'Velvet Hour', len: [60], ep: true }],
  retro: [{ t: 'Spin the Dial', len: [30], ep: true }, { t: 'Lucky Seven', len: [30], ep: true }, { t: 'Copper Canyon Ranch', len: [60], ep: true }, { t: 'Switchboard', len: [30], ep: true }],
  spanish: [{ t: 'Noticias del Valle', len: [30], news: true }, { t: 'Corazón de Arena', len: [60], ep: true }, { t: 'Cocina Abierta', len: [30], ep: true }, { t: 'Fútbol de la Costa', len: [120], sports: true }, { t: 'Noche de Estrellas', len: [60], ep: true }],
  public: [{ t: 'Morning Garden', len: [30], ep: true }, { t: 'Desert Science', len: [60], ep: true }, { t: 'Opera Under the Stars', len: [120] }, { t: 'Evening Report', len: [60], news: true }, { t: 'Restoration Hours', len: [30], ep: true }, { t: 'Riverine', len: [90] }],
};

function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 2 ** 32;
}
function hash(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) h = Math.imul(h ^ str.charCodeAt(i), 16777619);
  return h >>> 0;
}

const SLOT = 30 * 60_000;

/**
 * The guide from `from` (snapped to the half hour) for `hours`. Deterministic per channel and day, so a reload shows
 * the same schedule. Two live events line up with the Sports page (Sportarr): the night race now, the coastal
 * football game in two hours.
 */
export function buildGuide(now: number, from = Math.floor(now / SLOT) * SLOT - 2 * SLOT, hours = 26): LiveChannel[] {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const genStart = dayStart.getTime() - 6 * 3600_000;
  const end = from + hours * 3600_000;
  return CHANNELS.map((c, ci) => {
    const r = rng(hash(`${c.name}:${dayStart.toDateString()}`));
    const list = SHOWS[c.kind];
    const programs: LiveProgram[] = [];
    let t = genStart;
    let i = Math.floor(r() * list.length);
    while (t < end + 3 * 3600_000) {
      const s = list[i % list.length];
      const len = s.len[Math.floor(r() * s.len.length)] * 60_000;
      const epN = 1 + Math.floor(r() * 22);
      programs.push({
        id: `pg-${ci}-${t}`, title: s.t, start: new Date(t).toISOString(), end: new Date(t + len).toISOString(), genre: s.sports ? 'Sports' : s.news ? 'News' : s.kids ? 'Kids' : s.movie ? 'Movie' : c.kind === 'docs' ? 'Documentary' : undefined,
        episode: s.ep ? `S${1 + (epN % 4)} · E${epN}` : undefined, isSports: !!s.sports, isNews: !!s.news, isKids: !!s.kids || c.kind === 'kids', isMovie: !!s.movie, isNew: !!s.ep && r() < 0.25, seriesId: s.ep || s.news ? `series-${hash(s.t)}` : undefined,
        overview: s.movie ? 'A film from the classics library, presented uncut with limited interruptions.' : s.sports ? 'Live coverage with pre- and post-game analysis.' : s.news ? 'The latest headlines, weather and traffic.' : 'An episode of a long-running favorite.',
      });
      t += len;
      i++;
    }
    return { id: `ch-${c.n.replace('.', '-')}`, number: c.n, name: c.name, logoSeed: `ch-${c.name}`, source: c.source, hd: !!c.hd, programs: injectGames(c, ci, injectEvents(c, programs, now), from, end).filter((p) => Date.parse(p.end) > from && Date.parse(p.start) < end) };
  });
}

/** live events that match the Sports page (shared/live/guide.ts linkSportsToGuide) */
function injectEvents(c: ChannelSeed, programs: LiveProgram[], now: number): LiveProgram[] {
  const at = (h: number) => Math.round((now + h * 3600_000) / SLOT) * SLOT;
  const ev = c.name === 'Racing Live' ? { title: 'Night Race · Harbour Circuit', start: at(-0.5), len: 150, series: 'series-night-race' } : c.name === 'Canyon 12' ? { title: 'Coastal Football League: Harbour City vs Lakeshore', start: at(2), len: 180, series: 'series-coastal-football' } : null;
  if (!ev || mockQuiet()) return programs; // a quiet day carries no scripted live event
  const s = ev.start;
  const e = s + ev.len * 60_000;
  const kept = programs
    .filter((p) => Date.parse(p.end) <= s || Date.parse(p.start) >= e)
    .concat(programs.filter((p) => Date.parse(p.start) < s && Date.parse(p.end) > s).map((p) => ({ ...p, end: new Date(s).toISOString() })))
    .concat(programs.filter((p) => Date.parse(p.start) < e && Date.parse(p.end) > e && Date.parse(p.start) >= s).map((p) => ({ ...p, id: `${p.id}-tail`, start: new Date(e).toISOString() })));
  kept.push({ id: `pg-ev-${hash(ev.title)}-${s}`, title: ev.title, start: new Date(s).toISOString(), end: new Date(e).toISOString(), genre: 'Sports', isSports: true, isNew: true, seriesId: ev.series, overview: 'Live from the track / stadium. Recordable; Start over when a recording exists.' });
  return kept.sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/** a programme put into a channel's day: what it covers is cut back around it (the one before ends as it starts, the one after starts as it ends) */
function airIn(programs: LiveProgram[], p: LiveProgram): LiveProgram[] {
  const s = Date.parse(p.start);
  const e = Date.parse(p.end);
  return programs
    .filter((x) => Date.parse(x.end) <= s || Date.parse(x.start) >= e)
    .concat(programs.filter((x) => Date.parse(x.start) < s && Date.parse(x.end) > s).map((x) => ({ ...x, end: p.start })))
    .concat(programs.filter((x) => Date.parse(x.start) < e && Date.parse(x.end) > e && Date.parse(x.start) >= s).map((x) => ({ ...x, id: `${x.id}-tail`, start: p.end })))
    .concat([p])
    .sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
}

/**
 * with the sample sports recordings on (?mockSportsRec=1, the dev server): the NBA's games air on the demo's networks the way a real guide
 * lists them ("NBA Basketball", "Away at Home"), each on the networks its scoreboard names (withMockBroadcasts), so a game's open row on the
 * Sports v2 Games list can record its own airing. The NBA only: every demo league plays at the same times on the same four networks, and a
 * network shows one game at a time. Off (the built demo, every e2e): the guide is unchanged.
 */
function injectGames(c: ChannelSeed, ci: number, programs: LiveProgram[], from: number, end: number): LiveProgram[] {
  if (!mockSportsRec() || !['ESPN', 'ABC', 'TNT', 'NBC'].includes(c.name)) return programs;
  const day = (t: number) => new Date(t - 5 * 3600_000).toISOString().slice(0, 10);
  let out = programs;
  for (const d of new Set([day(from - 86_400_000), day(from), day(end), day(end + 86_400_000)])) {
    for (const g of withMockBroadcasts(mockScoreboard('nba', d).games)) {
      if (!g.sides || !(g.broadcasts ?? []).some((b) => b.names.includes(c.name))) continue;
      const s = Date.parse(g.start);
      out = airIn(out, { id: `pg-${ci}-${g.id}`, title: 'NBA Basketball', episode: `${g.sides[0].name} at ${g.sides[1].name}`, start: g.start, end: new Date(s + 150 * 60_000).toISOString(), genre: 'Sports', isSports: true, overview: 'Live coverage with pre- and post-game analysis.' });
    }
  }
  return out;
}

export const KIDS_CHANNELS = new Set(['Mesa Public Kids', 'Kids Hour', 'Nature & Sky', 'Mesa Public']);

// ---------- DVR (browser storage) ----------
interface DvrState {
  timers: (Timer & { profile: string })[];
  series: (SeriesTimer & { seriesId: string; profile: string })[];
  favorites: Record<string, string[]>;
}

export class MockDvr {
  private st: DvrState = load<DvrState>('dvr.v5', { timers: [], series: [], favorites: {} });
  private persist() {
    save('dvr.v5', this.st);
  }

  favorites(profile: string): Set<string> {
    return new Set(this.st.favorites[profile] ?? []);
  }
  setFavorite(profile: string, channelId: string, on: boolean) {
    const s = this.favorites(profile);
    if (on) s.add(channelId);
    else s.delete(channelId);
    this.st.favorites[profile] = [...s];
    this.persist();
  }

  /** timers for the guide window (+ series rules applied to every matching airing) */
  annotate(guide: LiveChannel[]): LiveChannel[] {
    const byProgram = new Map(this.st.timers.map((t) => [t.programId, t]));
    const bySeries = new Map(this.st.series.map((s) => [s.seriesId, s]));
    return guide.map((c) => ({
      ...c,
      programs: c.programs.map((p) => {
        const t = byProgram.get(p.id);
        const sr = p.seriesId ? bySeries.get(p.seriesId) : undefined;
        return t || sr ? { ...p, timerId: t?.id ?? (sr && (sr.anyChannel || sr.channelId === c.id) ? `auto-${p.id}` : undefined), seriesTimerId: sr?.id } : p;
      }),
    }));
  }

  record(profile: string, guide: LiveChannel[], programId: string, series: boolean): Timer | SeriesTimer {
    const ch = guide.find((c) => c.programs.some((p) => p.id === programId));
    const p = ch?.programs.find((x) => x.id === programId);
    if (!ch || !p) throw new Error('That programme is no longer in the guide');
    if (series && p.seriesId) {
      const existing = this.st.series.find((s) => s.seriesId === p.seriesId);
      if (existing) return existing;
      const s = { id: `st-${Date.now().toString(36)}`, title: p.title, channelId: ch.id, channelName: ch.name, newOnly: true, anyChannel: false, seriesId: p.seriesId, profile };
      this.st.series.push(s);
      this.persist();
      return s;
    }
    const existing = this.st.timers.find((t) => t.programId === programId);
    if (existing) return existing;
    const t = { id: `tm-${Date.now().toString(36)}`, programId, channelId: ch.id, channelName: ch.name, title: p.title, start: p.start, end: p.end, status: 'scheduled' as const, profile };
    this.st.timers.push(t);
    this.persist();
    return t;
  }

  cancel(id: string, series: boolean) {
    if (series) this.st.series = this.st.series.filter((s) => s.id !== id);
    else this.st.timers = this.st.timers.filter((t) => t.id !== id);
    this.persist();
  }

  /** timers whose airing started become recordings (in progress, then completed) */
  recordings(guide: LiveChannel[], now: number): RecordingsData {
    const annotated = this.annotate(guide);
    const recs: Recording[] = [];
    const scheduled: Timer[] = [];
    const seen = new Set<string>();
    for (const c of annotated)
      for (const p of c.programs) {
        if (!p.timerId || seen.has(p.id)) continue;
        seen.add(p.id);
        const s = Date.parse(p.start);
        const e = Date.parse(p.end);
        const manual = this.st.timers.find((t) => t.programId === p.id);
        if (s <= now) recs.push({ id: `rec-${p.id}`, title: p.title, episode: p.episode, channelId: c.id, channelName: c.name, start: p.start, end: p.end, status: e > now ? 'recording' : 'completed', programId: p.id, seriesTimerId: p.seriesTimerId });
        else scheduled.push({ id: manual?.id ?? p.timerId, programId: p.id, channelId: c.id, channelName: c.name, title: p.title, start: p.start, end: p.end, status: 'scheduled', seriesTimerId: p.seriesTimerId });
      }
    // finished one-off recordings that dropped out of the guide window stay in the library
    for (const t of this.st.timers) {
      if (seen.has(t.programId) || Date.parse(t.start) > now) continue;
      recs.push({ id: `rec-${t.programId}`, title: t.title, channelId: t.channelId, channelName: t.channelName, start: t.start, end: t.end, status: Date.parse(t.end) > now ? 'recording' : 'completed', programId: t.programId });
    }
    return {
      recordings: recs.sort((a, b) => b.start.localeCompare(a.start)),
      scheduled: scheduled.sort((a, b) => a.start.localeCompare(b.start)).slice(0, 50),
      series: this.st.series.map(({ seriesId: _s, profile: _p, ...x }) => x),
    };
  }
}
