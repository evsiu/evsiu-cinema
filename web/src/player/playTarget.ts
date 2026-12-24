/**
 * Which thing the player is playing: one player instance per target. A new title, episode, channel or extra is a NEW player (React key),
 * never the old one re-pointed: the old one's title, picture, session and any start still on its way (a slow /api/play, the smart-start
 * poll, the Preparing poll, a native hand-off waiting for the lineup) die with it, so nothing of the previous target can show or start
 * (9 Dec: Bloomberg opened from the Live strip while Wildwood sat in the corner player showed Wildwood's backdrop and kept its session).
 * "Watch again" on the end card adds `again`: the same title from the start is a new play. Flow and other play options are not part of it.
 */
export function playTargetKey(pathname: string, search: string): string {
  const m = /^\/play\/([^/]+)/.exec(pathname);
  const q = new URLSearchParams(search);
  const kind = q.get('channel') ? 'live' : q.get('event') ? 'event' : q.get('extra') ? `extra:${q.get('extra')}` : q.get('restart') === '1' ? `restart${q.get('again') ?? ''}` : 'vod';
  return `${m ? decodeURIComponent(m[1]) : ''}|${q.get('episode') ?? ''}|${kind}`;
}
