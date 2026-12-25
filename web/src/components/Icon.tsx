// Inline icons: 24-grid, 1.75px stroke, round caps + joins. Most come from Lucide (ISC, https://lucide.dev): soft, rounded and
// consistent, in place of the earlier hand-drawn square-cornered set; the few Lucide has no glyph for (the 10-second skips, HD, the
// space bar, the remote) stay as small round-capped paths of our own. Only the glyphs listed here are bundled.
import type { CSSProperties } from 'react';
import {
  Airplay, Bell, Captions, Check, ChevronDown, ChevronLeft, ChevronRight, CircleDot, Clapperboard, Clock, Delete, Download, Ellipsis, Eye, EyeOff, Flag, Flower2,
  Gauge, GraduationCap, Heart, House, Info, LayoutGrid, Leaf, ListPlus, Lock, Mic, Moon, Pause, PanelLeft, Pencil, PictureInPicture2, Play, Plus, Radio, Rainbow,
  RotateCcw, Search, Settings, Share, SkipForward, SlidersHorizontal, SlidersVertical, Snowflake, Sparkles, Sun, ThumbsDown, ThumbsUp, Trash2, Trophy, Tv,
  Users, Video, Volume2, VolumeX, Wifi, X,
  ArrowUpDown, AudioLines, ChevronUp, Disc3, ListMusic, Music2, MicVocal, Repeat, Repeat1, Shuffle, SkipBack, Timer,
} from 'lucide';

type Node = [string, Record<string, string | number>][];
const L: Record<string, { n: Node; fill?: boolean }> = {
  sidebar: { n: PanelLeft as Node }, search: { n: Search as Node }, home: { n: House as Node }, movies: { n: Clapperboard as Node }, shows: { n: Tv as Node },
  music: { n: Music2 as Node }, disc: { n: Disc3 as Node }, shuffle: { n: Shuffle as Node }, repeat: { n: Repeat as Node }, repeat1: { n: Repeat1 as Node }, prev: { n: SkipBack as Node, fill: true },
  queue: { n: ListMusic as Node }, lyrics: { n: MicVocal as Node }, bars: { n: AudioLines as Node }, chevronUp: { n: ChevronUp as Node }, timer: { n: Timer as Node },
  sports: { n: Trophy as Node }, live: { n: Radio as Node }, list: { n: ListPlus as Node }, plus: { n: Plus as Node }, check: { n: Check as Node },
  play: { n: Play as Node, fill: true }, pause: { n: Pause as Node, fill: true }, restart: { n: RotateCcw as Node }, back: { n: ChevronLeft as Node }, close: { n: X as Node },
  next: { n: SkipForward as Node, fill: true }, subtitles: { n: Captions as Node }, audio: { n: Volume2 as Node }, eq: { n: SlidersVertical as Node }, mute: { n: VolumeX as Node },
  speed: { n: Gauge as Node }, info: { n: Info as Node }, trailer: { n: Video as Node }, more: { n: Ellipsis as Node }, share: { n: Share as Node },
  thumbUp: { n: ThumbsUp as Node }, thumbDown: { n: ThumbsDown as Node }, love: { n: Heart as Node }, download: { n: Download as Node }, clock: { n: Clock as Node },
  settings: { n: Settings as Node }, bell: { n: Bell as Node }, mic: { n: Mic as Node }, grid: { n: LayoutGrid as Node }, grid4: { n: LayoutGrid as Node },
  filter: { n: SlidersHorizontal as Node }, chevronRight: { n: ChevronRight as Node }, chevronDown: { n: ChevronDown as Node }, trash: { n: Trash2 as Node },
  lock: { n: Lock as Node }, backspace: { n: Delete as Node }, ring: { n: CircleDot as Node }, eye: { n: Eye as Node }, eyeOff: { n: EyeOff as Node }, moon: { n: Moon as Node },
  pip: { n: PictureInPicture2 as Node }, edit: { n: Pencil as Node }, airplay: { n: Airplay as Node }, people: { n: Users as Node }, leaf: { n: Leaf as Node }, snowflake: { n: Snowflake as Node },
  sparkle: { n: Sparkles as Node }, heart: { n: Heart as Node }, flag: { n: Flag as Node }, trophy: { n: Trophy as Node }, flower: { n: Flower2 as Node },
  rainbow: { n: Rainbow as Node }, sun: { n: Sun as Node }, cap: { n: GraduationCap as Node }, wifi: { n: Wifi as Node }, reorder: { n: ArrowUpDown as Node },
};
const attrs = (a: Record<string, string | number>) => Object.entries(a).map(([k, v]) => `${k}="${v}"`).join(' ');
const html = (i: { n: Node; fill?: boolean }) => i.n.map(([tag, a]) => `<${tag} ${attrs(a)}${i.fill ? ' fill="currentColor"' : ''}/>`).join('');
const LUCIDE: Record<string, string> = Object.fromEntries(Object.entries(L).map(([k, v]) => [k, html(v)]));
// the tick draws itself in (styles/fx.css): its path is normalised to length 1
LUCIDE.check = LUCIDE.check!.replace('<path ', '<path pathLength="1" ');

