// Settings › Setup row text (Settings.tsx); its own file so tests can load it without the page
/** a newer release always shows, also when something else needs attention (an update that failed used to hide it) */
export function setupLine(need: string[], update: string, current: string, deploys: boolean): string {
  const attn = need.length ? `Needs attention: ${need.slice(0, 3).join(', ')}${need.length > 3 ? ` +${need.length - 3}` : ''}` : '';
  if (update) return attn ? `Update available: ${update} · ${attn}` : `Update available: ${update}`;
  if (attn) return attn;
  if (!current) return 'Keys and updates';
  return deploys ? `Version ${current} · Kept up to date automatically` : `Version ${current} · Up to date`;
}
