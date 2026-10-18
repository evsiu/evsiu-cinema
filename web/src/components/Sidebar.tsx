// The glass left sidebar (tvOS 17.2+ TV app structure, Taliesin look): profile + clock, Search, Home, Movies,
// TV Shows, Sports, Live, My List, a "Services" group of plain-text services with neutral monogram tiles (no brand
// logos or colours), Settings at the bottom; a wood-slat edge on the right and
// clerestory bands of art glass along the top and bottom (round 11). Hidden until focus moves into it.
import { useEffect, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { SERVICES } from '../../../shared/catalog/services';
import { useApp } from '../app/context';
import { prefetchPage } from '../data/pages';
import { sidebar } from '../nav/sidebar';
import { doesFocusableExist, Focusable, FocusSection, previousFocusKey, setFocus } from '../nav/spatial';
import { Icon } from './Icon';
import { ProfileAvatar } from './Avatar';
import { ClerestoryBand } from './ArtGlass';

export const NAV = [
  { path: '/search', label: 'Search', icon: 'search' },
  { path: '/', label: 'Home', icon: 'home' },
  { path: '/movies', label: 'Movies', icon: 'movies' },
  { path: '/shows', label: 'TV Shows', icon: 'shows' },
  { path: '/sports', label: 'Sports', icon: 'sports' },
  { path: '/live', label: 'Live', icon: 'live' },
  { path: '/mylist', label: 'My List', icon: 'list' },
];

const keyFor = (path: string) => `SB-${path === '/' ? 'home' : path.replace(/^\//, '').replace(/\//g, '-')}`;

/** the sidebar key of the page you're on (Back on a top-level page opens the sidebar there) */
export function activeSidebarKey(pathname: string): string {
  if (pathname.startsWith('/service/')) return keyFor(pathname);
  const hit = NAV.find((n) => (n.path === '/' ? pathname === '/' : pathname.startsWith(n.path)));
  return hit ? keyFor(hit.path) : pathname.startsWith('/settings') ? 'SB-settings' : 'SB-home';
}

function Clock() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000);
    return () => clearInterval(t);
  }, []);
  return <span className="sb-clock mono">{now.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}</span>;
}

export function Sidebar() {
  const loc = useLocation();
  const nav = useNavigate();
  const { profile, source } = useApp();
  const [open, setOpen] = useState(sidebar.isOpen());
  useEffect(() => sidebar.subscribe(setOpen), []);
  const active = (path: string) => (path === '/' ? loc.pathname === '/' : loc.pathname.startsWith(path));
  const go = (path: string) => {
    sidebar.close(false);
    nav(path);
  };
  const activeKey = activeSidebarKey(loc.pathname);
  // a short dwell on an item (focus or pointer) loads that page's code and data, so Enter shows it at once
  const common = (key: string, path?: string) => ({
    focusKey: key,
    onPointerMove: path ? () => prefetchPage(source, path) : undefined,
    onFocused: () => {
      if (path) prefetchPage(source, path);
      const wasOpen = sidebar.isOpen();
      sidebar.entered(previousFocusKey());
      // entering from the content lands on the page you're on, wherever Left happened to point
      if (!wasOpen && key !== activeKey && doesFocusableExist(activeKey)) setFocus(activeKey);
    },
    onArrow: (dir: string) => {
      if (dir === 'right') {
        sidebar.close();
        return false;
      }
      return dir !== 'left';
    },
  });
  return (
    <aside className={`sidebar${open ? ' open' : ''}`} aria-label="Main" data-testid="sidebar" data-open={open ? 'true' : 'false'}>
      <div className="sb-glass" aria-hidden="true" />
      <div className="sb-slats" aria-hidden="true" />
      <ClerestoryBand className="sb-band sb-band-top" />
      <ClerestoryBand className="sb-band sb-band-bottom" />
      <FocusSection focusKey="SIDEBAR" className="sb-inner" as="nav">
        <Focusable {...common('SB-profile')} className="sb-profile" onEnter={() => go('/profiles')} label={`${profile?.name ?? 'Profile'}, switch profile`} testId="sb-profile">
          {profile ? <ProfileAvatar p={profile} className="sb-avatar" deferred /> : null}
          <span className="sb-profile-text">
            <span className="sb-name">{profile?.name}</span>
            <Clock />
          </span>
        </Focusable>
        <div className="sb-group">
          {NAV.map((n) => (
            <Focusable key={n.path} {...common(keyFor(n.path), n.path)} className={`sb-item${active(n.path) ? ' active' : ''}`} onEnter={() => go(n.path)} label={n.label} testId={`sb-${keyFor(n.path).slice(3)}`}>
              <Icon name={n.icon} size={24} />
              <span className="sb-label">{n.label}</span>
            </Focusable>
          ))}
        </div>
        <div className="sb-heading came">Services</div>
        <div className="sb-group sb-services">
          {SERVICES.map((s) => (
            <Focusable key={s.id} {...common(keyFor(`/service/${s.id}`), `/service/${s.id}`)} className={`sb-item sb-service${loc.pathname === `/service/${s.id}` ? ' active' : ''}`} onEnter={() => go(`/service/${s.id}`)} label={s.label} testId={`sb-service-${s.id}`}>
              <span className="sb-mono" aria-hidden="true">{s.mono}</span>
              <span className="sb-label">{s.label}</span>
            </Focusable>
          ))}
        </div>
        <div className="sb-spacer" />
        <Focusable {...common('SB-settings', '/settings')} className={`sb-item${loc.pathname.startsWith('/settings') ? ' active' : ''}`} onEnter={() => go('/settings')} label="Settings" testId="sb-settings">
          <Icon name="settings" size={24} />
          <span className="sb-label">Settings</span>
        </Focusable>
      </FocusSection>
    </aside>
  );
}
