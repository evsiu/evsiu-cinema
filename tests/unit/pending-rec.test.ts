import { describe, expect, it } from 'vitest';
import { matchProgram, sweepIntents, addIntent, intents } from '../../web/src/app/pendingRec';

const guide = [{ id: 'c1', programs: [{ id: 'p1', title: 'NBA: Lakers at Celtics', start: '2026-11-03T01:00:00Z' }] }] as never;
describe('pending game recordings', () => {
  it('matches by team word and start time', () => {
    expect(matchProgram(guide, ['Boston Celtics', 'Celtics'], '2026-11-03T01:10:00Z')?.id).toBe('p1');
    expect(matchProgram(guide, ['Celtics'], '2026-11-03T05:00:00Z')).toBeNull();
    expect(matchProgram(guide, ['Knicks'], '2026-11-03T01:00:00Z')).toBeNull();
  });
  it('sweeps: records when listed, keeps while not, drops after the start', async () => {
    const store = new Map<string, string>();
    (globalThis as { localStorage?: unknown }).localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    addIntent({ gameId: 'g1', words: ['Celtics'], start: '2026-11-03T01:00:00Z', label: 'LAL @ BOS' });
    addIntent({ gameId: 'g2', words: ['Knicks'], start: '2026-11-03T01:00:00Z', label: 'X' });
    addIntent({ gameId: 'g3', words: ['Suns'], start: '2026-11-01T01:00:00Z', label: 'old' });
    const rec: string[] = [];
    const src = { getLiveGuide: async () => guide, record: async (id: string) => void rec.push(id) } as never;
    const done = await sweepIntents(src, Date.parse('2026-11-02T00:00:00Z'));
    expect(done).toEqual(['LAL @ BOS']);
    expect(rec).toEqual(['p1']);
    expect(intents().map((i) => i.gameId)).toEqual(['g2']);
  });
});
