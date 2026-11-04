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
