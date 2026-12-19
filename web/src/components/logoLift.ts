/**
 * A colour logo that mixes a coloured plate with black lettering on transparency (Marvel Studios: the red MARVEL box, then
 * "STUDIOS" in black) keeps its colours on dark glass, so the black part is black-on-dark and can't be read (15 Dec 2026).
 * The dark, colourless pixels of such a logo are turned white; coloured pixels and the plate's own lettering (which sits on
 * the plate, not on transparency) keep their colours.
 */

/** pixels that are dark and colourless: lettering meant for a light page */
const darkNeutral = (r: number, g: number, b: number) => {
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
  return mx < 90 && mx - mn < 40;
};

/**
 * Whether a logo needs lifting: a real share of its opaque pixels are dark and colourless AND sit next to transparency
 * (lettering on nothing, not detail inside a plate). Turns those pixels white in place (rgba data, width w) when it does.
 */
export function liftDarkLettering(d: Uint8ClampedArray, w: number, minShare = 0.08): boolean {
  const h = Math.floor(d.length / 4 / w);
  // a dark pixel is "on nothing" when a transparent pixel is within 3 px of it: the edge of a letter drawn on transparency
  const nearClear = (x: number, y: number) => {
    for (let dy = -3; dy <= 3; dy++)
      for (let dx = -3; dx <= 3; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || yy < 0 || xx >= w || yy >= h) return true;
        if (d[(yy * w + xx) * 4 + 3] < 30) return true;
      }
    return false;
  };
  let opaque = 0;
  const lift: number[] = [];
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 60) continue;
    opaque++;
    if (!darkNeutral(d[i], d[i + 1], d[i + 2])) continue;
    const p = i / 4;
    if (nearClear(p % w, Math.floor(p / w))) lift.push(i);
  }
  if (!opaque || lift.length / opaque < minShare) return false;
  for (const i of lift) d[i] = d[i + 1] = d[i + 2] = 255;
  return true;
}

/** WCAG relative luminance of an sRGB pixel */
const lum = (r: number, g: number, b: number) => {
  const c = (v: number) => { const s = v / 255; return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
  return 0.2126 * c(r) + 0.7152 * c(g) + 0.0722 * c(b);
};

/**
 * A mark drawn for a light page that disappears on dark glass (19 Dec 2026: the Premier League's dark purple lion on the Sports v2 tile):
 * less than `minShare` of its opaque pixels reach 3:1 contrast against the tile (luminance `bg`). A two-tone mark with a light part that
 * already reads (NHL's white lettering on its black shield) is left alone.
 */
export function isDarkMark(d: Uint8ClampedArray, bg = 0.008, minShare = 0.2): boolean {
  let opaque = 0;
  let reads = 0;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < 128) continue;
    opaque++;
    if ((lum(d[i], d[i + 1], d[i + 2]) + 0.05) / (bg + 0.05) >= 3) reads++;
  }
  return opaque > 0 && reads / opaque < minShare;
}
