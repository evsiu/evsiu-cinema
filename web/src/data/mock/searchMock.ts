// The demo's search v2 (loaded lazily, so the engine and the taxonomy stay out of the first chunk): the same shared engine and page builder
// the BFF uses, over the demo catalog. `?synthSearch=N` pads it with N Christmas films (a third in the library) and N/3 series, for the
// "search shows everything" tests.
import { isOnNas } from '../../../../shared/filters';
import { SearchIndex, compileQuery, compileTheme } from '../../../../shared/search/engine';
import { buildSearchPage, buildThemeList, docFromSummary } from '../../../../shared/search/page';
import { describeQuery, parseQuery } from '../../../../shared/search/parse';
import { placesMatching } from '../../../../shared/search/places';
import { themeById, themesInSeason } from '../../../../shared/search/themes';
import type { CatalogCoverage, Person, Row, SearchPage, SearchQuery, ThemeList, TitleSummary } from '../../../../shared/types';

const WORDS = ['Snow', 'Mistletoe', 'Reindeer', 'Candy Cane', 'Tinsel', 'Sleigh', 'North Pole', 'Gingerbread', 'Yule', 'Wreath', 'Stocking', 'Nutcracker'];

export function synthChristmas(n: number): TitleSummary[] {
  const out: TitleSummary[] = [];
  const mk = (i: number, kind: 'movie' | 'show', total: number): TitleSummary => {
    const lib = i % 3 === 0;
    const w = WORDS[i % WORDS.length]!;
    // every fourth title never says "Christmas" in its name: only its overview does (the kind of title a title-only search misses)
    const named = i % 4 !== 3;
    const title = kind === 'show' ? `${w} Christmas Diaries ${i + 1}` : named ? `${w} Christmas ${i + 1}` : `${w} Season ${i + 1}`;
    return {
      id: `synth-xmas-${kind}-${i}`, kind, title, year: 1990 + (i % 34), genres: i % 5 === 0 ? ['Comedy', 'Family'] : ['Romance', 'Comedy'], cert: 'PG', runtimeMin: 90 + (i % 30),
      score: 5 + (i % 40) / 10, popularity: total - i, overview: named ? `A holiday story about ${w.toLowerCase()} and a town that needs a miracle.` : `At Christmas time, ${w.toLowerCase()} brings a family together.`,
      poster: { kind: 'proc', seed: `xmas-${kind}-${i}`, label: title, variant: 'poster' }, backdrop: { kind: 'proc', seed: `xmasb-${kind}-${i}`, label: title, variant: 'backdrop' },
      availability: lib ? { state: 'ready' } : { state: 'ondemand' }, studio: i % 2 ? 'Hallmark' : 'Lifetime',
    };
  };
  for (let i = 0; i < n; i++) out.push(mk(i, 'movie', n));
  for (let i = 0; i < Math.floor(n / 3); i++) out.push(mk(i, 'show', n));
  return out;
}

export interface SearchMockInput {
  titles: () => TitleSummary[];
  people: () => Person[];
  kids: () => boolean;
  synth: number;
  now: () => Date;
}

export class SearchMock {
  private idx: SearchIndex | null = null;
  private key = '';
  constructor(private i: SearchMockInput) {}

  private index(): SearchIndex {
    const titles = [...this.i.titles(), ...(this.i.synth ? synthChristmas(this.i.synth) : [])];
    const key = `${titles.length}:${titles.filter(isOnNas).length}:${this.i.kids()}`;
    if (!this.idx || key !== this.key) {
      this.idx = new SearchIndex(titles.map((t) => docFromSummary(t)));
      this.key = key;
    }
    return this.idx;
  }

  search(q: SearchQuery): SearchPage {
    const theme = q.theme ? themeById(q.theme) : undefined;
    if (q.theme && !theme) throw new Error('Unknown theme');
    if (theme && theme.kids === false && this.i.kids()) throw new Error('Not available on this profile');
    const text = (q.q ?? '').trim().slice(0, 200);
    const parsed = parseQuery(text);
    const cq = theme ? compileTheme(theme) : compileQuery(text);
    const themes = theme ? [theme] : cq.themes.filter((h) => h.score >= 0.8 || cq.themes.length === 1).map((h) => h.theme).filter((t) => !(this.i.kids() && t.kids === false));
    const hits = this.index().search(cq, { prefix: !theme });
    return buildSearchPage({
      query: q, text, theme, themes, libHits: hits.filter((h) => h.doc.library), remoteHits: hits.filter((h) => !h.doc.library), people: this.i.people(),
      upstreamMore: false, places: placesMatching(text, { kids: this.i.kids() }), didYouMean: this.index().didYouMean(text), kids: this.i.kids(), isNatural: parsed.isNatural, interpretation: parsed.isNatural ? describeQuery(parsed) : undefined,
    });
  }

  themes(): ThemeList {
    return buildThemeList(this.i.now(), { kids: this.i.kids() });
  }

  seasonalRows(): Row[] {
    const rows: Row[] = [];
    for (const th of themesInSeason(this.i.now(), { kids: this.i.kids() }).slice(0, 5)) {
      if (rows.length >= 2) break;
      const res = this.search({ q: '', theme: th.id, pageSize: 40 });
      if (res.items.length < 4) continue;
      rows.push({ id: `season-${th.id}`, title: th.label, layout: 'poster', items: res.items.map((title) => ({ title })), seeAll: `/theme/${th.id}`, note: `${res.counts.library} in your library · ${res.counts.available} more available` });
    }
    return rows;
  }

  coverage(): CatalogCoverage {
    const ts = this.index().docs;
    const n = (k: 'movie' | 'show') => ts.filter((d) => d.kind === k).length;
    const c = (f: (d: (typeof ts)[number]) => boolean) => ts.filter(f).length;
    return {
      at: new Date().toISOString(),
      library: {
        jellyfinReports: { movies: n('movie'), series: n('show'), total: ts.length }, searchable: { movies: n('movie'), series: n('show'), total: ts.length }, dropped: [], indexedAt: new Date().toISOString(), indexMs: 0,
        fieldCoverage: { overview: c((d) => !!d.overview), tags: c((d) => !!d.tags?.length), genres: c((d) => d.genres.length > 0), people: c((d) => !!d.people?.length), studios: c((d) => !!d.studios?.length), tagline: c((d) => !!d.tagline), originalTitle: c((d) => !!d.originalTitle), tmdbId: c((d) => !!d.ref.tmdbId) },
      },
      rails: [],
      themes: { total: this.themes().groups.reduce((a, g) => a + g.themes.length, 0), inSeason: this.themes().inSeason.map((t) => t.id), keywordsResolved: 0, keywordsUnresolved: [] },
      notes: ['Demo data: connect the NAS to see the real library counts.'],
    };
  }
}
