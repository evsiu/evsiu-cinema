import { describe, expect, it } from 'vitest';
import { StateDb } from '../../server/src/state';

describe('profile settings store', () => {
  it('round-trips per profile and keeps profiles apart', () => {
    const db = new StateDb(':memory:');
    expect(db.getSettings('a')).toBeNull();
    db.putSettings('a', JSON.stringify({ sportsView: { hidden: ['pace'] } }), 5);
    db.putSettings('b', JSON.stringify({ glass: 'on' }), 6);
    db.putSettings('a', JSON.stringify({ sportsView: { hidden: [] } }), 7);
    expect(JSON.parse(db.getSettings('a')!.json)).toEqual({ sportsView: { hidden: [] } });
    expect(db.getSettings('a')!.at).toBe(7);
    expect(JSON.parse(db.getSettings('b')!.json)).toEqual({ glass: 'on' });
  });
});
