import type { Person, TitleSummary } from '../../shared/types';

export function title(p: Partial<TitleSummary> & { id: string; title: string }): TitleSummary {
  return {
    kind: 'movie', year: 2020, genres: [], overview: '', poster: { kind: 'url', url: 'x' }, backdrop: { kind: 'url', url: 'x' },
    availability: { state: 'ready' }, popularity: 100, ...p,
  };
}

export const T = {
  meridian: title({ id: 'm1', title: 'The Long Meridian', year: 2026, genres: ['Drama', 'Sci-Fi'], runtimeMin: 134, popularity: 980, badges: ['4K'], cert: 'PG-13' }),
  ashfall: title({ id: 'm2', title: 'Ashfall', year: 2024, genres: ['Thriller', 'Drama'], runtimeMin: 118, popularity: 640, availability: { state: 'ondemand' }, cert: 'R' }),
  halcyon: title({ id: 'm3', title: 'Halcyon Drift', year: 1997, genres: ['Sci-Fi', 'Thriller'], runtimeMin: 124, popularity: 380, availability: { state: 'ondemand' }, cert: 'R' }),
  vector: title({ id: 'm4', title: 'Vector Bloom', year: 1994, genres: ['Sci-Fi', 'Mystery'], runtimeMin: 103, popularity: 260, cert: 'PG-13' }),
  fennel: title({ id: 'm5', title: 'Fennel & Frost', year: 2024, genres: ['Comedy'], runtimeMin: 84, popularity: 360, cert: 'PG' }),
  sundial: title({ id: 'm6', title: 'Sundial Street', year: 2020, genres: ['Comedy'], runtimeMin: 91, popularity: 310, cert: 'PG-13' }),
  bolt: title({ id: 'm7', title: 'Bolt & Fern', year: 2024, genres: ['Animation', 'Family', 'Comedy'], runtimeMin: 88, popularity: 760, cert: 'G' }),
  lowtide: title({ id: 's1', kind: 'show', title: 'Low Tide', year: 2024, genres: ['Crime', 'Noir', 'Drama'], popularity: 870, cert: 'TV-MA' }),
  lanterns: title({ id: 's2', kind: 'show', title: 'Paper Lanterns', year: 2025, genres: ['Drama'], popularity: 810, cert: 'TV-14' }),
};
export const ALL = Object.values(T);

export const PEOPLE: Person[] = [
  { id: 'p-hana', name: 'Hana Morikawa', knownFor: 'Acting', bio: '', photo: { kind: 'url', url: '' }, credits: [
    { title: T.meridian, role: 'Ren', department: 'Acting' }, { title: T.ashfall, role: 'Akiko', department: 'Acting' }, { title: T.lanterns, role: 'Setsuko', department: 'Acting' }] },
  { id: 'p-mara', name: 'Mara Okonkwo-Reyes', knownFor: 'Directing', bio: '', photo: { kind: 'url', url: '' }, credits: [
    { title: T.meridian, role: 'Director', department: 'Directing' }, { title: T.ashfall, role: 'Director', department: 'Directing' }] },
  { id: 'p-elias', name: 'Elias Thorne', knownFor: 'Acting', bio: '', photo: { kind: 'url', url: '' }, credits: [{ title: T.halcyon, role: 'Hale', department: 'Acting' }] },
];
