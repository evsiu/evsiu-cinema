// Seerr v3.5.0 fake, following server/routes/{auth,settings/index,user/index}.ts: first Jellyfin sign-in with a
// hostname configures the media server and creates admin #1; later sign-ins must omit the hostname; settings/main
// is merged; libraries come from POST /settings/jellyfin/library/sync; /settings/initialize flips "initialized".
import { randomBytes, randomUUID } from 'node:crypto';
const PLEX_CLIENT_ID = randomUUID();
import { FakeServer, HttpStatus, type FakeReq } from './server.js';
import type { SpecValidator } from '../contract/validator.js';

export function seerrFake(spec: SpecValidator, admin: { user: string; password: string }, jellyfin: { libraries: () => { id: string; name: string }[]; users: () => { id: string; name: string }[] }) {
  const s = new FakeServer('seerr', spec);
  const state = {
    initialized: false,
    sessions: new Set<string>(),
    main: { apiKey: randomBytes(16).toString('base64'), applicationTitle: 'Seerr', applicationUrl: '', defaultPermissions: 32, defaultQuotas: { movie: {}, tv: {} }, hideAvailable: false, localLogin: true, mediaServerLogin: true, mediaServerType: 4, partialRequestsEnabled: true, enableSpecialEpisodes: false, discoverRegion: '', streamingRegion: '', cacheImages: false } as Record<string, any>,
    jellyfin: { name: '', ip: '', port: 8096, useSsl: false, urlBase: '', externalHostname: '', libraries: [] as { id: string; name: string; enabled: boolean }[], serverId: '', apiKey: '' } as Record<string, any>,
    radarr: [] as Record<string, any>[],
    sonarr: [] as Record<string, any>[],
    users: [] as { id: number; email: string; jellyfinUserId?: string; jellyfinUsername?: string; displayName: string; permissions: number; userType: number }[],
  };
  const authed = (r: FakeReq) => r.headers['x-api-key'] === state.main.apiKey || state.sessions.has(r.cookies['connect.sid'] ?? '');
  s.auth = authed;
  ['GET /settings/public', 'POST /auth/jellyfin', 'GET /status'].forEach((k) => s.public.add(k));
  const session = () => {
    const sid = randomBytes(12).toString('hex');
    state.sessions.add(sid);
    return { 'set-cookie': `connect.sid=${sid}; Path=/; HttpOnly` };
  };
  const userJson = (u: (typeof state.users)[number]) => ({ ...u, createdAt: '2026-10-17T00:00:00.000Z', updatedAt: '2026-10-17T00:00:00.000Z', requestCount: 0, avatar: '' });

  s.on('GET', '/settings/public', () => ({ json: { initialized: state.initialized, plexClientIdentifier: PLEX_CLIENT_ID } }));
  s.on('POST', '/auth/jellyfin', (r) => {
    const b = r.json;
    if (b.username !== admin.user || b.password !== admin.password) throw new HttpStatus(401, { message: 'invalid credentials' });
    if (state.jellyfin.ip !== '' && b.hostname) throw new HttpStatus(500, { message: 'Jellyfin hostname already configured' });
    if (state.jellyfin.ip === '' && !b.hostname) throw new HttpStatus(500, { message: 'No hostname provided.' });
    if (b.hostname) {
      Object.assign(state.jellyfin, { ip: b.hostname, port: b.port ?? 8096, urlBase: b.urlBase ?? '', useSsl: b.useSsl ?? false, name: 'evsiu', serverId: 'srv' });
      state.main.mediaServerType = b.serverType;
      const adminJf = jellyfin.users().find((u) => u.name === admin.user);
      state.users.push({ id: 1, email: b.email ?? admin.user, jellyfinUserId: adminJf?.id, jellyfinUsername: admin.user, displayName: admin.user, permissions: 2, userType: 3 });
    }
    return { json: userJson(state.users[0]!), headers: session() };
  });
  s.on('GET', '/settings/main', () => ({ json: state.main }));
  s.on('POST', '/settings/main', (r) => {
    state.main = { ...state.main, ...r.json, defaultQuotas: { ...state.main.defaultQuotas, ...(r.json.defaultQuotas ?? {}) } };
    return { json: state.main };
  });
  s.on('GET', '/settings/jellyfin', () => ({ json: state.jellyfin }));
  s.on('POST', '/settings/jellyfin', (r) => {
    Object.assign(state.jellyfin, r.json);
    return { json: state.jellyfin };
  });
  s.on('GET', '/settings/jellyfin/library', () => ({ json: state.jellyfin.libraries }));
  s.on('POST', '/settings/jellyfin/library/sync', () => {
    const libs = jellyfin.libraries();
    state.jellyfin.libraries = libs.map((l) => ({ id: l.id, name: l.name, enabled: state.jellyfin.libraries.find((x: { id: string }) => x.id === l.id)?.enabled ?? false }));
    return { json: state.jellyfin.libraries };
  });
  s.on('PUT', '/settings/jellyfin/library/{libraryId}', (r) => {
    const l = state.jellyfin.libraries.find((x: { id: string }) => x.id === r.params.libraryId);
    if (!l) throw new HttpStatus(404, { message: 'Library does not exist.' });
    l.enabled = r.json.enabled;
    return { json: l };
  });
  for (const kind of ['radarr', 'sonarr'] as const) {
    const idParam = `${kind}Id`;
    s.on('GET', `/settings/${kind}`, () => ({ json: state[kind] }));
    s.on('POST', `/settings/${kind}`, (r) => {
      const item = { ...r.json, id: state[kind].length };
      if (item.isDefault) for (const x of state[kind]) if (x.is4k === item.is4k) x.isDefault = false;
      state[kind].push(item);
      return { json: item };
    });
    s.on('PUT', `/settings/${kind}/{${idParam}}`, (r) => {
      const i = state[kind].findIndex((x) => String(x.id) === r.params[idParam]);
      if (i < 0) throw new HttpStatus(404);
      state[kind][i] = { ...r.json, id: state[kind][i]!.id };
      return { json: state[kind][i] };
    });
  }
  s.on('GET', '/user', (r) => {
    const take = Number(r.query.get('take') ?? 25);
    const skip = Number(r.query.get('skip') ?? 0);
    const results = state.users.slice(skip, skip + take).map(userJson);
    return { json: { pageInfo: { pages: 1, pageSize: take, results: state.users.length, page: 1 }, results } };
  });
  s.on('POST', '/user/import-from-jellyfin', (r) => {
    const created = [];
    for (const jid of r.json.jellyfinUserIds as string[]) {
      if (state.users.some((u) => u.jellyfinUserId === jid)) continue;
      const ju = jellyfin.users().find((u) => u.id === jid);
      const u = { id: state.users.length + 1, email: `${ju?.name ?? jid}@local`, jellyfinUserId: jid, jellyfinUsername: ju?.name, displayName: ju?.name ?? jid, permissions: state.main.defaultPermissions, userType: 3 };
      state.users.push(u);
      created.push(userJson(u));
    }
    return { json: created };
  });
  s.on('POST', '/user/{userId}/settings/permissions', (r) => {
    const u = state.users.find((x) => String(x.id) === r.params.userId);
    if (!u) throw new HttpStatus(404);
    u.permissions = r.json.permissions;
    return { json: { permissions: u.permissions } };
  });
  s.on('POST', '/settings/initialize', () => {
    state.initialized = true;
    return { json: { initialized: true, plexClientIdentifier: PLEX_CLIENT_ID } };
  });
  return { server: s, state };
}
