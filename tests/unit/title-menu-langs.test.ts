import { describe, expect, it } from 'vitest';
import { audioRequestNote, moreAudioLangs } from '../../web/src/components/titleMenuLogic';

describe('"..." menu: languages the copy does not have', () => {
  it('offers every common language the copy lacks (3-letter file codes too)', () => {
    expect(moreAudioLangs(['eng', 'jpn']).map((o) => o.v)).toEqual(['es', 'fr', 'de', 'it', 'pt', 'ko', 'zh']);
    expect(moreAudioLangs(['en', 'es-419']).map((o) => o.v)).not.toContain('es');
  });
  it('says plainly where an added language stands (no time estimates)', () => {
    expect(audioRequestNote('es', { status: 'queued' })).toMatch(/^Adding Spanish audio/);
    expect(audioRequestNote('es', { status: 'ready' })).toBe('Spanish audio is ready. Play uses it.');
    expect(audioRequestNote('fr', { status: 'failed', why: 'every copy found was taken down, broken, without that language or with weaker audio' })).toBe('No copy with French audio at full quality was found.');
    expect(audioRequestNote('fr', { status: 'failed', why: 'off the line at 401 s (another cut?)' })).toMatch(/lined up perfectly/);
    for (const st of ['queued', 'working', 'ready', 'failed']) expect(audioRequestNote('de', { status: st })).not.toMatch(/NAS|download|minute|second/i);
  });
});
