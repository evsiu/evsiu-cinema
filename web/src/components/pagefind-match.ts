/** lower-case, accents folded, punctuation read as a space: "Amélie" = "amelie", "spider-man" = "spider man" */
export const fold = (x: string): string =>
  x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9\u0400-\u04ff\u3040-\u30ff\u4e00-\u9fff]+/g, ' ').trim();

/** every word of the query starts a word of the text (so "spid" finds "Spider-Man", "man spider" too), accents and punctuation ignored */
export function matchesAll(q: string, text: string): boolean {
  const words = fold(q).split(' ').filter(Boolean);
  if (!words.length) return true;
  const t = ` ${fold(text)}`;
  return words.every((w) => t.includes(` ${w}`));
}
