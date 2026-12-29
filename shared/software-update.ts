// Settings › Software update: the steps deploy/home/updater.sh goes through, how an update can end, and the words for each.
// The updater writes codes (result.json); the words live here, so every device says the same.

/** the updater's steps, in its order (`progress update K 7` in updater.sh) */
export const UPDATE_STEPS = ['Check for a new version', 'Download', 'Prepare', 'Download the services', 'Restart', 'Start up', 'Connect the services'] as const;
/** the step in which the server goes away and comes back */
export const RESTART_STEP = 5;

export type UpdateState = 'updated' | 'current' | 'later' | 'failed';
export interface UpdateResult {
  at: number;
  state: UpdateState;
  code?: string;
  from?: string;
  to?: string;
}

export const plain = (v?: string): string => (v ?? '').replace(/^v/, '');

const WHY: Record<string, (to: string, from: string) => [string, string]> = {
  'not-ready': (to) => [`Version ${to} is not ready to download yet`, 'The release has been announced, but its files are still being prepared. Please try again later.'],
  offline: () => ['GitHub could not be reached', 'Please check the internet connection of the server and try again.'],
  busy: () => ['GitHub is not answering right now', 'Please try again later.'],
  download: () => ['The download was interrupted', 'Please check the internet connection of the server and try again.'],
  disk: () => ['Not enough free disk space', 'Please free up some space on the server and try again.'],
  signature: (to) => [`Version ${to} could not be verified`, 'The download does not have a valid signature for this release. It was not installed.'],
  check: (to) => [`Version ${to} could not be checked`, 'The signature check did not finish, and the version was not installed. The reason is at the end of the details.'],
  key: () => ['GitHub key refused', 'The saved key has expired or no longer has access. Please enter a new key below.'],
  'key-needed': () => ['GitHub key required', 'This copy of evsiu Media is private. Please enter your GitHub key below to receive updates.'],
  build: (to) => [`Version ${to} could not be built`, 'The reason is at the end of the details.'],
  files: (to) => [`The files of version ${to} could not be put in place`, 'The reason is at the end of the details.'],
  unhealthy: (to, from) => [`Version ${to} did not start correctly`, from ? `The server has been returned to version ${from}.` : 'The server has been returned to the version before.'],
  'wrong-version': (to, from) => [`Version ${to} was not installed`, from ? `The server is still running version ${from}.` : 'The server is still running the version before.'],
  'cut-off': () => ['The update was interrupted', 'The server or its updater stopped before the update had finished. Please try again.'],
};

/** what the page says when an update has ended */
export function resultWords(r: Pick<UpdateResult, 'state' | 'code' | 'from' | 'to'>): { title: string; text: string } {
  const to = plain(r.to);
  const from = plain(r.from);
  if (r.state === 'updated') return { title: to ? `Updated to version ${to}` : 'Update installed', text: '' };
  if (r.state === 'current') return { title: 'No new version found', text: '' };
  const w = r.code ? WHY[r.code]?.(to, from) : undefined;
  const [title, text] = w ?? [to ? `Version ${to} was not installed` : 'The update did not finish', 'The updater stopped without giving a reason.'];
  return { title: title.replace(/ {2,}/g, ' '), text };
}

/** a newer release than the one running (v-prefixed or not) */
export function isNewer(latest?: string, current?: string): boolean {
  if (!latest || !current) return false;
  const [a, b] = [plain(latest).split('.').map(Number), plain(current).split('.').map(Number)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return (a[i] ?? 0) > (b[i] ?? 0);
  return false;
}

const STATES: readonly string[] = ['updated', 'current', 'later', 'failed'];
const VERSION = /^v?\d+\.\d+\.\d+$/;

/** result.json as the updater wrote it, checked field by field */
export function parseResult(raw: unknown): UpdateResult | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const r = raw as Record<string, unknown>;
  if (typeof r.at !== 'number' || !Number.isFinite(r.at) || typeof r.state !== 'string' || !STATES.includes(r.state)) return undefined;
  const v = (x: unknown) => (typeof x === 'string' && VERSION.test(x) ? x : undefined);
  return { at: r.at, state: r.state as UpdateState, code: typeof r.code === 'string' && /^[a-z-]{1,30}$/.test(r.code) ? r.code : undefined, from: v(r.from), to: v(r.to) };
}
