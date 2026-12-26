import { useCallback, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { isUnreleased } from '../../../shared/release-gate';
import type { Episode, TitleSummary } from '../../../shared/types';
import { useApp } from '../app/context';
import { invalidateTitle } from '../data/prefetch';
import { playPath } from './cards';

/**
 * "It's already out": for a title or episode whose listed date is wrong. The server starts the fetch and the waiting screen opens. A film
 * that is still only in cinemas is refused, and the server's reason is shown. Undefined where it does not apply.
 */
export function useMarkOut(t: TitleSummary): (ep?: Episode) => (() => void) | undefined {
  const { source, profile, toast } = useApp();
  const nav = useNavigate();
  const [busy, setBusy] = useState(false);
  return useCallback((ep) => {
    const x = ep ?? t;
    if (!source.markOut || profile?.isKids || !isUnreleased(x) || !x.unreleased?.canMark) return undefined;
    return () => {
      if (busy) return;
      setBusy(true);
      source.markOut!(t, ep?.id).then((r) => {
        invalidateTitle(t.kind, t.id);
        if (r.out) nav(playPath(t, ep?.id));
        else toast(r.message ?? 'Not released yet', 'info');
      }, (e: Error) => toast(e.message || 'That didn’t work. Try again in a moment.', 'err')).finally(() => setBusy(false));
    };
  }, [source, profile?.isKids, t, busy, nav, toast]);
}
