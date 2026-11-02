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

import { indexTvLogos } from '../../server/src/iptvorg';
describe('tv-logos index', () => {
  it('keeps CNN and CNN International apart', () => {
    const m = indexTvLogos(['countries/world-europe/cnn-int.png', 'countries/united-states/cnn-us.png', 'countries/united-kingdom/cnn-international-uk.png']);
    expect(m.get('cnn')).toContain('united-states');
    expect(m.get('cnninternational')).toBeTruthy();
    expect(m.get('cnninternational')).not.toBe(m.get('cnn'));
  });
});

import { playerGain } from '../../web/src/components/previewGain';
describe('player taper', () => { it('is monotone, full at 100, silent at 0', () => { expect(playerGain(0)).toBe(0); expect(playerGain(100)).toBe(1); expect(playerGain(50)).toBeLessThan(0.4); expect(playerGain(30)).toBeLessThan(playerGain(31)); }); });
