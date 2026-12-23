// The live state of the watch party for a React component.
import { useEffect, useState } from 'react';
import { partyHub, type PartyView } from './session';

export function usePartyView(): PartyView {
  const [v, setV] = useState<PartyView>(partyHub.current);
  useEffect(() => partyHub.subscribe((nv) => setV(nv)), []);
  return v;
}
