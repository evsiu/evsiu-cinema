// The Cast receiver profile on its own, so the data layer (LiveSource, first-load path) can name it without pulling
// the whole Cast sender (player/cast.ts) into the initial bundle: that one stays in the Player chunk.
import { capsFromProbe, type MediaCaps } from '../../../shared/quality/caps';

/** a conservative profile every Cast receiver plays (1080p Chromecast 3rd gen and up) */
export const CAST_CAPS: MediaCaps = { ...capsFromProbe('generic', { h264: true, aac: true, nativeHls: true, uhd: false }), nativeHls: true };
