// friends' installs (deploy/home) get what Edison's server has by hand, with no setup: the free channels: the app is started with IPTV on, and every
// IPTV_* value compose passes reads back to the same defaults as an unset one (an empty IPTV_MAX would mean 10 channels)
import { accessSync, constants, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { iptvConfigFromEnv } from '../../server/src/live/iptvorg';
import { companionConfigFromEnv } from '../../server/src/pipeline/companions';
import { loadConfig } from '../../server/src/config';

const compose = readFileSync(resolve(__dirname, '../../deploy/home/compose.yml'), 'utf8');

/** the app's environment as compose gives it with nothing in .env: ${X:-d} -> d */
function appEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const m of compose.matchAll(/^ {6}(IPTV_[A-Z_]+): \$\{[A-Z_]+:-([^}]*)\}$/gm)) env[m[1]!] = m[2]!;
  return env;
}

describe('home install: free live TV out of the box', () => {
  it('turns IPTV on by default', () => {
    expect(appEnv().IPTV_ORG).toBe('on');
    expect(iptvConfigFromEnv(appEnv(), 8080).enabled).toBe(true);
  });
  it('the passed-through values change nothing compared with leaving them unset', () => {
    const { enabled: _a, ...passed } = iptvConfigFromEnv(appEnv(), 8080);
    const { enabled: _b, ...unset } = iptvConfigFromEnv({}, 8080);
    expect(passed).toEqual(unset);
  });
});

describe('home install: the faster-start ffmpeg wrapper', () => {
  it('Jellyfin runs the wrapper from the checkout (read-only), and the file is there and executable', () => {
    expect(compose).toMatch(/JELLYFIN_FFMPEG: \$\{JELLYFIN_FFMPEG:-\/evsiu-ffmpeg\/ffmpeg\}/);
    expect(compose).toMatch(/- \.\.\/truenas\/jellyfin-ffmpeg:\/evsiu-ffmpeg:ro/);
    accessSync(resolve(__dirname, '../../deploy/truenas/jellyfin-ffmpeg/ffmpeg'), constants.X_OK);
  });
  it('ffprobe sits beside it: Jellyfin looks for it there, and without it knows no film\'s length or tracks and converts nothing', () => {
    const f = resolve(__dirname, '../../deploy/truenas/jellyfin-ffmpeg/ffprobe');
    accessSync(f, constants.X_OK);
    const sh = readFileSync(f, 'utf8');
    expect(sh).toMatch(/^REAL=\$\{EVSIU_FF_REALPROBE:-\/usr\/lib\/jellyfin-ffmpeg\/ffprobe\}$/m);
    expect(sh).toMatch(/^exec "\$REAL" "\$@"$/m);
  });
});

describe("home install: evsiu's AltMount build", () => {
  const env = readFileSync(resolve(__dirname, '../../deploy/.env.example'), 'utf8');
  const docker = readFileSync(resolve(__dirname, '../../deploy/altmount/Dockerfile'), 'utf8');
  it('installs and updates take the fixed build (pulled with the key, else built from deploy/altmount)', () => {
    expect(env).toMatch(/^ALTMOUNT_IMAGE=ghcr\.io\/evsiu\/evsiu-cinema-altmount$/m);
    expect(compose).toMatch(/build: \{ context: \.\.\/altmount, args: \{ VERSION: "\$\{ALTMOUNT_TAG\}" \} \}/);
    accessSync(resolve(__dirname, '../../deploy/altmount/evsiu.patch'), constants.R_OK);
  });
  it('the Dockerfile version is the tag installs ask for', () => {
    const tag = /^ALTMOUNT_TAG=(\S+)$/m.exec(env)![1];
    expect(docker).toContain(`ARG VERSION=${tag}`);
  });
});

