import { describe, expect, it } from 'vitest';
import { buildApp } from '../../server/src/app';
import { loadConfig } from '../../server/src/config';

process.env.NODE_ENV = 'test';

describe('BFF basics', () => {
  it('MODE=mock exposes /api/config + /healthz and 404s the live API', async () => {
    const { app } = await buildApp(loadConfig({ MODE: 'mock', WEB_DIR: '/nonexistent' }));
    expect((await app.inject('/api/config')).json()).toMatchObject({ mode: 'mock', seerr: false });
    expect((await app.inject('/healthz')).json()).toMatchObject({ ok: true, mode: 'mock' }); // round 9: + images self-test
    expect((await app.inject('/api/home')).statusCode).toBe(404);
    await app.close();
  });
  it('CORS for packaged Tizen apps (origin "null") only when configured', async () => {
    const { app } = await buildApp(loadConfig({ MODE: 'mock', WEB_DIR: '/nonexistent', CORS_ORIGINS: 'null,https://tv.example' }));
    const pre = await app.inject({ method: 'OPTIONS', url: '/api/config', headers: { origin: 'null', 'access-control-request-method': 'GET' } });
    expect(pre.statusCode).toBe(204);
    expect(pre.headers['access-control-allow-origin']).toBe('null');
    expect(String(pre.headers['access-control-allow-headers'])).toContain('x-evsiu-session');
    const other = await app.inject({ method: 'GET', url: '/api/config', headers: { origin: 'https://evil.example' } });
    expect(other.headers['access-control-allow-origin']).toBeUndefined();
    await app.close();
  });
  it('MODE=live refuses to start without Jellyfin credentials, or with Seerr URL but no key', () => {
    expect(() => loadConfig({ MODE: 'live' })).toThrow(/JELLYFIN_API_KEY/);
    expect(() => loadConfig({ MODE: 'live', JELLYFIN_API_KEY: 'k', SEERR_URL: 'http://seerr:5055' })).toThrow(/SEERR_API_KEY/);
    expect(loadConfig({ MODE: 'live', JELLYFIN_API_KEY: 'k', SEERR_USER_MAP: 'Edison:1, Kids:3' }).seerrUserMap).toEqual({ edison: 1, kids: 3 });
  });
});