const P: Record<string, string> = {
  sidebar: '<rect x="3" y="4" width="18" height="16"/><path d="M9 4v16M5 8h2M5 11h2M5 14h2"/>',
  search: '<circle cx="10.5" cy="10.5" r="6.5"/><path d="M15.5 15.5L21 21"/>',
  home: '<path d="M2 10.5h20M5 10.5L12 6l7 4.5M5 10.5V19h14v-8.5M10 19v-4.5h4V19"/>',
  movies: '<rect x="3" y="5" width="18" height="14"/><path d="M3 9h18M3 15h18M8 5v4M16 5v4M8 15v4M16 15v4"/>',
  shows: '<rect x="3" y="5" width="18" height="12"/><path d="M8 21h8M12 17v4"/>',
  sports: '<circle cx="12" cy="12" r="8.5"/><path d="M12 3.5v17M3.5 12h17"/>',
  live: '<circle cx="12" cy="12" r="2.5"/><path d="M7.5 7.5a6.4 6.4 0 000 9M16.5 7.5a6.4 6.4 0 010 9M4.6 4.6a10.5 10.5 0 000 14.8M19.4 4.6a10.5 10.5 0 010 14.8"/>',
  list: '<path d="M4 6h16M4 12h16M4 18h10M18 15v6M15 18h6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
  play: '<path d="M7 4.5l13 7.5-13 7.5z" fill="currentColor"/>',
  pause: '<rect x="6" y="5" width="4" height="14" fill="currentColor"/><rect x="14" y="5" width="4" height="14" fill="currentColor"/>',
  restart: '<path d="M4 12a8 8 0 108-8H8M8 1v6h6" />',
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  expand: '<path d="M9 4H4v5M15 4h5v5M9 20H4v-5M15 20h5v-5"/>',
  shrink: '<path d="M4 9h5V4M20 9h-5V4M4 15h5v5M20 15h-5v5"/>',
  fwd10: '<path d="M20 12a8 8 0 11-8-8h4M16 1v6h-6"/><path d="M8.6 10.4l1.5-.9v5.7M13 12.4a1.5 2.3 0 103 0a1.5 2.3 0 10-3 0z"/>',
  back10: '<path d="M4 12a8 8 0 108-8H8M8 1v6h6"/><path d="M8.6 10.4l1.5-.9v5.7M13 12.4a1.5 2.3 0 103 0a1.5 2.3 0 10-3 0z"/>',
  next: '<path d="M5 5l10 7-10 7zM18 5v14"/>',
  subtitles: '<rect x="3" y="5" width="18" height="14" rx="2.5"/><path d="M7 11h4M13 11h4M7 15h7M16 15h1"/>',
  audio: '<path d="M4 9.5h4l5-4v13l-5-4H4zM16.5 9a4 4 0 010 6M19 6.5a7.5 7.5 0 010 11"/>',
  eq: '<path d="M6 4v16M12 4v16M18 4v16"/><path d="M3.5 9h5M9.5 15h5M15.5 7h5"/>',
  mute: '<path d="M4 9.5h4l5-4v13l-5-4H4zM16 9.5l5 5M21 9.5l-5 5"/>',
  hd: '<rect x="3" y="6" width="18" height="12" rx="2.5"/><path d="M7 10v4M7 12h3M10 10v4M13.5 10v4h1.5a2 2 0 000-4z"/>',
  speed: '<path d="M4 17a8 8 0 1116 0"/><path d="M12 17l4-6"/>',
  info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v6M12 7.5v1"/>',
  trailer: '<rect x="3" y="6" width="13" height="12"/><path d="M16 10l5-3v10l-5-3"/>',
  more: '<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>',
  share: '<path d="M12 3v12M7.5 7.5L12 3l4.5 4.5M5 12v8h14v-8"/>',
  thumbUp: '<path d="M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2 3l-1 3h6.5l-2 10H7"/>',
  thumbDown: '<path d="M7 13V4H4v9zM7 13l4 7c1.5 0 2.5-1 2-3l-1-3h6.5l-2-10H7"/>',
  love: '<path d="M7 11v9H4v-9zM7 11l4-7c1.5 0 2.5 1 2 3l-1 3h6.5l-2 10H7"/><path d="M15 3.5l1.2-1.2M19 6l1.5-.6M17.5 4.2l.6-1.6"/>',
  download: '<path d="M12 3v12M7.5 10.5L12 15l4.5-4.5M4 20h16"/>',
  clock: '<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  bell: '<path d="M6 16V11a6 6 0 0112 0v5l2 2H4zM10 20.5h4"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="0"/><path d="M5.5 11a6.5 6.5 0 0013 0M12 17.5V21"/>',
  grid: '<rect x="4" y="4" width="7" height="7"/><rect x="13" y="4" width="7" height="7"/><rect x="4" y="13" width="7" height="7"/><rect x="13" y="13" width="7" height="7"/>',
  filter: '<path d="M3 6h18M7 12h10M10 18h4"/>',
  chevronRight: '<path d="M9 5l7 7-7 7"/>',
  chevronDown: '<path d="M5 9l7 7 7-7"/>',
  trash: '<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13"/>',
  lock: '<rect x="5" y="10.5" width="14" height="10"/><path d="M8 10.5V7a4 4 0 018 0v3.5"/>',
  backspace: '<path d="M8 5h13v14H8l-6-7z"/><path d="M12 9l6 6M18 9l-6 6"/>',
  space: '<path d="M4 10v4h16v-4"/>',
  ring: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="4"/>',
  eye: '<path d="M2 12s3.5-6.5 10-6.5S22 12 22 12s-3.5 6.5-10 6.5S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>',
  moon: '<path d="M20 14.5A8.5 8.5 0 019.5 4a8.5 8.5 0 1010.5 10.5z"/>',
  pip: '<rect x="3" y="5" width="18" height="14"/><rect x="12" y="11" width="7" height="6" fill="currentColor"/>',
  airplay: '<path d="M5 17H3V4h18v13h-2"/><path d="M12 14l5 6H7z"/>',
  people: '<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20c0-3.5 2.7-6 6-6s6 2.5 6 6M15 14.5c2.8 0 6 1.5 6 5"/>',
  rewindSub: '<path d="M4 12a8 8 0 108-8H8M8 1v6h6"/><path d="M8 13h3M13 13h3M8 16h6"/>',
  remote: '<rect x="7" y="2.5" width="10" height="19"/><circle cx="12" cy="8" r="2"/><path d="M10 14h4M10 17h4"/>',
  grid4: '<rect x="3" y="4" width="8" height="7"/><rect x="13" y="4" width="8" height="7"/><rect x="3" y="13" width="8" height="7"/><rect x="13" y="13" width="8" height="7"/>',
  leaf: '<path d="M5 19C5 10 10 5 20 4c0 10-4 15-13 15M5 19l8-8"/>',
  snowflake: '<path d="M12 3v18M4.2 7.5l15.6 9M19.8 7.5l-15.6 9M9.5 4.5L12 7l2.5-2.5M9.5 19.5L12 17l2.5 2.5"/>',
  sparkle: '<path d="M11 3l1.9 5.6L18.5 10.5l-5.6 1.9L11 18l-1.9-5.6L3.5 10.5l5.6-1.9zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>',
  heart: '<path d="M12 20s-7-4.4-7-10a4 4 0 017-2.6A4 4 0 0119 10c0 5.6-7 10-7 10z"/>',
  flag: '<path d="M5 21V4M5 5h12l-2 4 2 4H5"/>',
  trophy: '<path d="M8 4h8v5a4 4 0 01-8 0zM8 6H4v1a3 3 0 003 3M16 6h4v1a3 3 0 01-3 3M12 13v4M8 20h8M10 17h4"/>',
  flower: '<circle cx="12" cy="12" r="2.5"/><path d="M12 9.5V4M12 14.5V20M9.5 12H4M14.5 12H20M10.2 10.2L6.3 6.3M13.8 10.2l3.9-3.9M10.2 13.8l-3.9 3.9M13.8 13.8l3.9 3.9"/>',
  rainbow: '<path d="M3 18a9 9 0 0118 0M6.5 18a5.5 5.5 0 0111 0M10 18a2 2 0 014 0"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4"/>',
  cap: '<path d="M2 9l10-5 10 5-10 5zM6 11.5V16c0 1.5 3 3 6 3s6-1.5 6-3v-4.5M22 9v6"/>',
  wifi: '<path d="M2.5 9a14 14 0 0119 0M5.5 12.5a9.5 9.5 0 0113 0M8.5 16a5 5 0 017 0"/><rect x="11" y="18.5" width="2" height="2" fill="currentColor"/>',
};

export function Icon({ name, size = 24, style, className }: { name: keyof typeof P | string; size?: number; style?: CSSProperties; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      data-ic={name}
      className={className}
      style={style}
      dangerouslySetInnerHTML={{ __html: LUCIDE[name] ?? P[name] ?? LUCIDE.info }}
    />
  );
}
