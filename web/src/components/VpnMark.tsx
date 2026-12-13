import type { LiveChannel } from '../../../shared/types';
/** "plays only through a VPN": a small red mark, the one solid colour on the page, so which channels need the VPN is plain at a glance
 *  (13 Dec 2026, Edison: "the vpn tag ... should be more obvious like it should be in red") */
export function VpnMark({ c }: { c: Pick<LiveChannel, 'id' | 'vpn'> }) {
  return (
    <span className={`ch-vpn${c.vpn === 'off' ? ' off' : ''}`} title={c.vpn === 'off' ? 'Plays only through a VPN, and none is on' : 'Plays only through a VPN'} data-testid={`vpn-${c.id}`}>
      VPN
    </span>
  );
}
