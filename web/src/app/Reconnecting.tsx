// Shown while the BFF doesn't answer GET /api/config (app/boot.ts): a real install waits for it instead of quietly
// switching to the demo catalogue.
import { CoonleyRing } from '../components/ui';
import type { BootWaiting } from './boot';

export function Reconnecting({ w }: { w: BootWaiting }) {
  const secs = Math.max(1, Math.round(w.nextInMs / 1000));
  return (
    <div className="page state-page boot-reconnecting" role="status" aria-live="polite" data-testid="boot-reconnecting" data-attempt={w.attempt}>
      <CoonleyRing progress={0.3} size={56} label="Reconnecting" />
      <h1 className="state-title">Reconnecting to evsiu…</h1>
      <p className="state-body">
        Your cinema server isn’t answering yet ({w.reason}). Trying again in {secs} s — this page continues on its own.
      </p>
    </div>
  );
}
