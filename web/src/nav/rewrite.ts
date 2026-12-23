// A page that corrects its own address (an old /live/<view> link, an old #anchor): it replaces its history entry from an effect, a moment
// after it was opened. Back pressed in that moment has already moved the history to the page before, and the correction then overwrote that
// page's entry: the Live page stayed, and the page Back was pressed for was gone (23 Dec 2026). So the entry must still be this page's own.
import { useContext } from 'react';
import { UNSAFE_NavigationContext, useLocation, useNavigate } from 'react-router-dom';

type At = { pathname: string; key?: string };
/** `history` is still on the entry this page was drawn for (`history` keeps the app's base path, the page's own location doesn't) */
export const sameEntry = (page: At, history: At | undefined): boolean =>
  !history || (history.key === page.key && history.pathname.endsWith(page.pathname));

/** nav(to, { replace }) for a page's own address; does nothing once the history has left the page */
export function useRewriteAddress(): (to: string, state?: unknown) => void {
  const nav = useNavigate();
  const loc = useLocation();
  // the router's own history object: it answers for the browser's address, and for the in-memory router of a preview
  const { navigator } = useContext(UNSAFE_NavigationContext);
  return (to, state) => {
    if (sameEntry(loc, (navigator as unknown as { location?: At }).location)) nav(to, { replace: true, state });
  };
}
