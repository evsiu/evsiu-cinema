import { describe, expect, it } from 'vitest';
import { bestAudio } from '../../web/src/player/audioPick';

const ok = () => true;
describe('bestAudio', () => {
  const t = [
    { lang: 'en', channels: '2', audioCodec: 'mp4a.40.2', default: true },
    { lang: 'en', channels: '6', audioCodec: 'ec-3' },
    { lang: 'es', channels: '6', audioCodec: 'ac-3' },
  ];
  it('keeps the language, then takes the most channels', () => expect(bestAudio(t, 'en', ok)).toBe(1));
  it('another language when that is what is asked for', () => expect(bestAudio(t, 'es', ok)).toBe(2));
  it('skips what the device cannot decode', () => expect(bestAudio(t, 'en', (c) => !/ec-3|ac-3/.test(c))).toBe(0));
  it('nothing to choose between with one track', () => expect(bestAudio([t[0]!], 'en', ok)).toBe(-1));
});
