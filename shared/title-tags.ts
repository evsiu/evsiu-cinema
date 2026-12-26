/** The picture and sound tags on a title page, most telling first: a line too short for all of them leaves out the last ones. */
const ORDER = ['8K', '4K', 'HD', 'Dolby Vision', 'Dolby Atmos', 'DTS:X', 'DTS-HD MA', 'TrueHD', 'HDR10+', 'HDR10', 'HDR', 'HLG', 'CC', 'SDH', 'AD'];
const rank = (b: string) => (ORDER.includes(b) ? ORDER.indexOf(b) : ORDER.indexOf('CC') - 0.5);

export function titleTags(badges: readonly string[] | undefined): string[] {
  const names = [...new Set((badges ?? []).map((b) => (b === 'Atmos' ? 'Dolby Atmos' : b)))];
  return names.sort((a, b) => rank(a) - rank(b));
}
