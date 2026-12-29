// "You're offline", on every page until the network is back, with the way to what is saved on this device. On a network but with a
// server that doesn't answer (it hangs or restarts), it says that instead, until the server is back (app/reach.ts).
import { useLocation, useNavigate } from 'react-router-dom';
import { useOnline } from '../app/online';
import { useSilent } from '../app/reach';
import { Focusable } from '../nav/spatial';

export function OfflineLine({ serverOnly = false }: { /** Who's watching: only that the server is away */ serverOnly?: boolean }) {
  const online = useOnline();
  const silent = useSilent();
  const nav = useNavigate();
  const { pathname } = useLocation();
  // (the Downloads page says it itself, with what still plays; Software update restarts the server on purpose and says so)
  if (pathname.startsWith('/downloads') || (online && pathname.startsWith('/settings/update')) || (!silent && (online || serverOnly))) return null;
  if (online || serverOnly)
    return (
      <div className="offline-line offline-line-say glass glass-dark" role="status" data-testid="server-silent">
        <span>Your server isn’t answering. Reconnecting…</span>
      </div>
    );
  return (
    <div className="offline-line glass glass-dark" role="status" data-testid="offline-line">
      <span>You’re offline</span>
      <Focusable className="offline-line-btn" focusKey="OFFLINE-dl" onEnter={() => nav('/downloads')} testId="offline-downloads">Downloads</Focusable>
    </div>
  );
}
