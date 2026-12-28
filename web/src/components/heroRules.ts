// The Home / Movies / Shows banner (Hero.tsx): what it shows, and when that changes. One place for the rules, each one tested
// (tests/unit/hero-rules.test.ts, e2e/hero-rotate.spec.ts, e2e/hero-consistency.spec.ts). Edison, 12 Dec 2026: "are we sure
// that the banners are consistent and follow a consistent rule set that works 100% of the time".
//
//  1. One title at a time. Its picture, logo / name, details, buttons, dot, text shade and trailer all belong to that title, in
//     every frame: they change together, in the frame the new picture is ready (the next slide's picture and logo are decoded
//     while this one shows).
//  2. The list can change under the banner (a data refresh, a title leaving): the banner keeps the title it shows, wherever it
//     now sits (followIndex); if that title is gone, the one now in its place; never an empty banner.
//  3. A slide stays at least HERO_SLIDE_MS. It moves on by itself only while the banner is on screen, the page is visible, and
//     the remote / keyboard / finger has been idle (4 s; HERO_FOCUS_IDLE_MS when focus rests on the banner's own buttons).
//  4. A trailer starts 1.8 s after its slide shows (1.2 s after attention comes back), plays at most HERO_PREVIEW_HOLD_MS before
//     the next title comes, and never outlives its slide: a new title always starts from its own picture.
//  5. A trailer is shown only once it is fitted to the banner (its black bars cropped, filling the box, no visible zoom), and
//     fades out at the banner's edges exactly like the picture (on the Fire TV's native player too).
//  6. A trailer that can't play (no clip, an error, a link that stopped working) leaves the picture as it is: never black, never
//     half a frame.
//  7. OK / click on a banner button within 900 ms of a rotation is ignored (the title that just slid away was meant).
//  8. The trailer plays while the banner is what the person looks at: the highlight on the banner or the top bar, or on a row that is
//     reached with the page still at its top (without sound there). It stops when the page moves down, and on a title card, which has a
//     preview of its own. (Edison, 28 Dec 2026: "trailer previews don't play", with the highlight on Winter under a full banner)

/** a playing banner preview keeps its slide this long, then the next title comes */
export const HERO_PREVIEW_HOLD_MS = 24_000;
/** with focus on the banner's own buttons, the remote must have been idle this long before the banner moves on */
export const HERO_FOCUS_IDLE_MS = 12_000;
/** a slide stays at least this long */
export const HERO_SLIDE_MS = 9000;

/** rule 2: where the banner's title is in a changed list: the same title if it is still there, else the same place (never past the end) */
export function followIndex(shownId: string | undefined, items: { id: string }[], i: number): number {
  if (!items.length) return 0;
  const k = shownId === undefined ? -1 : items.findIndex((x) => x.id === shownId);
  return k >= 0 ? k : Math.min(i, items.length - 1);
}

/** the page counts as at its top up to this scroll (px) */
export const PAGE_TOP_PX = 8;
export type HighlightPlace = 'banner' | 'under' | 'rows';
/** rule 8: 'banner' = on it or the top bar (or no highlight at all), 'under' = on a row below while the banner still fills the screen, 'rows' = the banner rests */
export function highlightPlace(x: { none: boolean; banner: boolean; pageAtTop: boolean; inPage: boolean; titleCard: boolean }): HighlightPlace {
  if (x.none || x.banner) return 'banner';
  return x.pageAtTop && x.inPage && !x.titleCard ? 'under' : 'rows';
}
