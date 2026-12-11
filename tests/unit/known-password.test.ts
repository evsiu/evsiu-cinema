import { afterEach, describe, expect, it } from 'vitest';
import { knownPassword } from '../../server/src/upstream/jellyfin';

// Home installs: Jellyfin 12 refuses an empty admin password, so the app signs in for the installer's admin (one tap).
describe('knownPassword', () => {
  const keep = { u: process.env.JELLYFIN_ADMIN_USER, p: process.env.JELLYFIN_ADMIN_PASSWORD };
  afterEach(() => {
    process.env.JELLYFIN_ADMIN_USER = keep.u;
    process.env.JELLYFIN_ADMIN_PASSWORD = keep.p;
    if (keep.u === undefined) delete process.env.JELLYFIN_ADMIN_USER;
    if (keep.p === undefined) delete process.env.JELLYFIN_ADMIN_PASSWORD;
  });
  it('is nobody when the env is unset (the main NAS stack)', () => {
    delete process.env.JELLYFIN_ADMIN_USER;
    delete process.env.JELLYFIN_ADMIN_PASSWORD;
    expect(knownPassword('admin')).toBeUndefined();
  });
  it('is the admin only, by name, any case', () => {
    process.env.JELLYFIN_ADMIN_USER = 'Friend';
    process.env.JELLYFIN_ADMIN_PASSWORD = 'pw-123';
    expect(knownPassword('friend')).toBe('pw-123');
    expect(knownPassword('kid')).toBeUndefined();
  });
  it('needs both values', () => {
    process.env.JELLYFIN_ADMIN_USER = 'friend';
    process.env.JELLYFIN_ADMIN_PASSWORD = '';
    expect(knownPassword('friend')).toBeUndefined();
  });
});
