// Placeholders that cost nothing to show (pure): the BlurHash's own average colour (its DC term) is a CSS colour, available the
// instant a card mounts, with no canvas, no dynamic import and no data URL. The soft blurred picture is drawn later, when idle.

const B83 = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz#$%*+,-.:;=?@[]^_{|}~';
const dc = new Map<string, string>();

/** `rgb(r,g,b)` of a BlurHash's average colour, or undefined when the hash is malformed */
export function blurhashColor(hash: string | undefined): string | undefined {
  if (!hash || hash.length < 6) return undefined;
  const hit = dc.get(hash);
  if (hit) return hit;
  let v = 0;
  for (let i = 2; i < 6; i++) {
    const d = B83.indexOf(hash[i]!);
    if (d < 0) return undefined;
    v = v * 83 + d;
  }
  const c = `rgb(${v >> 16},${(v >> 8) & 255},${v & 255})`;
  if (dc.size > 2000) dc.delete(dc.keys().next().value as string);
  dc.set(hash, c);
  return c;
}
