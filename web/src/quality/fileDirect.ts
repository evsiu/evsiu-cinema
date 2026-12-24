// A film's file (MKV) played as it is by the TV's own player (LG webOS, shared/quality/caps.ts webOsCaps). Every LG says it plays them and
// a page can't ask, so the TV is believed until it fails: a TV that never played one and refused one gets its films repackaged for a month
// (the picture and sound stay the same, the server does the work), then it is asked again. After the first one that played, a failure is
// that file's own and changes nothing for the others.
import type { MediaCaps } from '../../../shared/quality/caps';

const KEY = 'evsiu.fileDirect';
const AGAIN_MS = 30 * 86_400_000;
type Kv = Pick<Storage, 'getItem' | 'setItem'>;
const store = (): Kv | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};
let mem: string | null = null;

/** a file played as it is for a while (ok), or didn't start */
export function noteFileDirect(ok: boolean, kv: Kv | null = store(), now = Date.now()): void {
  const was = kv?.getItem(KEY) ?? mem;
  if (was === 'ok') return;
  mem = ok ? 'ok' : `no:${now}`;
  try {
    kv?.setItem(KEY, mem);
  } catch {
    /* full or private: for this page only */
  }
}
export function fileDirectOff(kv: Kv | null = store(), now = Date.now()): boolean {
  const v = kv?.getItem(KEY) ?? mem;
  return !!v?.startsWith('no:') && now - Number(v.slice(3)) < AGAIN_MS;
}
export const withoutFiles = (c: MediaCaps): MediaCaps => ({ ...c, containers: c.containers.filter((x) => x !== 'mkv') });
