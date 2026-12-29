// Settings > Software update (admin only): what runs, what is out, one button, and once it is pressed every step of the update
// until it says how it ended. The updater on the server (deploy/home/updater.sh) does the work and writes where it is; this page
// only reads that, through the restart too: the server goes away for a moment and the page picks up where it was. The page then
// loads itself again, so the screen in front of the person really is the new version.
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { buildDiffers, fetchServerBuild, loadedBuild } from '../app/updateCheck';
import { FieldRow } from '../components/FieldRow';
import { Icon } from '../components/Icon';
import { WorkBar } from '../components/WorkBar';
import { registerAhead } from '../data/pages';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import type { JobProgress } from '../../../shared/progress';
import { isNewer, plain, RESTART_STEP, resultWords, UPDATE_STEPS, type UpdateResult } from '../../../shared/software-update';
import '../styles/settings-calm.css';
import '../styles/settings-glass.css';
import '../styles/setup.css';
import '../styles/software-update.css';

export type Updates = {
  auto: boolean;
  present: boolean;
  expected?: boolean;
  current?: string;
  latest?: string;
  checkedAt?: number;
  last?: { at: number; ok: boolean; to?: string; detail?: string };
  requested?: boolean;
  stuck?: boolean;
  key?: boolean;
  progress?: JobProgress;
  result?: UpdateResult;
  log?: string[];
};
type Tested = { ok: boolean; detail: string; updates?: Updates };
type Api = { setupUpdates: () => Promise<Updates>; setupSend: <T>(what: string, body: unknown, method?: string) => Promise<T> };

/** an update this device asked for: kept over the reload at the end, so the new page can say how it went */
type Follow = { began: number; from?: string; /** the result that was there before: a different one is this update's */ before?: number; over?: UpdateResult };
const FOLLOW = 'evsiu.softwareUpdate';
const readFollow = (): Follow | null => {
  try {
    const f = JSON.parse(sessionStorage.getItem(FOLLOW) ?? 'null') as Follow | null;
    return f && typeof f.began === 'number' ? f : null;
  } catch {
    return null;
  }
};
const keepFollow = (f: Follow | null) => {
  try {
    if (f) sessionStorage.setItem(FOLLOW, JSON.stringify(f));
    else sessionStorage.removeItem(FOLLOW);
  } catch {
    /* storage blocked: the page still follows, it only forgets over a reload */
  }
};

const ASK_MS = 2000;
/** no answer for this long: the server is away */
const AWAY_MS = 5000;
/** away for this long: say what to look at on the server */
const LONG_AWAY_MS = 5 * 60_000;

// asked for while the row that leads here is rested on (data/pages.ts)
let early: { at: number; run: Promise<Updates> } | null = null;
registerAhead('/settings/update', (source) => {
  const api = source as unknown as Partial<Api>;
  if (api.setupUpdates) {
    early = { at: Date.now(), run: api.setupUpdates() };
    early.run.catch(() => (early = null));
  }
});

const day = (at: number) => new Date(at).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' });
const clock = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

