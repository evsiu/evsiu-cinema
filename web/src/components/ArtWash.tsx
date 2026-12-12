// A soft wash of the title's own colour behind the title page in the day theme (two blobs, painted once, static: allowed on TV). The colour
// is the title's hue (fx/titleHue: the same rule as the night theme's glow, the progress fills and the bubble loader), so a title keeps
// one colour in both themes. Until the hue is known, or for a picture with no colour (black and white, snow), nothing is drawn: never a
// wrong-coloured flash.
/** "hsl(12 50% 30%)" -> "r, g, b" (a CSS rgba() triplet) */
export function hslToRgbTriplet(hsl: string): string | null {
  const m = /hsl\(\s*([\d.]+)[ ,]+([\d.]+)%[ ,]+([\d.]+)%/.exec(hsl);
  if (!m) return null;
  const h = Number(m[1]) / 360;
  const s = Number(m[2]) / 100;
  const l = Number(m[3]) / 100;
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const f = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    return x < 1 / 6 ? p + (q - p) * 6 * x : x < 1 / 2 ? q : x < 2 / 3 ? p + (q - p) * (2 / 3 - x) * 6 : p;
  };
  return [f(h + 1 / 3), f(h), f(h - 1 / 3)].map((v) => Math.round(v * 255)).join(', ');
}

export function ArtWash({ hue }: { hue: number | null }) {
  if (hue == null) return null;
  const rgb = hslToRgbTriplet(`hsl(${hue} 55% 36%)`);
  return <div className="fx-wash on" aria-hidden="true" style={{ ['--wash' as string]: rgb }} />;
}
