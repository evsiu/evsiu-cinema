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
}

const url = (env: string, placeholder: string): SetupField => ({ env, label: 'Address', kind: 'url', placeholder });
const key = (env: string, label = 'API key'): SetupField => ({ env, label, kind: 'secret' });

export const SETUP_GROUPS: SetupGroup[] = [
  { id: 'jellyfin', label: 'Jellyfin', about: 'Your library and playback', required: true, help: 'https://jellyfin.org/docs/general/server/configuration/#api-keys', fields: [url('JELLYFIN_URL', 'http://jellyfin:8096'), key('JELLYFIN_API_KEY')], testable: true },
  { id: 'seerr', label: 'Seerr', about: 'Requests', required: true, help: 'https://docs.seerr.dev', fields: [url('SEERR_URL', 'http://seerr:5055'), key('SEERR_API_KEY')], testable: true },
  { id: 'tmdb', label: 'TMDB', about: 'Artwork, logos and title details (free)', required: true, help: 'https://www.themoviedb.org/settings/api', fields: [key('TMDB_READ_TOKEN', 'API Read Access Token (the long one)')], testable: true },
  { id: 'radarr', label: 'Radarr', about: 'Movies', required: true, fields: [url('RADARR_URL', 'http://radarr:7878'), key('RADARR_API_KEY')], testable: true },
  { id: 'sonarr', label: 'Sonarr', about: 'Shows', required: true, fields: [url('SONARR_URL', 'http://sonarr:8989'), key('SONARR_API_KEY')], testable: true },
  { id: 'prowlarr', label: 'Prowlarr', about: 'Holds your Usenet indexer (e.g. NZBgeek), added in Prowlarr', help: 'https://wiki.servarr.com/prowlarr/indexers', fields: [url('PROWLARR_URL', 'http://prowlarr:9696'), key('PROWLARR_API_KEY')], testable: true },
  { id: 'usenet', label: 'Usenet provider', about: 'Your paid Usenet account (e.g. Newshosting): from its welcome email', fields: [{ env: 'NNTP_HOST', label: 'Server address', kind: 'text', placeholder: 'news.newshosting.com' }, { env: 'NNTP_PORT', label: 'Port', kind: 'text', placeholder: '563' }, { env: 'NNTP_USER', label: 'User name', kind: 'text' }, key('NNTP_PASS', 'Password')], testable: true },
  { id: 'altmount', label: 'AltMount', about: 'Streams from Usenet', fields: [url('ALTMOUNT_URL', 'http://altmount:8080'), key('ALTMOUNT_API_KEY')], testable: true },
  { id: 'sportarr', label: 'Sportarr', about: 'Sports replays', fields: [url('SPORTARR_URL', 'http://sportarr:1867'), key('SPORTARR_API_KEY')], testable: true },
  { id: 'remote', label: 'Web address', about: 'Used in invite links', fields: [{ env: 'PUBLIC_URL', label: 'Address', kind: 'url', placeholder: 'https://media.example.com' }], testable: false },
  // a watch party with another home works when both servers use the same relay: copy the address from the friend you watch with
  { id: 'party', label: 'Watch party', about: 'Watch with other homes. Use the same relay as the people you watch with.', help: 'https://klipy.com/developers', fields: [{ env: 'PARTY_RELAY_URL', label: 'Relay address', kind: 'url', placeholder: 'wss://party-relay.example.workers.dev', schemes: ['wss:', 'ws:'] }, key('KLIPY_API_KEY', 'KLIPY key for GIFs (free)')], testable: false },
  { id: 'alerts', label: 'Alerts', about: 'Phone alerts through ntfy', help: 'https://docs.ntfy.sh', fields: [{ env: 'NTFY_TOPIC', label: 'Topic', kind: 'text' }, key('NTFY_TOKEN', 'Token')], testable: false },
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
  return v;
}
