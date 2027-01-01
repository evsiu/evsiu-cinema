// The home stack (deploy/home: a friend's own server) gets the choices that proved best on Edison's server. They lie over
// desired.ts + config/desired.json, which keep describing the bigger stack in ../compose.yml. deploy/PARITY.md lists every
// setting that still differs from Edison's server and why; tests/unit/server-parity.test.ts fails when one is not on that list.
import { randomBytes } from 'node:crypto';
import { type EnvFile, get, setAndPersist } from './env.js';
import { deepMerge, type Desired } from './desired.js';

/** set by deploy/home/compose.yml on the setup container (and by install.sh for its seed run) */
export const isHome = (env: NodeJS.ProcessEnv = process.env): boolean => env.EVSIU_STACK === 'home';

/** the languages Bazarr looks for on Edison's server (deploy/truenas/bazarr-languages.py): the "..." menu can offer any of them */
export const HOME_LANGUAGES = 'en es fr de it pt pb ru ja ko zh zt ar hi tr nl pl sv th vi id he el cs hu ro da fi no uk bg hr sr sk sl ms fa ca lt lv et bn ta is gl sq mk bs'.split(' ');

/** free sources that need no account. Not here: embeddedsubtitles (reads whole films through Usenet), yifysubtitles (its site's
 *  certificate is broken); opensubtitlescom joins when its login is in .env. */
export const HOME_SUBTITLE_PROVIDERS = [
  'gestdown', 'animetosho', 'tvsubtitles', 'supersubtitles', 'subf2m', 'napiprojekt', 'subsynchro', 'subtitlecat', 'wizdom', 'hosszupuska', 'yavkanet',
  'subsunacs', 'subssabbz', 'titrari', 'subtitrarinoi', 'soustitreseu', 'subs4free', 'subs4series', 'greeksubs', 'greeksubtitles',
];

export const HOME = {
  arrTuning: { viaApp: true, redownloadFailed: false, mediaInfo: false, extraFiles: false, rssSyncMinutes: 0 },
  jellyfin: {
    // the app sets a limit away from home for each person (Settings > Streaming quality); a second one here only gets in its way
    remoteBitrateMbps: 0,
    // on the disk: a 4K film being converted keeps 12 minutes of pieces, more than a small memory folder holds
    transcodePath: '/cache/transcodes',
    // the library is on this computer's own disk, so Jellyfin sees a new title (and its subtitles) within seconds
    realtimeMonitor: true,
  },
  seerr: {
    applicationTitle: 'Requests',
    applicationUrl: '',
    quotas: { movie: { limit: 0, days: 7 }, tv: { limit: 0, days: 7 } },
    region: '',
    syncEnabled: false,
  },
  // no solver for Cloudflare-protected torrent sites: a friend's stack is Usenet only (deploy/home/retired.txt)
  prowlarr: { flaresolverrUrl: '' },
  bazarr: { languages: HOME_LANGUAGES, providers: HOME_SUBTITLE_PROVIDERS, everyLanguage: true },
};

export const homeDesired = (d: Desired): Desired => deepMerge(d, HOME);

/** keys the app and the services share that installs from before this version don't have yet */
export function homeKeys(env: EnvFile): string[] {
  if (get(env, 'ARR_WEBHOOK_TOKEN')) return [];
  setAndPersist(env, 'ARR_WEBHOOK_TOKEN', randomBytes(24).toString('hex'));
  return ['ARR_WEBHOOK_TOKEN'];
}