export function SoftwareUpdatePage() {
  const { source, profile, toast } = useApp();
  const nav = useNavigate();
  const api = source as unknown as Partial<Api>;
  const admin = !!profile?.isAdmin && !!api.setupUpdates;
  const [u, setU] = useState<Updates | null>(null);
  const [err, setErr] = useState('');
  const [follow, setFollow] = useState<Follow | null>(readFollow);
  const [details, setDetails] = useState(false);
  const [keyOpen, setKeyOpen] = useState(false);
  const [keyTest, setKeyTest] = useState<Tested | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const answered = useRef(Date.now());
  const lastStep = useRef(1);
  const quiet = useRef(0);

  const track = (f: Follow | null) => (keepFollow(f), setFollow(f));
  const following = !!follow && !follow.over;
  const busy = following || !!u?.progress || !!u?.requested;
  // an updater that has just been started reports within seconds
  const missing = !!u && !u.present && !!u.expected;

  const take = (next: Updates) => {
    answered.current = Date.now();
    if (next.progress) lastStep.current = next.progress.step;
    setErr('');
    setU(next);
  };
  useEffect(() => {
    if (!admin) return;
    const run = early && Date.now() - early.at < 15_000 ? early.run : api.setupUpdates!();
    early = null;
    run.then(take, (e: Error) => setErr(e.message));
  }, [admin]); // eslint-disable-line react-hooks/exhaustive-deps

  // while something runs: ask, one question at a time (a server that is restarting answers none of them)
  useEffect(() => {
    if (!admin) return;
    let live = true;
    let asking = false;
    const t = setInterval(() => {
      setNow(Date.now());
      if (asking || document.hidden) return;
      asking = true;
      api.setupUpdates!().then((x) => live && take(x), () => undefined).finally(() => (asking = false));
    }, busy ? ASK_MS : missing ? 5000 : 30_000);
    return () => ((live = false), clearInterval(t));
  }, [admin, busy, missing]); // eslint-disable-line react-hooks/exhaustive-deps
  // the clock beside the running step
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [busy]);

  // the update this device asked for is over once the updater is quiet again and has left a new result
  useEffect(() => {
    if (!u || !follow || follow.over || u.progress || u.requested) return void (quiet.current = 0);
    let over = u.result && u.result.at !== follow.before ? u.result : undefined;
    if (!over) {
      // an updater from before results were written: what runs now tells how it went. Two looks, so a gap between two of its files is not the end
      if (++quiet.current < 3) return;
      over = isNewer(u.current, follow.from) ? { at: Date.now(), state: 'updated', from: follow.from, to: u.current } : isNewer(u.latest, u.current) ? { at: Date.now(), state: 'failed', to: u.latest } : { at: Date.now(), state: 'current', to: u.current };
    }
    const done = { ...follow, over };
    track(done);
    if (over.state !== 'updated') return;
    void fetchServerBuild().then((b) => {
      if (buildDiffers(loadedBuild, b?.web)) location.reload();
    });
  }, [u, follow]); // eslint-disable-line react-hooks/exhaustive-deps
  // seen once: leaving the page puts the ending away (a reload does not run this)
  const over = useRef(follow?.over);
  over.current = follow?.over;
  useEffect(() => () => void (over.current && keepFollow(null)), []);

  useInitialFocus('UPD-main', [!!u]);

  if (!admin) {
    return (
      <div className="page settings-page settings-calm setup-page update-page" data-testid="software-update">
        <h1 className="page-title">Software update</h1>
        <p className="muted settings-intro">Only the admin profile can open Software update.</p>
      </div>
    );
  }

  const start = async () => {
    const before = u?.result?.at;
    lastStep.current = 1;
    quiet.current = 0;
    answered.current = Date.now();
    setNow(Date.now());
    setDetails(false);
    // the page answers the press at once; the server is asked meanwhile
    track({ began: Date.now(), from: u?.current, before });
    try {
      const next = await api.setupSend!<Updates>('update-now', {}, 'POST');
      setU((was) => ({ ...was, ...next, requested: true }));
    } catch (e) {
      track(null);
      toast((e as Error).message, 'err');
    }
  };

  const deploys = !!u && !u.present && !u.expected;
  const latest = u && isNewer(u.latest, u.current) ? u.latest : undefined;
  // a failed update stays on the page until something newer is installed, on every device; the others only where they were asked for
  const ended = follow?.over ?? (!busy && u?.result?.state === 'failed' ? u.result : undefined);
  const old = !ended && !busy && !u?.result && u?.last && !u.last.ok ? u.last : undefined;
  const words = ended ? resultWords(ended) : old ? { title: 'The last update failed', text: old.detail ?? '' } : undefined;
  const good = ended?.state === 'updated' || ended?.state === 'current';

  const p = u?.progress;
  const silent = busy && now - answered.current > AWAY_MS;
  // an updater with other steps than ours (older or newer): its own words, without the list
  const known = !p || p.steps === UPDATE_STEPS.length;
  const step = p?.step ?? lastStep.current;
  const finishing = p?.steps === 1;
  const stuck = busy && !!u?.stuck && !p;
  const checking = busy && !finishing && step === 1 && !latest;
  const heading = busy
    ? stuck ? 'The updater is not responding' : finishing ? 'Connecting the services' : checking ? 'Checking for updates' : u?.latest ? `Updating to version ${plain(u.latest)}` : 'Updating'
    : words ? words.title : latest ? `Version ${plain(latest)} is available` : missing ? 'The updater is not running' : deploys ? 'Updated automatically' : u?.current ? 'evsiu Media is up to date' : 'Software update';
  const measured = typeof p?.frac === 'number' ? ` ${Math.round(p.frac * 100)}%` : '';

  const main = !u?.present
    ? null
    : busy || (ended && !good)
      ? null
      : ended?.state === 'updated'
        ? { label: 'Done', run: () => nav('/settings'), primary: true }
      : latest
        ? { label: 'Update now', run: start, primary: true }
        : { label: 'Check for updates', run: start, primary: false };

  return (
    <div className="page settings-page settings-calm setup-page update-page" data-testid="software-update" data-state={busy ? 'busy' : ended ? ended.state : latest ? 'available' : 'idle'}>
      <h1 className="page-title">Software update</h1>
      {err && !u && <p className="warn" role="alert">{err}</p>}
      {u && (
        <>
          <section className="settings-section update-main">
            <div className="update-head" role="status" aria-live="polite">
              {!busy && words && (
                <span className={`update-mark${good ? ' is-ok' : ended?.state === 'later' ? ' is-later' : ' is-bad'}`} aria-hidden="true">
                  <Icon name={good ? 'check' : ended?.state === 'later' ? 'clock' : 'close'} size={26} />
                </span>
              )}
              <h2 data-testid="update-heading">{heading}</h2>
              {!busy && words?.text && <p data-testid="update-why">{words.text}</p>}
              {u.current && <p className="update-version" data-testid="update-version">Installed version: {plain(u.current)}</p>}
              {!busy && latest && !ended && <p>The server will restart during the update, and anything that is playing will stop.</p>}
              {(missing || stuck) && <p>Please run this command on the server: <code>sudo docker restart evsiu-updater</code></p>}
            </div>

            {busy && !stuck && (
              <div className="update-run" data-testid="update-run">
                <WorkBar progress={p ?? { step, steps: UPDATE_STEPS.length }} label={heading} testId="update-bar" />
                {checking || finishing || !known ? (
                  <p className="update-now" data-testid="update-step">{p && !checking ? `${p.label}${measured}` : 'Contacting GitHub'}</p>
                ) : (
                  <ol className="update-steps" data-testid="update-steps">
                    {UPDATE_STEPS.map((name, i) => {
                      const n = i + 1;
                      const state = n < step ? 'done' : n === step ? 'on' : 'next';
                      return (
                        <li key={name} className={`is-${state}`} aria-current={state === 'on' ? 'step' : undefined}>
                          <span className="update-tick" aria-hidden="true">{state === 'done' ? <Icon name="check" size={14} /> : null}</span>
                          <span>{state === 'on' && p?.label && p.label.startsWith('Going back') ? p.label : name}</span>
                          {state === 'on' && <span className="update-frac">{measured}</span>}
                        </li>
                      );
                    })}
                  </ol>
                )}
                <p className="update-aside" data-testid="update-aside">
                  {silent && now - answered.current > LONG_AWAY_MS
                    ? 'The server has not come back yet. Please check on the server that Docker is running.'
                    : silent ? (step >= RESTART_STEP - 1 ? 'The server is restarting. This page will continue when the server is back.' : 'The server is not answering right now. This page will continue when the server is back.')
                    : follow ? `Elapsed time: ${clock(now - follow.began)}` : ' '}
                </p>
              </div>
            )}

            <FocusSection focusKey="UPD-actions" className="setup-actions update-actions" row>
              {main && (
                <Focusable focusKey="UPD-main" className={`btn btn-pill${main.primary ? ' btn-primary' : ''}`} testId={ended?.state === 'updated' ? 'update-done' : 'update-start'} onEnter={() => void main.run()}>{main.label}</Focusable>
              )}
              {!main && u.present && !busy && (
                <Focusable focusKey="UPD-main" className="btn btn-pill btn-primary" testId="update-again" onEnter={() => void start()}>Try again</Focusable>
              )}
              {u.present && (busy || (ended && !good) || !!old) && (
                <Focusable focusKey={busy ? 'UPD-main' : 'UPD-details'} className="btn btn-pill" testId="update-details" onEnter={() => setDetails(!details)}>{details ? 'Hide details' : 'Show details'}</Focusable>
              )}
              {!u.present && (
                <Focusable focusKey="UPD-main" className="btn btn-pill" testId="update-back" onEnter={() => nav('/settings/server')}>Back to settings</Focusable>
              )}
            </FocusSection>
            {details && u.present && (busy || (ended && !good) || !!old) && (
              <pre className="update-log" data-testid="update-log">{u.log?.length ? u.log.slice(-14).join('\n') : 'No details yet'}</pre>
            )}
          </section>

          {u.present && (
            <section className="settings-section">
              <FocusSection focusKey="UPD-options" className="settings-list">
                <Focusable
                  focusKey="UPD-auto"
                  className="setting"
                  testId="update-auto"
                  onEnter={() => {
                    api.setupSend!<Updates>('updates', { auto: !u.auto }).then((x) => setU({ ...u, ...x }), (e: Error) => toast(e.message, 'err'));
                  }}
                >
                  <span className="setting-label">
                    Automatic updates
                    <small>New versions are installed at night when nothing is playing.</small>
                  </span>
                  <span className="setting-val">{u.auto ? 'On' : 'Off'}</span>
                </Focusable>
                <Focusable focusKey="UPD-key" className="setting" testId="setup-open-github-key" onEnter={() => setKeyOpen(!keyOpen)}>
                  <span className="setting-label">
                    GitHub key
                    {keyTest && <small>{keyTest.detail}</small>}
                  </span>
                  <span className="setting-val">{u.key ? 'Saved' : 'Not set'} <Icon name={keyOpen ? 'chevronDown' : 'chevronRight'} size={16} /></span>
                </Focusable>
                {keyOpen && (
                  <KeyForm
                    saved={!!u.key}
                    save={(key) => api.setupSend!<Tested>('github-key', { key })}
                    onDone={(r) => {
                      setKeyTest(r);
                      if (r.updates) setU({ ...u, ...r.updates });
                      toast(r.detail, r.ok ? 'ok' : 'err');
                    }}
                  />
                )}
                {!!u.checkedAt && (
                  <div className="setting update-fact">
                    <span className="setting-label">Last checked</span>
                    <span className="setting-val" data-testid="update-checked">{day(u.checkedAt)}</span>
                  </div>
                )}
                {!!u.last?.ok && !!u.last.to && (
                  <div className="setting update-fact">
                    <span className="setting-label">Last update</span>
                    <span className="setting-val">{plain(u.last.to)} · {day(u.last.at)}</span>
                  </div>
                )}
              </FocusSection>
            </section>
          )}
        </>
      )}
    </div>
  );
}

