// Test fixtures for the season shelf (mock source only): ?seasonFx=<n> (or "all") replaces the shelf with the first n of these, so the
// e2e and the screenshots can see short, long and "coming up" names on the real tile without waiting for the calendar.
import type { SeasonTile } from '../../../shared/catalog/brands';

const T = (label: string, theme: SeasonTile['theme'], live = true): SeasonTile => ({
  key: `season-fx-${label.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
  kind: 'holiday',
  live,
  theme,
  label,
  collections: [],
  line: live ? 'In season now' : 'Coming up · in 11 days',
  ...(live ? {} : { inDays: 11 }),
});

export const SEASON_FIXTURES: SeasonTile[] = [
  T('Halloween', 'halloween'),
  T('Thanksgiving', 'harvest', false),
  T('Christmas', 'christmas'),
  T('Native American Heritage Month', 'heritage'),
  T('Lunar New Year', 'lunar'),
  T('Fourth of July Weekend', 'patriotic'),
  T('Black History Month', 'heritage'),
];

export function seasonFixtures(search: string): SeasonTile[] | undefined {
  const v = new URLSearchParams(search).get('seasonFx');
  if (!v) return undefined;
  const n = v === 'all' ? SEASON_FIXTURES.length : Math.max(1, Math.min(SEASON_FIXTURES.length, parseInt(v, 10) || 1));
  return SEASON_FIXTURES.slice(0, n);
}
