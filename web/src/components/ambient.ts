// Three colours for the ambient glow behind the app, taken from the focused title's backdrop (left, middle, right of the
// picture), lifted to a saturated mid tone so a dark film still gives a visible colour and a pale one doesn't wash out.

export const AMBIENT_DEFAULT: [string, string, string] = ['#5a1a14', '#16204a', '#0f4a50'];

/** pure: average rgb → a glow colour (css hsl) */
export function glowColor(r: number, g: number, b: number): string {
  const mx = Math.max(r, g, b) / 255;
  const mn = Math.min(r, g, b) / 255;
  const l = (mx + mn) / 2;
  const d = mx - mn;
  let h = 0;
  if (d > 0.001) {
    if (mx === r / 255) h = ((g - b) / 255 / d) % 6;
    else if (mx === g / 255) h = (b - r) / 255 / d + 2;
    else h = (r - g) / 255 / d + 4;
    h *= 60;
    if (h < 0) h += 360;
  }
  const s0 = d < 0.001 ? 0 : d / (1 - Math.abs(2 * l - 1));
  const s = Math.min(0.75, Math.max(0.35, s0 * 1.15));
  const lt = Math.min(0.42, Math.max(0.24, l));
  // a grey picture keeps the brand blue-violet instead of a dead grey glow
  return d < 0.04 ? `hsl(232 45% ${Math.round(lt * 100)}%)` : `hsl(${Math.round(h)} ${Math.round(s * 100)}% ${Math.round(lt * 100)}%)`;
}

export function paletteOf(src: string): Promise<[string, string, string] | null> {
  if (typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    if (!src.startsWith('data:') && !src.startsWith('/') && !src.startsWith(location.origin)) img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = 12;
        c.height = 6;
        const g = c.getContext('2d', { willReadFrequently: true })!;
        g.drawImage(img, 0, 0, 12, 6);
        const px = g.getImageData(0, 0, 12, 6).data;
        const avg = (x0: number, x1: number) => {
          let r = 0;
          let gg = 0;
          let b = 0;
          let n = 0;
          for (let y = 0; y < 6; y++)
            for (let x = x0; x < x1; x++) {
              const i = (y * 12 + x) * 4;
              r += px[i]!;
              gg += px[i + 1]!;
              b += px[i + 2]!;
              n++;
            }
          return glowColor(r / n, gg / n, b / n);
        };
        resolve([avg(0, 4), avg(4, 8), avg(8, 12)]);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = src;
  });
}
