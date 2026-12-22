// The box's own model, which the Zidoo's app adds to its browser line (GeckoPage.kt: "evsiuModel/Z9X_8K"): GeckoView's says "Firefox" and
// names no device at all, so Test mode listed the box as "Firefox".
export function boxModel(ua: string): string | null {
  const m = /evsiuModel\/(\S+)/.exec(ua)?.[1]?.replace(/_/g, ' ').trim();
  if (!m) return null;
  return /^(Z\d|UHD)/i.test(m) ? `Zidoo ${m}` : m;
}
