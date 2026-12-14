// Mock-only switch for the "real-shaped quiet day": no game, session or bout is live anywhere and the guide carries no scripted live event,
// the way the real feeds look on an off day. The live mock keeps a game in progress by the clock, which hides every layout that only appears
// when nothing is on (the timeline's empty note, F1 between sessions, "Nothing live right now"). `?mockQuiet=1` turns it on (remembered), `?mockQuiet=0` off.
import { load, save } from '../store';

export function mockQuiet(): boolean {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('mockQuiet');
    if (q === '1' || q === '0') {
      save('mockQuiet', q === '1');
      return q === '1';
    }
  } catch {
    /* no location */
  }
  return load<boolean>('mockQuiet', false) === true;
}

/**
 * Mock-only switch for a day on which the viewer follows teams: `?mockFollow=1` makes the mock profile follow one team in each of four leagues that
 * plays today (the home side of each league's first game), so Sports -> Home's "My teams" row has real cards to lay out (live, upcoming and
 * finished). `?mockFollow=0` turns it off. Remembered; only applies while the profile has not followed anything itself.
 */
export function mockFollow(): boolean {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('mockFollow');
    if (q === '1' || q === '0') {
      save('mockFollow', q === '1');
      return q === '1';
    }
  } catch {
    /* no location */
  }
  return load<boolean>('mockFollow', false) === true;
}

/** Mock-only switch: the batch 17 open-data kinds (live cricket, UFC rounds, Olympic tables) answer `available:false`, as the BFF does when the source is down. `?mockOpenDown=1` turns it on (remembered), `=0` off. */
export function mockOpenDown(): boolean {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('mockOpenDown');
    if (q === '1' || q === '0') {
      save('mockOpenDown', q === '1');
      return q === '1';
    }
  } catch {
    /* no location */
  }
  return load<boolean>('mockOpenDown', false) === true;
}

/**
 * Mock-only switch: sample recordings of games (Sports v2's Games list marks recorded, recording and set-to-record games). On by default in
 * the dev server (import.meta.env.DEV), off in the built demo and its e2e runs, whose specs count the DVR's recordings. `?mockSportsRec=1` turns
 * it on (remembered), `=0` off.
 */
export function mockSportsRec(): boolean {
  try {
    const q = new URLSearchParams(globalThis.location?.search ?? '').get('mockSportsRec');
    if (q === '1' || q === '0') {
      save('mockSportsRec', q === '1');
      return q === '1';
    }
  } catch {
    /* no location */
  }
  const v = load<boolean | null>('mockSportsRec', null);
  return v === null ? !!import.meta.env?.DEV : v === true;
}