// 1 Jan 2027: a damaged copy hung stock rclone for ever, and Sonarr's file check with it
describe("home install: evsiu's rclone build", () => {
  const read = (f: string) => readFileSync(resolve(__dirname, '../../deploy', f), 'utf8');
  const tag = /^EVSIU_RCLONE_TAG=(\S+)$/m.exec(read('.env.example'))![1]!;
  it('every install that streams runs the fixed build, never the stock one', () => {
    expect(compose).toContain('image: ${EVSIU_RCLONE_IMAGE:-ghcr.io/evsiu/evsiu-cinema-rclone}:${EVSIU_RCLONE_TAG:?run ./install.sh}');
    expect(compose).toContain('build: { context: ../rclone, args: { VERSION: "${EVSIU_RCLONE_TAG}" } }');
    expect(compose).not.toMatch(/image: rclone\/rclone/);
    expect(read('truenas/ondemand-install.sh')).toContain(`$(pin EVSIU_RCLONE_TAG ${tag})`);
  });
  it('the Dockerfile version is the tag installs ask for, on the same upstream version', () => {
    const docker = read('rclone/Dockerfile');
    expect(docker).toContain(`ARG VERSION=${tag}\n`);
    expect(docker).toContain(`FROM rclone/rclone:${tag.split('-')[0]}\n`);
    expect(read('rclone/evsiu.patch')).toContain('func TestShortRead(');
  });
});

// 14 Dec: the features Edison's server switched on by hand that day reach friends by default
describe('home install: add audio and subtitle languages from the "..." menu', () => {
  const env = readFileSync(resolve(__dirname, '../../deploy/.env.example'), 'utf8');
  const updater = readFileSync(resolve(__dirname, '../../deploy/home/updater.sh'), 'utf8');
  const installer = readFileSync(resolve(__dirname, '../../deploy/home/install.sh'), 'utf8');
  it('add-audio is on, and second copies are looked for where this stack mounts the stream folder', () => {
    expect(compose).toMatch(/^ {6}AUDIO_REQUESTS: \$\{AUDIO_REQUESTS:-on\}$/m);
    const mount = /^ {6}COMPANION_MOUNT: (\S+)$/m.exec(compose)?.[1];
    expect(mount).toBe('/mnt/remote/altmount');
    // the same folder rclone mounts AltMount at, seen by the app through its /mnt/remote volume
    expect(compose).toContain(`exec rclone mount usenet: ${mount}`);
    expect(companionConfigFromEnv({ PROWLARR_URL: 'http://p', PROWLARR_API_KEY: 'k', ALTMOUNT_URL: 'http://a', ALTMOUNT_API_KEY: 'k', COMPANION_MOUNT: mount }).mount).toBe(mount);
  });
  it('Bazarr runs, the app is pointed at it, and setup connects it on installs and updates', () => {
    expect(compose).toMatch(/^ {2}bazarr:$/m);
    expect(compose).toMatch(/image: lscr\.io\/linuxserver\/bazarr:\$\{BAZARR_TAG:\?run \.\/install\.sh\}/);
    expect(env).toMatch(/^BAZARR_TAG=\S+$/m);
    expect(compose).toMatch(/^ {6}BAZARR_URL: http:\/\/bazarr:6767$/m);
    expect(compose).toMatch(/^ {6}BAZARR_API_KEY: \$\{BAZARR_API_KEY:-\}$/m);
    for (const f of [updater, installer]) expect(/^SKIP_SETUP=(.*)$/m.exec(f)?.[1]).not.toMatch(/bazarr/);
    expect(installer).toMatch(/config\/\{[^}]*\bbazarr\b/);
  });
});

describe('home install: watch parties across homes', () => {
  it('uses evsiu\'s relay unless the owner sets another one', () => {
    const relay = /PARTY_RELAY_URL: \$\{PARTY_RELAY_URL:-([^}]*)\}/.exec(compose)?.[1];
    expect(relay).toBe('wss://party.evsiu.com');
    expect(loadConfig({ PARTY_RELAY_URL: relay } as NodeJS.ProcessEnv).partyRelay).toBe(relay);
  });
});

// 26 Dec 2026: a friend's episode sat at "Adding it to the library". Edison's server had been on 1 s since 10 Dec, the installers still said 30 s and
// 10 s. Measured with rclone on a WebDAV source: a new file shows after 30.0 s, 10.1 s and 1.0 s with those three values
describe('every install: a file that has arrived is seen within a second', () => {
  it.each(['deploy/home/compose.yml', 'deploy/compose.yml', 'deploy/truenas/ondemand-install.sh'])('%s mounts the streaming folder with --dir-cache-time 1s', (f) => {
    const all = [...readFileSync(resolve(__dirname, '../..', f), 'utf8').matchAll(/--dir-cache-time[ =](\S+)/g)].map((m) => m[1]);
    expect(all.length).toBeGreaterThan(0);
    expect(new Set(all)).toEqual(new Set(['1s']));
  });
});
