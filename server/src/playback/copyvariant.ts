// Jellyfin's HLS master for an HDR film lists the copied picture first and then "backward compatibility" variants: the same film
// re-encoded to SDR HEVC and SDR H.264 (AllowVideoStreamCopy=false), all with the SAME advertised bandwidth. When a player's
// bandwidth estimate dips below it (a Fire TV stick on Wi-Fi after a pause, 10 Dec 2026), Media3 drops to one of those: the NAS
// starts a 4K HDR -> SDR tone-map mid-film, the picture freezes while the sound runs on, and what comes back has lost its HDR.
// A re-encode saves nothing here, so it is only offered when there is no copy to play.

const NO_COPY = /[?&]AllowVideoStreamCopy=false(?=&|$)/i;

/** the master with every re-encoded variant removed when a copied one is listed; any other master is returned unchanged */
export function keepCopyVariants(master: string): string {
  const lines = master.split(/\r?\n/);
  const variants: { inf: number; uri: number; copy: boolean }[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    let j = i + 1;
    while (j < lines.length && (lines[j].trim() === '' || lines[j].startsWith('#'))) j++;
    if (j >= lines.length) break;
    variants.push({ inf: i, uri: j, copy: !NO_COPY.test(lines[j]) });
    i = j;
  }
  if (variants.length < 2 || !variants.some((v) => v.copy) || variants.every((v) => v.copy)) return master;
  const drop = new Set<number>();
  for (const v of variants) if (!v.copy) for (let k = v.inf; k <= v.uri; k++) drop.add(k);
  return lines.filter((_l, i) => !drop.has(i)).join(master.includes('\r\n') ? '\r\n' : '\n');
}
