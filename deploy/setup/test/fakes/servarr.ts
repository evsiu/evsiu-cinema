// Radarr / Sonarr (v3) and Prowlarr (v1) fakes with Servarr semantics: X-Api-Key auth, privacy fields masked as
// "********" on read (and kept when "********" is sent back), provider schema templates with the real field names
// (Radarr/Sonarr/Prowlarr source: *Settings.cs FieldDefinition attributes).
import { FakeServer, HttpStatus, id, type FakeReq } from './server.js';
import type { SpecValidator } from '../contract/validator.js';

type Kind = 'radarr' | 'sonarr' | 'prowlarr';
type Field = { order: number; name: string; label: string; value?: unknown; type: string; advanced: boolean; privacy: string; isFloat: boolean };

const f = (order: number, name: string, value: unknown, privacy = 'normal', type = 'textbox'): Field => ({ order, name, label: name, value, type, advanced: false, privacy, isFloat: false });

function downloadClientSchema(kind: 'radarr' | 'sonarr') {
  const cat = kind === 'radarr' ? 'movie' : 'tv';
  const C = kind === 'radarr' ? 'Movie' : 'Tv';
  return [
    {
      implementation: 'Sabnzbd', implementationName: 'SABnzbd', configContract: 'SabnzbdSettings', protocol: 'usenet', enable: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true, tags: [], presets: [],
      fields: [f(0, 'host', 'localhost'), f(1, 'port', 8080), f(2, 'useSsl', false, 'normal', 'checkbox'), f(3, 'urlBase', ''), f(4, 'apiKey', '', 'apiKey'), f(5, 'username', '', 'userName'), f(6, 'password', '', 'password', 'password'), f(7, `${cat}Category`, kind === 'radarr' ? 'movies' : 'tv'), f(8, `recent${C}Priority`, -100, 'normal', 'select'), f(9, `older${C}Priority`, -100, 'normal', 'select')],
    },
    {
      implementation: 'QBittorrent', implementationName: 'qBittorrent', configContract: 'QBittorrentSettings', protocol: 'torrent', enable: true, priority: 1, removeCompletedDownloads: true, removeFailedDownloads: true, tags: [], presets: [],
      fields: [f(0, 'host', 'localhost'), f(1, 'port', 8080), f(2, 'useSsl', false, 'normal', 'checkbox'), f(3, 'urlBase', ''), f(4, 'apiKey', '', 'apiKey'), f(5, 'username', '', 'userName'), f(6, 'password', '', 'password', 'password'), f(7, `${cat}Category`, kind === 'radarr' ? 'radarr' : 'tv-sonarr'), f(8, `${cat}ImportedCategory`, ''), f(9, `recent${C}Priority`, 0, 'normal', 'select'), f(10, `older${C}Priority`, 0, 'normal', 'select'), f(11, 'initialState', 0, 'normal', 'select'), f(12, 'sequentialOrder', false, 'normal', 'checkbox'), f(13, 'firstAndLast', false, 'normal', 'checkbox'), f(14, 'contentLayout', 0, 'normal', 'select')],
    },
  ];
}

const notificationSchema = () => [
  {
    implementation: 'MediaBrowser', implementationName: 'Emby / Jellyfin', configContract: 'MediaBrowserSettings', tags: [], presets: [],
    fields: [f(0, 'host', ''), f(1, 'port', 8096), f(2, 'useSsl', false, 'normal', 'checkbox'), f(3, 'urlBase', ''), f(4, 'apiKey', '', 'apiKey'), f(5, 'notify', false, 'normal', 'checkbox'), f(6, 'updateLibrary', false, 'normal', 'checkbox'), f(7, 'mapFrom', ''), f(8, 'mapTo', '')],
  },
  webhookSchema(),
];

const webhookSchema = () => ({
  implementation: 'Webhook', implementationName: 'Webhook', configContract: 'WebhookSettings', tags: [], presets: [],
  fields: [f(0, 'url', ''), f(1, 'method', 1, 'normal', 'select'), f(2, 'username', '', 'userName'), f(3, 'password', '', 'password', 'password'), f(4, 'headers', [], 'normal', 'keyValueList')],
});

