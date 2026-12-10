// 10 Dec 2026, Fire TV: after a pause the picture froze while the sound ran on. Two server causes, one test block each.
import { randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { playExtraFrom, playExtraOf, type PlayToken } from '../../server/src/catalog/catalog';
import { keepCopyVariants } from '../../server/src/playback/copyvariant';
import { withAudioRenditions } from '../../server/src/playback/audiohls';
import { PlayTokenStore, SessionStore, type StoredPlayToken } from '../../server/src/security/sessions';

// Jellyfin's master for Spider-Man: Brand New Day (DV 8.1 / HDR10), as the stick got it (api_key removed)
const BND = [
  '#EXTM3U',
  '#EXT-X-STREAM-INF:BANDWIDTH=35176368,AVERAGE-BANDWIDTH=35176368,VIDEO-RANGE=PQ,CODECS="hvc1.2.4.L153.B0,ec-3",SUPPLEMENTAL-CODECS="dvh1.08.06/db1p",RESOLUTION=3840x1608,FRAME-RATE=23.976',
  'main.m3u8?DeviceId=d&MediaSourceId=m&VideoCodec=hevc,h264&AudioCodec=eac3&AudioStreamIndex=1&VideoBitrate=199360000&PlaySessionId=p&hevc-profile=main10&AllowVideoStreamCopy=true',
  '#EXT-X-STREAM-INF:BANDWIDTH=35176368,AVERAGE-BANDWIDTH=35176368,VIDEO-RANGE=SDR,CODECS="hvc1.2.4.L150.B0,ec-3",RESOLUTION=3840x1608,FRAME-RATE=23.976',
  'main.m3u8?DeviceId=d&MediaSourceId=m&VideoCodec=hevc&AudioCodec=eac3&AudioStreamIndex=1&VideoBitrate=199360000&PlaySessionId=p&hevc-profile=main&AllowVideoStreamCopy=false',
  '#EXT-X-STREAM-INF:BANDWIDTH=35176368,AVERAGE-BANDWIDTH=35176368,VIDEO-RANGE=SDR,CODECS="avc1.640033,ec-3",RESOLUTION=3840x1608,FRAME-RATE=23.976',
  'main.m3u8?DeviceId=d&MediaSourceId=m&VideoCodec=h264&AudioCodec=eac3&AudioStreamIndex=1&VideoBitrate=199360000&PlaySessionId=p&hevc-profile=main&AllowVideoStreamCopy=false',
  '',
].join('\n');

describe('the player is never offered a mid-film switch to a re-encode (the stick dropped to SDR and froze)', () => {
  it('keeps only the copied picture when Jellyfin lists re-encodes next to it', () => {
    const out = keepCopyVariants(BND);
    expect(out.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
    expect(out).toContain('VIDEO-RANGE=PQ');
    expect(out).not.toContain('AllowVideoStreamCopy=false');
  });
  it('leaves a master alone when every variant is a re-encode (a device that needs the conversion still gets it)', () => {
    const only = BND.split('\n').filter((_l, i) => i === 0 || i >= 3).join('\n');
    expect(keepCopyVariants(only)).toBe(only);
  });
  it('leaves a master alone when nothing is a re-encode', () => {
    const one = BND.split('\n').slice(0, 3).join('\n');
    expect(keepCopyVariants(one)).toBe(one);
  });
  it('the gapless-audio master (sound from the BFF) carries one picture variant too', () => {
    const out = withAudioRenditions(BND, [{ index: 1, name: 'English', lang: 'eng', isDefault: true }], 1, (rel) => `/v/${rel}`, (i) => `/a/${i}.m3u8`, 'ec-3', 6)!;
    expect(out.match(/#EXT-X-STREAM-INF/g)).toHaveLength(1);
    expect(out).not.toContain('AllowVideoStreamCopy=false');
  });
});

describe('a BFF restart mid-film keeps the sound (an update at 03:25 made it answer 410 until the app started over)', () => {
  const multi = { file: '/media/f.mkv', durationSec: 7200, renditions: [{ index: 1, name: 'English', lang: 'eng', isDefault: true, map: 'a:0' }], selected: 1, jfPath: '/Videos/i/master.m3u8', jfQuery: 'x=1', channels: 6, codec: 'eac3' as const, audioIds: new Set([2]) };
  it('round-trips the audio renditions and the subtitle map, but not the ids learned from the init segment', () => {
    const back = playExtraFrom(JSON.stringify(playExtraOf({ multi, subs: { file: '/media/f.mkv', map: { 3: 's:0' } } })));
    expect(back.multi?.renditions).toEqual(multi.renditions);
    expect(back.multi?.jfQuery).toBe('x=1');
    expect(back.multi?.audioIds).toBeUndefined();
    expect(back.subs?.map).toEqual({ 3: 's:0' });
    expect(playExtraFrom('not json')).toEqual({});
    expect(playExtraFrom(undefined)).toEqual({});
  });
  it('a token read back after a restart still has them', () => {
    const db = new DatabaseSync(':memory:');
    const secret = randomBytes(32);
    new SessionStore(db, secret, () => 86_400_000);
    db.prepare("INSERT INTO sessions (id_hash, user_id, username, token_enc, profile, created_at, last_seen) VALUES ('h','u','n','x','{}',0,0)").run();
    type T = StoredPlayToken & Pick<PlayToken, 'multi' | 'subs'>;
    const a = new PlayTokenStore<T>(db, secret, 3_600_000);
    const tok = a.issue({ sid: 's1', itemId: 'i', playSessionId: 'p' });
    a.get(tok)!.multi = multi;
    a.persist(tok, playExtraOf(a.get(tok)!));
    const b = new PlayTokenStore<T>(db, secret, 3_600_000); // the restarted BFF
    b.hydrate = (t) => ({ ...t, ...playExtraFrom(t.extra) });
    expect(b.get(tok)?.multi?.renditions[0].map).toBe('a:0');
    expect(b.get(tok)?.multi?.selected).toBe(1);
  });
  it('an older state DB without the column gets it', () => {
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE play_tokens (tok_hash TEXT PRIMARY KEY, sid_hash TEXT NOT NULL, sid_enc TEXT NOT NULL, item_id TEXT NOT NULL, play_session_id TEXT NOT NULL, head TEXT, exp INTEGER NOT NULL)');
    new PlayTokenStore(db, randomBytes(32), 1000);
    new PlayTokenStore(db, randomBytes(32), 1000); // twice: the second ALTER is a no-op
    const cols = (db.prepare('PRAGMA table_info(play_tokens)').all() as { name: string }[]).map((c) => c.name);
    expect(cols).toContain('extra');
  });
});
