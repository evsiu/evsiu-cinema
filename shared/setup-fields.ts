// The keys and addresses an admin can enter on Settings > Setup. Each one is an environment variable the server already
// reads; a value saved on the page overrides the environment on the next start (server/src/setup/store.ts).
// Order here is the order on the page. Kept short on purpose: everything else has a working default.

export type FieldKind = 'url' | 'secret' | 'text';

export interface SetupField {
  /** the environment variable it sets */
  env: string;
  label: string;
  kind: FieldKind;
  /** shown greyed in the empty box */
  placeholder?: string;
  /** has a working default or is extra: the row counts as set up without it */
  optional?: boolean;
  /** an address that must use these schemes instead of http(s) (the watch-party relay is a WebSocket) */
  schemes?: readonly ('ws:' | 'wss:')[];
}

export interface SetupGroup {
  id: string;
  label: string;
  /** one short line under the name */
  about: string;
  /** where to get the key (opens in a new tab) */
  help?: string;
  /** needed for the app to work at all */
  required?: boolean;
  fields: SetupField[];
  /** has a Test button (server/src/setup/tests.ts) */
  testable: boolean;
  /** short numbered steps shown when the row is open: where each value comes from and where it goes */
  steps?: string[];
}

const url = (env: string, placeholder: string): SetupField => ({ env, label: 'Address', kind: 'url', placeholder });
const key = (env: string, label = 'API key'): SetupField => ({ env, label, kind: 'secret' });

export const SETUP_GROUPS: SetupGroup[] = [
  { id: 'jellyfin', label: 'Jellyfin', about: 'Your library and playback', required: true, help: 'https://jellyfin.org/docs/general/server/configuration/#api-keys', fields: [url('JELLYFIN_URL', 'http://jellyfin:8096'), key('JELLYFIN_API_KEY')], testable: true, steps: ['Open Jellyfin (this computer\'s address, port 8096) and sign in as the admin.', 'Dashboard › API Keys › +, name it evsiu, copy the key.', 'Address: http://jellyfin:8096 on a home install. Paste the key, then Test.'] },
  { id: 'seerr', label: 'Seerr', about: 'Requests', required: true, help: 'https://docs.seerr.dev', fields: [url('SEERR_URL', 'http://seerr:5055'), key('SEERR_API_KEY')], testable: true, steps: ['Open Seerr (port 5055) and sign in.', 'Settings › General › API Key: copy it.', 'Address: http://seerr:5055 on a home install. Paste the key, then Test.'] },
  { id: 'tmdb', label: 'TMDB', about: 'Artwork, logos and title details (free)', required: true, help: 'https://www.themoviedb.org/settings/api', fields: [key('TMDB_READ_TOKEN', 'API Read Access Token (the long one)')], testable: true, steps: ['Make a free account at themoviedb.org.', 'Settings › API › request a key (Personal use).', 'Copy the API Read Access Token (the long one, not the short API key), paste it, then Test.'] },
  { id: 'radarr', label: 'Radarr', about: 'Movies', required: true, fields: [url('RADARR_URL', 'http://radarr:7878'), key('RADARR_API_KEY')], testable: true, steps: ['Open Radarr (port 7878).', 'Settings › General › Security › API Key: copy it.', 'Address: http://radarr:7878 on a home install. Paste the key, then Test.'] },
  { id: 'sonarr', label: 'Sonarr', about: 'Shows', required: true, fields: [url('SONARR_URL', 'http://sonarr:8989'), key('SONARR_API_KEY')], testable: true, steps: ['Open Sonarr (port 8989).', 'Settings › General › Security › API Key: copy it.', 'Address: http://sonarr:8989 on a home install. Paste the key, then Test.'] },
  { id: 'prowlarr', label: 'Prowlarr', about: 'Holds your Usenet indexer (e.g. NZBgeek), added in Prowlarr', help: 'https://wiki.servarr.com/prowlarr/indexers', fields: [url('PROWLARR_URL', 'http://prowlarr:9696'), key('PROWLARR_API_KEY')], testable: true, steps: ['Open Prowlarr (port 9696). Settings › General › API Key: copy it.', 'Address: http://prowlarr:9696 on a home install. Paste the key, then Test.', 'Your indexer (e.g. NZBgeek) goes in the Usenet indexer row below.'] },
  { id: 'indexer', label: 'Usenet indexer', about: 'Finds the releases (e.g. NZBgeek): saved straight into Prowlarr', fields: [{ env: 'USENET_INDEXER_NAME', label: 'Indexer name', kind: 'text', placeholder: 'NZBgeek' }, key('USENET_INDEXER_API_KEY')], testable: true, steps: ['Sign in on your indexer\'s website (e.g. nzbgeek.info; the API needs a paid membership).', 'Open your account page (NZBgeek: Profile › API) and copy the API key.', 'Type the indexer\'s name exactly (NZBgeek, DrunkenSlug, NZBFinder…) or its web address, paste the key, then Test and Add. Add puts it in Prowlarr, which passes it to Radarr and Sonarr.', 'Add as many as you like: each one finds copies the others miss.'] },
  { id: 'usenet', label: 'Usenet provider', about: 'Your paid Usenet account (e.g. Newshosting): from its welcome email', fields: [{ env: 'NNTP_HOST', label: 'Server address', kind: 'text', placeholder: 'news.newshosting.com' }, { env: 'NNTP_PORT', label: 'Port', kind: 'text', placeholder: '563', optional: true }, { env: 'NNTP_USER', label: 'User name', kind: 'text' }, key('NNTP_PASS', 'Password'), { env: 'USENET_CONNECTIONS', label: 'Connections', kind: 'text', placeholder: '20', optional: true }], testable: true, steps: ['Use the welcome email from your Usenet provider (e.g. Newshosting), not your indexer.', 'Server address, port 563, your user name and password go here, then Test.', 'Connections: 20 is plenty, never more than your plan allows.', 'Save also sends it to AltMount, which plays from it, within a minute (home installs). The line under these steps says when it is done.', 'Have a second provider (another backbone or a block account)? Add another provider puts it straight into AltMount. As a backup it only fills pieces the first one lost.'] },
  { id: 'altmount', label: 'AltMount', about: 'Streams from Usenet', fields: [url('ALTMOUNT_URL', 'http://altmount:8080'), key('ALTMOUNT_API_KEY')], testable: true, steps: ['Address: http://altmount:8080 on a home install.', 'The key is ALTMOUNT_API_KEY in deploy/home/.env (the installer made it). Paste it, then Test.'] },
  { id: 'sportarr', label: 'Sportarr', about: 'Sports replays', fields: [url('SPORTARR_URL', 'http://sportarr:1867'), key('SPORTARR_API_KEY')], testable: true, steps: ['Open Sportarr. Settings › General › API Key: copy it.', 'Paste the address and key, then Test.'] },
  { id: 'remote', label: 'Web address', about: 'Used in invite links', fields: [{ env: 'PUBLIC_URL', label: 'Address', kind: 'url', placeholder: 'https://media.example.com' }], testable: false, steps: ['Only needed if people open the app from outside your home by a web address.', 'Type that address (e.g. your Tailscale or own domain address). Invite links use it.'] },
  // a watch party with another home works when both servers use the same relay: copy the address from the friend you watch with
  { id: 'party', label: 'Watch party', about: 'Watch with other homes. Use the same relay as the people you watch with.', help: 'https://klipy.com/developers', fields: [{ env: 'PARTY_RELAY_URL', label: 'Relay address', kind: 'url', placeholder: 'wss://party-relay.example.workers.dev', schemes: ['wss:', 'ws:'] }, { ...key('KLIPY_API_KEY', 'KLIPY key for GIFs (free)'), optional: true }], testable: false, steps: ['Nothing to do to watch with other evsiu homes: their relay is set. Only if the people you watch with use another relay, paste their address.', 'For GIFs, make a free key at klipy.com/developers and paste it (optional).'] },
  { id: 'alerts', label: 'Alerts', about: 'Phone alerts through ntfy', help: 'https://docs.ntfy.sh', fields: [{ env: 'NTFY_TOPIC', label: 'Topic', kind: 'text' }, { ...key('NTFY_TOKEN', 'Token'), optional: true }], testable: false, steps: ['Install the ntfy app on your phone and subscribe to a topic name only you know.', 'Type that topic here. A token is only needed for your own ntfy server.'] },
];

