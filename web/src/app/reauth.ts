// Round 10: "Your session ended" is never a dead end. When the BFF answers 401 `session_ended` (signed out elsewhere,
// the password changed, idle for SESSION_IDLE_DAYS — an update or a restart no longer does it: sessions are durable),
// LiveSource signs the same profile in again in place:
//   • a profile without a PIN or password: silently, and the request is retried;
//   • a PIN / password profile: this store asks the ReauthSheet (components/ReauthSheet.tsx) to show an inline PIN pad
//     or password field over the current page — the route, scroll and player state stay — and the request is retried
//     once it signs in. "Switch profile" in the sheet is the only way to the profile picker.
// Requests made in the background (progress reports, notification sync, the typeahead index) never open the sheet, and
// while the player is on screen only the player's own (re)start does — 8C recovery re-creates the play when the
// stream itself fails, and that is when the sheet may ask.
import type { Profile } from '../../../shared/types';

export interface ReauthAsk {
  profile: Profile;
  kind: 'pin' | 'password';
  /** the last attempt's error (wrong PIN, locked) */
  error?: string;
  /** the secret, or null = give up (switch profile) */
  answer: (secret: string | null) => void;
}

let current: ReauthAsk | null = null;
/** the video player is on screen: only its own (re)start may ask — a background request never covers the film */
let players = 0;
const subs = new Set<(a: ReauthAsk | null) => void>();
const emit = () => subs.forEach((f) => f(current));

export const reauth = {
  subscribe(f: (a: ReauthAsk | null) => void): () => void {
    subs.add(f);
    f(current);
    return () => void subs.delete(f);
  },
  /** show the sheet (or update its error) and wait for the PIN / password; null when the person gives up */
  ask(profile: Profile, kind: 'pin' | 'password', error?: string): Promise<string | null> {
    return new Promise((resolve) => {
      current = {
        profile, kind, error,
        answer: (secret) => {
          current = null;
          emit();
          resolve(secret);
        },
      };
      emit();
    });
  },
  /** close without an answer (the source gave up for another reason) */
  close(): void {
    if (!current) return;
    const a = current;
    a.answer(null);
  },
  get open(): boolean {
    return !!current;
  },
  /** VideoPlayer mount / unmount */
  playerOpen(on: boolean): void {
    players = Math.max(0, players + (on ? 1 : -1));
  },
  get playing(): boolean {
    return players > 0;
  },
};
