import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Focusable } from '../nav/spatial';
import { Icon } from './Icon';

/** the tabs, and the screens that start a flow of their own (no "back" to anywhere) */
const NO_BACK = ['/', '/movies', '/shows', '/sports', '/live', '/mylist', '/map', '/downloads', '/search'];

/**
 * One Back control for every screen that is not a tab: title pages, people, genres, browse, services, brands,
 * collections, settings and its sub-pages, remote. It goes back one step in history, or Home when
 * the page was opened directly (a shared link, a refresh).
 */
export function RouteBack() {
  const loc = useLocation();
  const nav = useNavigate();
  // the sports pages (league, game, team, player, F1, Olympics) carry their own Back chip in the page header
  if (NO_BACK.includes(loc.pathname) || /^\/live\/[^/]+$/.test(loc.pathname) || loc.pathname.startsWith('/sports/')) return null;
  const parent = loc.pathname.startsWith('/settings/') ? '/settings' : '/';
  const back = () => (window.history.length > 1 ? nav(-1) : nav(parent));
  // portalled to <body>: a transformed page wrapper (route transitions) would otherwise turn position:fixed into position:absolute
  return createPortal(
    <Focusable className="route-back glass" focusKey="ROUTE-back" label="Back" onEnter={back} testId="route-back" title="Back">
      <Icon name="back" size={26} />
      <span className="route-back-label">Back</span>
    </Focusable>,
    document.body,
  );
}
