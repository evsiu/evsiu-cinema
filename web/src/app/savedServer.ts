// First run of the packaged TV app: which evsiu Media server to use. The TV must reach the BFF on the home network
// (LAN IP, or media.evsiu.com resolved to the NPM LAN address by split-horizon DNS) — never through the Cloudflare
// tunnel, which would push every stream through the home upload and isn't allowed for video.

export const KEY = 'evsiu.server';

export function savedServer(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function forgetServer(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}
