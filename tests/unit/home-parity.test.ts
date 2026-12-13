// friends' installs (deploy/home) get what Edison's server has by hand, with no setup: the free channels: the app is started with IPTV on, and every
// IPTV_* value compose passes reads back to the same defaults as an unset one (an empty IPTV_MAX would mean 10 channels)
import { accessSync, constants, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { iptvConfigFromEnv } from '../../server/src/live/iptvorg';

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
