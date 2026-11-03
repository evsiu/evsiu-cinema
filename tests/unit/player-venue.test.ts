import { describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { DEFAULT_SPORTS_VIEW } from '../../shared/types';

let settings: Record<string, unknown> = { spoilerFree: false, sportsView: DEFAULT_SPORTS_VIEW };
const getGameDetail = vi.fn(async () => { throw new Error('should not be fetched in a static render'); });
vi.mock('../../web/src/app/context', () => ({ useApp: () => ({ source: { getGameDetail }, settings }) }));
const { PlayerVenue } = await import('../../web/src/player/PlayerVenue');

const link = { league: 'nhl', id: '1', until: new Date(Date.now() + 3600_000).toISOString() };
describe('PlayerVenue', () => {
  it('renders nothing before the feed has arrived (gate-closed default), and never fetches in a static render', () => {
    expect(renderToStaticMarkup(createElement(PlayerVenue, { game: link }))).toBe('');
    settings = { spoilerFree: true, sportsView: DEFAULT_SPORTS_VIEW };
    expect(renderToStaticMarkup(createElement(PlayerVenue, { game: link }))).toBe('');
    expect(getGameDetail).not.toHaveBeenCalled();
  });
});