export const SETUP_FIELDS: ReadonlyMap<string, SetupField> = new Map(SETUP_GROUPS.flatMap((g) => g.fields.map((f) => [f.env, f] as const)));

/** what the page may show of a stored value: an address in full, a secret never (at most its last 4 characters) */
export function hint(f: SetupField, value: string | undefined): string | undefined {
  if (!value) return undefined;
  if (f.kind !== 'secret') return value;
  return value.length >= 16 ? value.slice(-4) : undefined;
}

/** a value an admin typed: trimmed, bounded, single line; addresses must be http(s) */
export function cleanValue(f: SetupField, raw: unknown): string {
  if (typeof raw !== 'string') throw new Error(`${f.label}: text expected`);
  const v = raw.trim();
  if (!v) throw new Error(`${f.label}: empty`);
  if (v.length > 2048) throw new Error(`${f.label}: too long`);
  if (/[\x00-\x1f\x7f]/.test(v)) throw new Error(`${f.label}: one line only`);
  if (f.kind === 'url') {
    let u: URL;
    try {
      u = new URL(v);
    } catch {
      throw new Error(`${f.label}: not a web address`);
    }
    if (f.schemes) {
      if (!(f.schemes as readonly string[]).includes(u.protocol)) throw new Error(`${f.label}: must start with wss://`);
      if (u.search || u.hash) throw new Error(`${f.label}: just the address, nothing after ? or #`);
    } else if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`${f.label}: must start with http:// or https://`);
    if (u.username || u.password) throw new Error(`${f.label}: put the key in its own box, not in the address`);
    return v.replace(/\/+$/, '');
  }
  if (f.env === 'NNTP_PORT' && !/^\d{1,5}$/.test(v)) throw new Error('Port: a number');
  if (f.env === 'USENET_CONNECTIONS' && !(/^\d{1,3}$/.test(v) && +v >= 1 && +v <= 100)) throw new Error('Connections: a number from 1 to 100');
  return v;
}
