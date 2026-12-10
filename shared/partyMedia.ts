// Watch-party chat media: GIFs (KLIPY search through each home's own server) and the built-in sticker pack.
// A GIF travels inside the end-to-end encrypted chat as a short token naming its KLIPY file; every home shows it through
// its own server (/api/party/gif), so no member's device talks to KLIPY and the page's CSP stays as it is.

/** KLIPY's API and file hosts: the only places a GIF token may point */
export const GIF_HOST = /^(?:[a-z0-9-]+\.)*klipy\.com$/;
export const GIF_MAX_BYTES = 6 * 1024 * 1024;

export interface PartyGif {
  /** the file's https URL on a KLIPY host (animated webp) */
  url: string;
  w: number;
  h: number;
}

export interface PartySticker {
  id: string;
  emoji: string;
  label: string;
}

/** the built-in pack: big emoji with a word, drawn by the app (no outside service, no licence) */
export const STICKERS: readonly PartySticker[] = [
  { id: 'lol', emoji: '😂', label: 'LOL' },
  { id: 'noway', emoji: '😱', label: 'NO WAY' },
  { id: 'omg', emoji: '😮', label: 'OMG' },
  { id: 'love', emoji: '😍', label: 'LOVE IT' },
  { id: 'cry', emoji: '😭', label: 'CRYING' },
  { id: 'popcorn', emoji: '🍿', label: 'POPCORN' },
  { id: 'fire', emoji: '🔥', label: 'FIRE' },
  { id: 'clap', emoji: '👏', label: 'BRAVO' },
  { id: 'skull', emoji: '💀', label: 'DEAD' },
  { id: 'think', emoji: '🤔', label: 'HMM' },
  { id: 'sleep', emoji: '😴', label: 'ZZZ' },
  { id: 'brb', emoji: '🚽', label: 'BRB' },
];
const stickerById = new Map(STICKERS.map((s) => [s.id, s]));

export function gifUrlOk(u: string): boolean {
  try {
    const x = new URL(u);
    return x.protocol === 'https:' && GIF_HOST.test(x.hostname) && !x.username && !x.password && !x.port && u.length <= 400;
  } catch {
    return false;
  }
}

export const gifToken = (g: PartyGif) => `gif:${Math.round(g.w)}x${Math.round(g.h)}:${g.url}`;
export const stickerToken = (id: string) => `stk:${id}`;

export type ChatMedia = { kind: 'gif'; gif: PartyGif } | { kind: 'sticker'; sticker: PartySticker };

/** a chat line's media, when it is one (anything else, or a token pointing elsewhere, shows as plain text) */
export function chatMedia(text: string): ChatMedia | null {
  if (text.startsWith('stk:')) {
    const s = stickerById.get(text.slice(4));
    return s ? { kind: 'sticker', sticker: s } : null;
  }
  const m = /^gif:(\d{1,4})x(\d{1,4}):(https:\/\/\S+)$/.exec(text);
  if (!m || !gifUrlOk(m[3]!)) return null;
  return { kind: 'gif', gif: { w: Number(m[1]), h: Number(m[2]), url: m[3]! } };
}

/** how a home shows a GIF: through its own server */
export const gifSrc = (url: string, base = '') => `${base}/api/party/gif?u=${encodeURIComponent(url)}`;
