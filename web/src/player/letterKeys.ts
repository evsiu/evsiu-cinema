// The keyboard letters of the web player, the ones every video site uses (a remote sends none of them). "?" lists them.
export type LetterAct = { do: 'play' | 'mute' | 'full' | 'subs' | 'help' } | { do: 'skip'; sec: number } | { do: 'jump'; at: number };

export function letterAct(e: { key?: string; repeat?: boolean }, live: boolean): LetterAct | null {
  const k = (e.key ?? '').length === 1 ? e.key!.toLowerCase() : '';
  if (!k) return null;
  if (k === 'j' || k === 'l') return { do: 'skip', sec: k === 'j' ? -10 : 10 };
  if (e.repeat) return null; // a held M must not flicker the sound
  if (k === 'k') return { do: 'play' };
  if (k === 'm') return { do: 'mute' };
  if (k === 'f') return { do: 'full' };
  if (k === 'c') return { do: 'subs' };
  if (k === '?') return { do: 'help' };
  if (!live && k >= '0' && k <= '9') return { do: 'jump', at: Number(k) / 10 };
  return null;
}

export const KEY_LIST: [string, string][] = [
  ['Space or K', 'Play or pause'],
  ['J and L', 'Back or forward 10 seconds'],
  ['← and →', 'Back or forward'],
  ['0 to 9', 'Jump to that tenth of the film'],
  ['M', 'Sound on or off'],
  ['C', 'Subtitles on or off'],
  ['F', 'Full screen'],
  ['?', 'This list'],
];
