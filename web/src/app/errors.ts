// What an error means to the person holding the remote (round 8, audit P1-12). Raw messages never reach the screen:
// they can carry internal ids ("Title does-not-exist not found") or server wording. Kids profiles get their own,
// friendlier policy line. Used by ErrorNote (components/ui.tsx); tests/unit/ui-foundations.test.ts.

export type ErrorKind = 'blocked' | 'missing' | 'offline' | 'session' | 'other';

export function friendlyError(error: Error | undefined, kids = false): { kind: ErrorKind; title: string; body: string } {
  const status = (error as { status?: number } | undefined)?.status;
  const msg = error?.message ?? '';
  // away from home without Tailscale / Cloudflare Access: the server refuses the profile list (hardening, server/src/app.ts)
  if (/outside your home network|only reachable through/i.test(msg))
    return { kind: 'blocked', title: 'You’re away from home', body: 'Turn on Tailscale on this device (or join your home Wi-Fi), then try again.' };
  if (status === 403 || /not available on this profile|not allowed|blocked/i.test(msg))
    return kids
      ? { kind: 'blocked', title: 'That one’s not for now', body: 'It’s not available on this profile. Ask a grown-up, or pick something fun from Home.' }
      : { kind: 'blocked', title: 'Not available on this profile', body: 'This profile’s settings hide this title. Switch profiles to watch it.' };
  if (status === 404 || /not found|unknown/i.test(msg))
    return { kind: 'missing', title: 'We couldn’t find that', body: kids ? 'It might have moved. Let’s go back and find something fun.' : 'It may have been removed from the library, or the link is out of date.' };
  if (status === 401 || /session expired/i.test(msg)) return { kind: 'session', title: 'Your session ended', body: 'Choose your profile again to carry on.' };
  if (/failed to fetch|network|timeout|abort|offline|load failed/i.test(msg) || (status !== undefined && status >= 500))
    return { kind: 'offline', title: 'Can’t reach your cinema', body: 'The server didn’t answer. Check the connection, then try again.' };
  return { kind: 'other', title: 'Something went wrong', body: kids ? 'Let’s go back and try something else.' : 'That didn’t load. Try again, or go back.' };
}
