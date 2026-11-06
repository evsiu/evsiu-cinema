/** The game's state with its status line taken into account: a feed that says `in` while the line says Final is a finished game (the page used to show LIVE and Final together). */
export function gameState(g: { state: 'pre' | 'in' | 'post'; detail?: string }): 'pre' | 'in' | 'post' {
  if (g.state === 'in' && /^\s*final\b/i.test(g.detail ?? '')) return 'post';
  return g.state;
}