const appSchema = () => [
  { implementation: 'Radarr', implementationName: 'Radarr', configContract: 'RadarrSettings', syncLevel: 'fullSync', tags: [], presets: [], fields: [f(0, 'prowlarrUrl', 'http://localhost:9696'), f(1, 'baseUrl', 'http://localhost:7878'), f(2, 'apiKey', '', 'apiKey'), f(5, 'syncCategories', [2000, 2010, 2020, 2030, 2040, 2045, 2050, 2060, 2070, 2080, 2090], 'normal', 'select'), f(6, 'syncRejectBlocklistedTorrentHashesWhileGrabbing', false, 'normal', 'checkbox')] },
  { implementation: 'Sonarr', implementationName: 'Sonarr', configContract: 'SonarrSettings', syncLevel: 'fullSync', tags: [], presets: [], fields: [f(0, 'prowlarrUrl', 'http://localhost:9696'), f(1, 'baseUrl', 'http://localhost:8989'), f(2, 'apiKey', '', 'apiKey'), f(5, 'syncCategories', [5000, 5010, 5020, 5030, 5040, 5045, 5050, 5090], 'normal', 'select'), f(6, 'animeSyncCategories', [5070], 'normal', 'select'), f(7, 'syncAnimeStandardFormatSearch', true, 'normal', 'checkbox'), f(8, 'syncRejectBlocklistedTorrentHashesWhileGrabbing', false, 'normal', 'checkbox')] },
];

const proxySchema = () => [
  { implementation: 'FlareSolverr', implementationName: 'FlareSolverr', configContract: 'FlareSolverrSettings', tags: [], presets: [], fields: [f(0, 'host', 'http://localhost:8191/'), f(2, 'requestTimeout', 60)] },
];

/** the one API key the fake indexers accept */
export const GOOD_INDEXER_KEY = 'goodindexerkey00000000000000000000';

const newznab = (name: string, baseUrl: string) => ({
  indexerUrls: [baseUrl], legacyUrls: [], definitionName: 'Newznab', description: 'Newznab is an API search specification for Usenet', language: 'en-US', enable: true, redirect: true,
  supportsRss: true, supportsSearch: true, supportsRedirect: true, supportsPagination: true, appProfileId: 0, protocol: 'usenet', privacy: 'private', priority: 25, downloadClientId: 0, sortName: name.toLowerCase(), name,
  fields: [f(0, 'baseUrl', baseUrl), f(1, 'apiPath', '/api'), f(2, 'apiKey', undefined, 'apiKey'), f(3, 'additionalParameters', undefined), f(4, 'vipExpiration', '')],
  implementationName: 'Newznab', implementation: 'Newznab', configContract: 'NewznabSettings', infoLink: 'https://wiki.servarr.com/prowlarr/supported-indexers#newznab', tags: [], presets: [],
});
const indexerSchema = () => [
  newznab('Generic Newznab', ''),
  newznab('NZBgeek', 'https://api.nzbgeek.info'),
  newznab('DrunkenSlug', 'https://drunkenslug.com'),
  newznab('NZBFinder', 'https://nzbfinder.ws'),
  { ...newznab('The Geeks', 'https://thegeeks.click/'), protocol: 'torrent', implementation: 'Cardigann', definitionName: 'thegeeks' },
];

type Res = Record<string, any> & { id: number; fields?: Field[] };

function mask(r: Res): Res {
  if (!r.fields) return r;
  return { ...r, fields: r.fields.map((x) => (x.privacy !== 'normal' && x.privacy !== 'userName' && x.value ? { ...x, value: '********' } : x)) };
}

function mergeFields(stored: Field[] | undefined, incoming: Field[] | undefined): Field[] {
  const prev = new Map((stored ?? []).map((x) => [x.name, x]));
  return (incoming ?? []).map((x) => (x.value === '********' && prev.has(x.name) ? { ...x, value: prev.get(x.name)!.value } : x));
}

/** what goes to the app is tried while it is saved, forceSave or not, as Radarr and Sonarr do (Install workflow, 26 Dec 2026) */
async function connects(r: Res): Promise<void> {
  const f = Object.fromEntries((r.fields ?? []).map((x) => [x.name, x.value])) as Record<string, any>;
  let res: Promise<Response> | undefined;
  if (r.implementation === 'Sabnzbd' && f.urlBase === '/api/hooks/sab') res = fetch(`http://${f.host}:${f.port}${f.urlBase}/api?mode=version`);
  if (r.implementation === 'Webhook') res = fetch(f.url, { method: 'POST', headers: { 'content-type': 'application/json', ...Object.fromEntries((f.headers ?? []).map((h: { key: string; value: string }) => [h.key, h.value])) }, body: '{"eventType":"Test"}' });
  if (res && !(await res.catch(() => null))?.ok) throw new HttpStatus(400, [{ isWarning: false, errorMessage: 'Unable to connect' }]);
}

export interface ServarrFake {
  server: FakeServer;
  state: { tags: Res[]; rootfolders: Res[]; downloadclients: Res[]; notifications: Res[]; delayprofiles: Res[]; qualityprofiles: Res[]; titles: Res[]; applications: Res[]; indexerproxies: Res[]; indexers: Res[]; mm: Res; naming: Res; dcc: Res; ix: Res };
}