const GITHUB_KEY_STEPS = [
  'Accept the GitHub invite (email from GitHub) and sign in on github.com.',
  'Settings › Developer settings › Personal access tokens › Tokens (classic) › Generate new token (classic).',
  'Tick repo and read:packages, choose No expiration, then Generate token.',
  'Copy the key (starts with ghp_), paste it here, then Test and save.',
];

/** the GitHub key for updates: steps to make one, a password box, Save (tested by the server first) */
function KeyForm({ saved, save, onDone }: { saved: boolean; save: (key: string) => Promise<Tested>; onDone: (r: Tested) => void }) {
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const go = async (k: string) => {
    setBusy(true);
    try {
      const r = await save(k);
      onDone(r);
      if (r.ok) setKey('');
    } catch (e) {
      onDone({ ok: false, detail: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="setup-form" data-testid="setup-form-github-key">
      <ol className="muted setup-steps">{GITHUB_KEY_STEPS.map((x) => <li key={x}>{x}</li>)}</ol>
      {busy && <WorkBar label="Testing the key with GitHub" />}
      <FocusSection focusKey="UPD-key-form" className="setup-fields">
        <FieldRow focusKey="UPD-key-field" className="setup-field">
          <span>Key</span>
          <input className="setup-input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved ? 'Saved ••••' : 'ghp_…'} autoComplete="new-password" spellCheck={false} data-testid="setup-input-github-key" aria-label="GitHub key" />
        </FieldRow>
      </FocusSection>
      <FocusSection focusKey="UPD-key-actions" className="setup-actions" row>
        <Focusable className="btn btn-pill btn-primary" testId="setup-save-github-key" disabled={busy || !key.trim()} onEnter={() => go(key.trim())}>{busy ? 'Testing…' : 'Test and save'}</Focusable>
        {saved && <Focusable className="btn btn-pill" testId="setup-remove-github-key" disabled={busy} onEnter={() => go('')}>Remove</Focusable>}
      </FocusSection>
    </div>
  );
}
