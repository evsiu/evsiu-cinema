export const TV_CODE_LEN = 6;

/**
 * What the "TV code" box holds after a change. The box is often full already (the QR code's link fills it in), and letters typed or pasted
 * beside a full code were simply dropped: the old code stayed and was the one sent. Now the new letters win, whichever side they went in.
 */
export function typedCode(was: string, raw: string): string {
  const s = raw.toUpperCase().replace(/[^A-Z]/g, '');
  if (s.length <= TV_CODE_LEN) return s;
  return was && s.endsWith(was) ? s.slice(0, TV_CODE_LEN) : s.slice(-TV_CODE_LEN);
}
