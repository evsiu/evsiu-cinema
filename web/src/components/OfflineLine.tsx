// "You're offline", on every page until the network is back, with the way to what is saved on this device.
import { useLocation, useNavigate } from 'react-router-dom';
import { useOnline } from '../app/online';
import { Focusable } from '../nav/spatial';

export function OfflineLine() {
  const online = useOnline();
  const nav = useNavigate();
  const { pathname } = useLocation();
  // (the Downloads page says it itself, with what still plays)
  if (online || pathname.startsWith('/downloads')) return null;
  return (
    <div className="offline-line glass glass-dark" role="status" data-testid="offline-line">
      <span>You’re offline</span>
      <Focusable className="offline-line-btn" focusKey="OFFLINE-dl" onEnter={() => nav('/downloads')} testId="offline-downloads">Downloads</Focusable>
    </div>
  );
}
