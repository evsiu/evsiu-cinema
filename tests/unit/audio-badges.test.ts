import { describe, expect, it } from 'vitest';
import { audioLabel, fromJellyfin } from '../../server/src/catalog/map';

describe('title page sound label', () => {
  it('names the premium formats from what Jellyfin reports', () => {
    expect(audioLabel('truehd TrueHD English - Dolby TrueHD + Dolby Atmos - 7.1 - Default')).toBe('Atmos');
    expect(audioLabel('eac3 Dolby Digital Plus + Dolby Atmos English - DDP Atmos 5.1')).toBe('Atmos');
    expect(audioLabel('dts DTS:X English - DTS:X - 7.1')).toBe('DTS:X');
    expect(audioLabel('dts DTS-HD MA English - DTS-HD MA - 5.1')).toBe('DTS-HD MA');
    expect(audioLabel('truehd  English - TRUEHD - 5.1')).toBe('TrueHD');
  });
  it('ordinary sound gets no label', () => {
    for (const t of ['aac LC English - AAC - Stereo', 'eac3  English - Dolby Digital+ - 5.1', 'ac3  English - Dolby Digital - 5.1', 'dts DTS English - DTS - 5.1']) expect(audioLabel(t)).toBeNull();
  });
  it('shows one label, the best track of the copy', () => {
    const t = fromJellyfin({
      Id: 'x', Name: 'Shoplifters', Type: 'Movie',
      MediaStreams: [
        { Type: 'Video', Width: 1920, VideoRangeType: 'SDR' },
        { Type: 'Audio', Codec: 'dts', Profile: 'DTS-HD MA', DisplayTitle: 'Japanese - DTS-HD MA - 5.1' },
        { Type: 'Audio', Codec: 'ac3', DisplayTitle: 'English - Dolby Digital - 2.0' },
      ],
    } as never);
    expect(t.badges).toEqual(['DTS-HD MA']);
  });
});
