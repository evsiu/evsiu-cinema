// Settings > Setup > Storage and speed: the playback storage plan for this server. Five values at most, each with what
// it buys; the four times and the disk/memory line above them follow every change at once (shared/storage-plan.ts, the
// same maths the installer shows). Save hands the plan to the updater, which switches over when nothing is playing.
// D-pad: Left/Right on a row changes its value; on touch and mouse the − and + beside it do.
import { useEffect, useMemo, useState } from 'react';
import { Focusable, FocusSection } from '../nav/spatial';
import { WorkBar } from '../components/WorkBar';
import type { JobProgress } from '../../../shared/progress';
import { estimate, KNOBS, type Estimate, type Knob, type Machine, type Plan } from '../../../shared/storage-plan';

export type StorageView = {
  machine: Machine;
  recommended: Plan;
  current?: Plan;
  pending?: { plan: Plan; stuck?: boolean };
  result?: { ok: boolean; detail?: string };
  /** the updater is switching over right now */
  progress?: JobProgress;
  canApply: boolean;
};
export type StorageApi = {
  setupStorage: () => Promise<StorageView>;
  setupStorageSave: (p: Plan) => Promise<StorageView>;
  setupStorageMeasure: () => Promise<StorageView>;
};

const ROWS: Array<{ k: Knob; label: string; unit: string; why: (e: Estimate, m: Machine) => string; pinsOnly?: boolean }> = [
  { k: 'openingsGb', label: 'Title openings', unit: 'GB', why: (e) => `${e.openings} titles re-open at once` },
  { k: 'recentGb', label: 'Recent pieces', unit: 'GB', why: (e) => (e.recentHours ? `Last ${e.recentHours} h rewind at once` : 'Rewinds fetch again') },
  { k: 'streamGb', label: 'Streaming cache', unit: 'GB', why: () => 'What plays now and titles in progress' },
  { k: 'parts', label: 'Parallel parts', unit: '', why: (e) => `${e.coldMBps} MB/s for anything not kept` },
  { k: 'keepDays', label: 'Keep openings', unit: 'days', why: () => 'How long an opening stays', pinsOnly: true },
];

const s = (x: number) => `${x < 10 ? x.toFixed(1) : Math.round(x)} s`;
const same = (a?: Plan, b?: Plan) => !!a && !!b && (Object.keys(KNOBS) as Knob[]).every((k) => a[k] === b[k]);

export function storageWord(v?: StorageView): string {
  if (!v) return '';
  if (v.pending) return 'Switches over when nothing is playing';
  if (v.result && !v.result.ok) return v.result.detail ?? "Didn't apply";
  const p = v.current ?? v.recommended;
  return `${p.openingsGb + p.recentGb + p.streamGb} GB${same(v.current, v.recommended) || !v.current ? ' · recommended' : ''}`;
}