export function servarrFake(kind: Kind, name: string, spec: SpecValidator, apiKey: string, opts: { qualityProfiles?: string[] } = {}): ServarrFake {
  const s = new FakeServer(name, spec);
  const v = kind === 'prowlarr' ? '/api/v1' : '/api/v3';
  const state: ServarrFake['state'] = {
    tags: [],
    rootfolders: [],
    downloadclients: [],
    notifications: [],
    delayprofiles: [{ id: 1, enableUsenet: true, enableTorrent: true, preferredProtocol: 'usenet', usenetDelay: 0, torrentDelay: 0, bypassIfHighestQuality: true, bypassIfAboveCustomFormatScore: false, minimumCustomFormatScore: 0, order: 2147483647, tags: [] }],
    qualityprofiles: [{ id: 1, name: 'Any' }, ...(opts.qualityProfiles ?? []).map((n) => ({ id: id(), name: n }))],
    titles: [],
    applications: [],
    indexerproxies: [],
    indexers: [],
    mm:
      kind === 'radarr'
        ? { id: 1, autoUnmonitorPreviouslyDownloadedMovies: false, recycleBin: '', recycleBinCleanupDays: 7, downloadPropersAndRepacks: 'preferAndUpgrade', createEmptyMovieFolders: false, deleteEmptyFolders: false, fileDate: 'none', rescanAfterRefresh: 'always', autoRenameFolders: false, pathsDefaultStatic: false, setPermissionsLinux: false, chmodFolder: '755', chownGroup: '', skipFreeSpaceCheckWhenImporting: false, minimumFreeSpaceWhenImporting: 100, copyUsingHardlinks: true, useScriptImport: false, scriptImportPath: '', importExtraFiles: false, extraFileExtensions: 'srt', enableMediaInfo: true }
        : { id: 1, autoUnmonitorPreviouslyDownloadedEpisodes: false, recycleBin: '', recycleBinCleanupDays: 7, downloadPropersAndRepacks: 'preferAndUpgrade', createEmptySeriesFolders: false, deleteEmptyFolders: false, fileDate: 'none', rescanAfterRefresh: 'always', setPermissionsLinux: false, chmodFolder: '755', chownGroup: '', episodeTitleRequired: 'always', skipFreeSpaceCheckWhenImporting: false, minimumFreeSpaceWhenImporting: 100, copyUsingHardlinks: true, useScriptImport: false, scriptImportPath: '', importExtraFiles: false, extraFileExtensions: 'srt', enableMediaInfo: true },
    naming:
      kind === 'radarr'
        ? { id: 1, renameMovies: false, replaceIllegalCharacters: true, colonReplacementFormat: 'delete', standardMovieFormat: '{Movie Title} ({Release Year}) {Quality Full}', movieFolderFormat: '{Movie Title} ({Release Year})' }
        : { id: 1, renameEpisodes: false, replaceIllegalCharacters: true, colonReplacementFormat: 0, customColonReplacementFormat: '', multiEpisodeStyle: 0, standardEpisodeFormat: '{Series Title} - S{season:00}E{episode:00} - {Episode Title} {Quality Full}', dailyEpisodeFormat: '{Series Title} - {Air-Date} - {Episode Title} {Quality Full}', animeEpisodeFormat: '{Series Title} - S{season:00}E{episode:00} - {Episode Title} {Quality Full}', seriesFolderFormat: '{Series Title}', seasonFolderFormat: 'Season {season}', specialsFolderFormat: 'Specials' },
    ix: { id: 1, minimumAge: 0, maximumSize: 0, retention: 0, rssSyncInterval: kind === 'radarr' ? 30 : 15 },
    dcc: kind === 'radarr' ? { id: 1, downloadClientWorkingFolders: '_UNPACK_|_FAILED_', enableCompletedDownloadHandling: true, checkForFinishedDownloadInterval: 1, autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: true } : { id: 1, downloadClientWorkingFolders: '_UNPACK_|_FAILED_', enableCompletedDownloadHandling: true, autoRedownloadFailed: true, autoRedownloadFailedFromInteractiveSearch: true },
  };
  s.auth = (r: FakeReq) => r.headers['x-api-key'] === apiKey;

  const collection = (path: string, list: Res[], o: { maskFields?: boolean; schema?: () => Res[] | Record<string, unknown>[] } = {}) => {
    s.on('GET', `${v}/${path}`, () => ({ json: list.map((x) => (o.maskFields ? mask(x) : x)) }));
    s.on('POST', `${v}/${path}`, async (r) => {
      const item = { ...r.json, id: id() } as Res;
      await connects(item);
      if (path === 'tag' && list.some((t) => t.label === item.label)) throw new HttpStatus(400, [{ errorMessage: 'tag exists' }]);
      list.push(item);
      return { json: o.maskFields ? mask(item) : item };
    });
    if (spec.ops.some((x) => x.key === `PUT ${v}/${path}/{id}`)) {
      s.on('PUT', `${v}/${path}/{id}`, async (r) => {
        const i = list.findIndex((x) => String(x.id) === r.params.id);
        if (i < 0) throw new HttpStatus(404);
        await connects(r.json as Res);
        const next = { ...r.json, id: list[i]!.id } as Res;
        if (next.fields) next.fields = mergeFields(list[i]!.fields, next.fields);
        list[i] = next;
        return { json: o.maskFields ? mask(next) : next };
      });
    }
    if (['downloadclient', 'indexerproxy'].includes(path) && spec.ops.some((x) => x.key === `DELETE ${v}/${path}/{id}`)) {
      s.on('DELETE', `${v}/${path}/{id}`, (r) => {
        const i = list.findIndex((x) => String(x.id) === r.params.id);
        if (i < 0) throw new HttpStatus(404);
        list.splice(i, 1);
        return { text: '' };
      });
    }
    if (o.schema) s.on('GET', `${v}/${path}/schema`, () => ({ json: o.schema!() }));
  };
  collection('tag', state.tags);
  if (kind === 'prowlarr') {
    s.on('GET', `${v}/system/status`, () => ({ json: { appName: 'Prowlarr', version: '2.6.5.5623' } }));
    collection('applications', state.applications, { maskFields: true, schema: appSchema });
    collection('indexerproxy', state.indexerproxies, { maskFields: true, schema: proxySchema });
    collection('indexer', state.indexers);
    // indexer definitions as Prowlarr 3.1 lists them (live schema read 11 Dec 2026); saving tests the key like Prowlarr does
    s.on('GET', `${v}/indexer/schema`, () => ({ json: indexerSchema() }));
    s.on('GET', `${v}/appprofile`, () => ({ json: [{ id: 1, name: 'Standard', enableRss: true, enableAutomaticSearch: true, enableInteractiveSearch: true, minimumSeeders: 1 }] }));
    s.on('POST', `${v}/indexer`, (r) => {
      const key = (r.json.fields ?? []).find((x: Field) => x.name === 'apiKey')?.value;
      if (r.query.get('forceSave') !== 'true' && key !== GOOD_INDEXER_KEY) throw new HttpStatus(400, [{ isWarning: false, propertyName: '', errorMessage: 'Unable to connect to indexer. Unexpected response status NotFound code from indexer request', severity: 'error' }]);
      const item = { ...r.json, id: id() } as Res;
      state.indexers.push(item);
      return { json: item };
    });
    return { server: s, state };
  }
  s.on('GET', `${v}/system/status`, () => ({ json: { appName: kind === 'radarr' ? 'Radarr' : 'Sonarr', version: kind === 'radarr' ? '6.4.4.10685' : '4.0.20.3014' } }));
  s.on('GET', `${v}/rootfolder`, () => ({ json: state.rootfolders }));
  s.on('POST', `${v}/rootfolder`, (r) => {
    const item = { id: id(), path: r.json.path, accessible: true, freeSpace: 1e13, unmappedFolders: [] };
    state.rootfolders.push(item);
    return { json: item };
  });
  collection('downloadclient', state.downloadclients, { maskFields: true, schema: () => downloadClientSchema(kind) });
  collection('notification', state.notifications, { maskFields: true, schema: notificationSchema });
  s.on('GET', `${v}/delayprofile`, () => ({ json: state.delayprofiles }));
  s.on('PUT', `${v}/delayprofile/{id}`, (r) => {
    const i = state.delayprofiles.findIndex((x) => String(x.id) === r.params.id);
    state.delayprofiles[i] = { ...r.json, id: state.delayprofiles[i]!.id };
    return { json: state.delayprofiles[i] };
  });
  const singleton = (path: string, key: 'mm' | 'naming' | 'dcc' | 'ix') => {
    s.on('GET', `${v}/${path}`, () => ({ json: state[key] }));
    s.on('PUT', `${v}/${path}/{id}`, (r) => {
      state[key] = { ...state[key], ...r.json, id: state[key].id };
      return { json: state[key] };
    });
  };
  singleton('config/mediamanagement', 'mm');
  singleton('config/naming', 'naming');
  singleton('config/downloadclient', 'dcc');
  singleton('config/indexer', 'ix');
  s.on('GET', `${v}/qualityprofile`, () => ({ json: state.qualityprofiles }));
  const titles = kind === 'radarr' ? 'movie' : 'series';
  s.on('GET', `${v}/${titles}`, () => ({ json: state.titles }));
  s.on('PUT', `${v}/${titles}/editor`, (r) => {
    const ids = (kind === 'radarr' ? r.json.movieIds : r.json.seriesIds) as number[];
    for (const t of state.titles) if (ids.includes(t.id)) t.qualityProfileId = r.json.qualityProfileId;
    return { json: state.titles.filter((t) => ids.includes(t.id)) };
  });
  return { server: s, state };
}
