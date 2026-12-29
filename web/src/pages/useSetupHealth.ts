// What the server says about every service, for the lights and the "Needs attention" line in Settings. Asked again while
// the page is open (the server answers from its last check most of the time), so a light follows the service.
import { useEffect, useState } from 'react';

export type ServiceCheck = { id: string; label: string; state: 'ok' | 'warn' | 'bad'; detail: string; paused?: string[] };
export type SetupHealth = { problem?: string; attention: Array<{ id?: string; label: string; detail?: string }>; services?: ServiceCheck[]; update?: string; current?: string; managed?: string; updating?: boolean };

const EVERY_MS = 30_000;

/** redo: a new value asks again at once (after a Save). at: when the answer came; failed: the last ask got no answer.
 * timed: the page needs `at` of every answer; without it the same answer again redraws nothing */
export function useSetupHealth(source: unknown, on = true, redo: unknown = 0, timed = false): { health: SetupHealth | null; at: number; failed: boolean } {
  const [s, set] = useState<{ health: SetupHealth | null; at: number; failed: boolean }>({ health: null, at: 0, failed: false });
  useEffect(() => {
    const api = source as { setupHealth?: () => Promise<SetupHealth> };
    if (!on || !api.setupHealth) return;
    let live = true;
    const ask = () => {
      if (typeof document !== 'undefined' && document.hidden) return;
      api.setupHealth!().then(
        (health) => live && set((was) => (!timed && was.health && JSON.stringify(was.health.attention) === JSON.stringify(health.attention) && was.health.problem === health.problem && was.health.update === health.update && was.health.current === health.current && was.health.updating === health.updating ? was : { health, at: Date.now(), failed: false })),
        // an old answer is not shown as today's truth
        () => live && set({ health: null, at: 0, failed: true }),
      );
    };
    ask();
    const t = setInterval(ask, EVERY_MS);
    return () => {
      live = false;
      clearInterval(t);
    };
  }, [source, on, redo, timed]);
  return s;
}