export function StorageForm({ v, api, onView, toast }: { v: StorageView; api: StorageApi; onView: (v: StorageView) => void; toast: (m: string, k?: 'ok' | 'err') => void }) {
  const base = v.pending?.plan ?? v.current ?? v.recommended;
  const [plan, setPlan] = useState<Plan>(base);
  const [busy, setBusy] = useState<'' | 'save' | 'measure'>('');
  useEffect(() => setPlan(base), [JSON.stringify(base)]); // eslint-disable-line react-hooks/exhaustive-deps
  const e = useMemo(() => estimate(plan, v.machine), [plan, v.machine]);
  const m = v.machine;
  const step = (k: Knob, dir: 1 | -1) => setPlan((p) => {
    const lim = KNOBS[k];
    // past 100 GB the steps grow, so a big disk doesn't need a hundred presses
    const by = lim.step * (k !== 'parts' && k !== 'keepDays' && p[k] + (dir > 0 ? 0 : -1) >= 100 ? 5 : 1);
    return { ...p, [k]: Math.min(lim.max, Math.max(lim.min, p[k] + dir * by)) };
  });
  // a server that never saved a plan runs the services' defaults: saving the recommendation itself is a change
  const changed = !same(plan, base) || (!v.current && !v.pending);
  const rows = ROWS.filter((r) => !r.pinsOnly || m.pins);

  return (
    <div className="setup-form storage-form" data-testid="setup-form-storage">
      <div className="storage-times" data-testid="storage-times">
        <Time label="Start" value={s(e.start)} />
        <Time label="Re-open" value={s(e.reopen)} />
        <Time label="Resume" value={s(e.resume)} />
        <Time label="Jump" value={e.jump[0] === e.jump[1] ? s(e.jump[0]) : `${Math.round(e.jump[0])}–${Math.round(e.jump[1])} s`} />
      </div>
      <p className="muted storage-use" data-testid="storage-use">
        <span>{e.diskGb} of {m.freeGb} GB disk</span> · <span>{e.ramGb} of {m.ramGb} GB memory</span> · <span>{m.lineMbps ? `${m.lineMbps} Mbit/s` : 'line not measured'}</span>
      </p>
      {e.notes.map((n) => (
        <p key={n} className="warn storage-note" role="alert">
          {n}
        </p>
      ))}
      <FocusSection focusKey="SETUP-storage-knobs" className="settings-list storage-knobs">
        {rows.map((r) => (
          <Focusable
            key={r.k}
            focusKey={`SETUP-storage-${r.k}`}
            as="div"
            className="setting storage-knob"
            testId={`storage-${r.k}`}
            label={`${r.label}: ${plan[r.k]} ${r.unit}. Left or right to change`}
            onArrow={(dir) => {
              if (dir === 'left' || dir === 'right') {
                step(r.k, dir === 'right' ? 1 : -1);
                return false;
              }
              return true;
            }}
          >
            <span className="setting-label">
              {r.label}
              <small>{r.why(e, m)}</small>
            </span>
            <span className="setting-val storage-stepper">
              <button type="button" tabIndex={-1} aria-label={`Less ${r.label}`} data-testid={`storage-${r.k}-less`} onClick={() => step(r.k, -1)} disabled={plan[r.k] <= KNOBS[r.k].min}>
                <span aria-hidden="true">−</span>
              </button>
              <b data-testid={`storage-${r.k}-value`}>
                {plan[r.k]}
                {r.unit && <small> {r.unit}</small>}
              </b>
              <button type="button" tabIndex={-1} aria-label={`More ${r.label}`} data-testid={`storage-${r.k}-more`} onClick={() => step(r.k, 1)} disabled={plan[r.k] >= KNOBS[r.k].max}>
                <span aria-hidden="true">+</span>
              </button>
            </span>
          </Focusable>
        ))}
      </FocusSection>
      {v.pending && (
        <p className="muted setup-help" role="status" data-testid="storage-pending">
          {v.pending.stuck ? 'Not applied yet: on the server, run once: sudo docker restart evsiu-updater' : 'Saved. It switches over when nothing is playing.'}
        </p>
      )}
      {busy && <WorkBar label={busy === 'measure' ? 'Measuring the line' : 'Saving'} testId="storage-busy" />}
      <FocusSection focusKey="SETUP-storage-actions" className="setup-actions" row>
        {v.canApply && (
          <Focusable
            className="btn btn-pill btn-primary"
            testId="storage-save"
            disabled={!!busy || !changed}
            onEnter={async () => {
              setBusy('save');
              try {
                onView(await api.setupStorageSave(plan));
                toast('Saved: switches over when nothing is playing', 'ok');
              } catch (err) {
                toast((err as Error).message, 'err');
              } finally {
                setBusy('');
              }
            }}
          >
            {busy === 'save' ? 'Saving…' : 'Save'}
          </Focusable>
        )}
        <Focusable className="btn btn-pill" testId="storage-recommended" disabled={same(plan, v.recommended)} onEnter={() => setPlan(v.recommended)}>
          Recommended
        </Focusable>
        <Focusable
          className="btn btn-pill"
          testId="storage-measure"
          disabled={!!busy}
          onEnter={async () => {
            setBusy('measure');
            try {
              onView(await api.setupStorageMeasure());
            } catch (err) {
              toast((err as Error).message, 'err');
            } finally {
              setBusy('');
            }
          }}
        >
          {busy === 'measure' ? 'Measuring…' : 'Measure line'}
        </Focusable>
      </FocusSection>
      {!v.canApply && <p className="muted setup-help">This server was set up by hand: these values go in its own settings.</p>}
    </div>
  );
}

function Time({ label, value }: { label: string; value: string }) {
  return (
    <div className="storage-time">
      <b>{value}</b>
      <span>{label}</span>
    </div>
  );
}
