import { describe, expect, it } from 'vitest';
import { fieldOrder, safeNews, tellsResult } from '../../shared/sports-spoilers';

describe('hidden scores: headlines', () => {
  it('spots a result by its score or its words', () => {
    for (const t of ['Celtics 112-104 Knicks', 'Arsenal beat Spurs in the derby', 'Lakers extend win streak behind a dominant second half', 'City held to 2–2 at home', 'Verstappen takes pole in Qatar', 'Jets lose again'])
      expect(tellsResult(t), t).toBe(true);
  });
  it('keeps news that tells no result', () => {
    for (const t of ['Injury report: Celtics star questionable for the weekend', 'Five things to watch this week in the NBA', 'Trade talk heats up around the NHL deadline', 'What the 2026-27 schedule looks like'])
      expect(tellsResult(t), t).toBe(false);
  });
  it('drops an item whose summary gives the game away, and drops nothing when scores are shown', () => {
    const items = [{ headline: 'Coach speaks', summary: 'After the 3-1 defeat, he was calm.' }, { headline: 'Tickets on sale' }];
    expect(safeNews(items, true)).toEqual([items[1]]);
    expect(safeNews(items, false)).toEqual(items);
  });
});

describe('hidden scores: a running order', () => {
  const field = [{ pos: 1, name: 'Max Verstappen' }, { pos: 2, name: 'Lando Norris' }, { pos: 3, name: 'Alex Albon' }];
  it('is listed by surname while hidden, in finishing order when shown', () => {
    expect(fieldOrder(field, true).map((f) => f.name)).toEqual(['Alex Albon', 'Lando Norris', 'Max Verstappen']);
    expect(fieldOrder(field, false)).toBe(field);
  });
});
