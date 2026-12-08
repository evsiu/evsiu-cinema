import { describe, expect, it } from 'vitest';
import { playCta, resumeDecision } from '../../shared/resume';

describe('playCta: Play / Resume / Watch again', () => {
  it('nothing watched is Play with an empty ring', () => {
    expect(playCta({})).toMatchObject({ kind: 'play', fraction: 0, label: 'Play', left: '' });
    expect(playCta({ progress: 0, runtimeSec: 6000 })).toMatchObject({ kind: 'play' });
  });
  it('a few seconds in is still Play; a minute in is Resume even under 5 % (the server resumes from a minute, so the button agrees)', () => {
    expect(playCta({ progress: 0.005, runtimeSec: 6000 }).kind).toBe('play'); // 30 s
    expect(resumeDecision(0.005 * 6000, 6000)).toBe('start');
    expect(playCta({ progress: 0.02, runtimeSec: 6000 }).kind).toBe('resume'); // 2 min
    expect(resumeDecision(0.02 * 6000, 6000)).toBe('resume');
    expect(playCta({ progress: 78 / 10462, positionSec: 78 }).kind).toBe('resume'); // 8 Dec: a 2h54m film stopped at 1:18
  });
  it('5 to 90 % is Resume with the lit fraction and the time left', () => {
    const c = playCta({ progress: 0.5, runtimeSec: 7200 });
    expect(c).toMatchObject({ kind: 'resume', fraction: 0.5, label: 'Resume', left: '1h left' });
    expect(resumeDecision(0.5 * 7200, 7200)).toBe('resume');
    expect(playCta({ progress: 0.89, runtimeSec: 6000 }).kind).toBe('resume');
  });
  it('90 % and more, or played, is Watch again (matches resumeDecision "played")', () => {
    expect(playCta({ progress: 0.9, runtimeSec: 6000 })).toMatchObject({ kind: 'again', fraction: 1, label: 'Watch again', left: '' });
    expect(playCta({ played: true })).toMatchObject({ kind: 'again' });
    expect(resumeDecision(0.9 * 6000, 6000)).toBe('played');
  });
  it('played again and part way through the rewatch is Resume, not Watch again', () => {
    expect(playCta({ played: true, progress: 0.4, runtimeSec: 3000 }).kind).toBe('resume');
  });
  it('an item shorter than five minutes never resumes', () => {
    expect(playCta({ progress: 0.5, runtimeSec: 200 }).kind).toBe('play');
    expect(playCta({ progress: 0.95, runtimeSec: 200 }).kind).toBe('again');
  });
  it('unknown runtime still resumes, without a time left', () => {
    expect(playCta({ progress: 0.3 })).toMatchObject({ kind: 'resume', left: '' });
  });
  it('garbage progress is Play', () => {
    expect(playCta({ progress: NaN }).kind).toBe('play');
    expect(playCta({ progress: -3 }).kind).toBe('play');
  });
});
