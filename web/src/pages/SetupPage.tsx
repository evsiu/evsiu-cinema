// Settings > Setup (admin only): every service the server talks to, each with a light for
// its real state (server/src/setup/health.ts), never only "a key is filled in". Open one to type its
// address / key, Test it, and Save. Keys are write-only: a saved key shows as dots and its last 4 characters, never in
// full. Saved values take effect after a restart (one button). Automatic updates: one switch at the top.
import { Fragment, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { FieldRow } from '../components/FieldRow';
import { Icon } from '../components/Icon';
import { isTvClient } from '../art/loader';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import '../styles/settings-calm.css';
import '../styles/settings-glass.css';
import '../styles/setup.css';
import { StorageForm, storageWord, type StorageApi, type StorageView } from './StorageSection';
import { useSetupHealth, type ServiceCheck } from './useSetupHealth';
import { WorkBar, workLine } from '../components/WorkBar';
import type { JobProgress } from '../../../shared/progress';

type Field = { env: string; label: string; kind: 'url' | 'secret' | 'text'; placeholder?: string; optional?: boolean; set: boolean; source: 'saved' | 'server' | null; hint?: string };
/** live: what the service that really holds it says (the Usenet indexers are in Prowlarr, not typed here) */
type Group = { id: string; label: string; about: string; help?: string; required: boolean; testable: boolean; fields: Field[]; steps?: string[]; live?: { set: boolean; detail: string }; names?: string[] };
type Updates = { auto: boolean; present: boolean; expected?: boolean; current?: string; latest?: string; checkedAt?: number; last?: { at: number; ok: boolean; to?: string; detail?: string }; requested?: boolean; stuck?: boolean; key?: boolean; progress?: JobProgress };
type View = { groups: Group[]; restartPending: boolean; canRestart: boolean; bootProblem?: string; updates: Updates; away?: { url?: string; ip?: string }; provider?: { pending: boolean; stuck?: boolean; ok?: boolean; detail?: string; progress?: JobProgress } };
type Api = {
  setupView: (quiet?: boolean) => Promise<View>;
  setupSave: (v: Record<string, string | null>) => Promise<View>;
  setupTest: (g: string, v: Record<string, string>) => Promise<Tested>;
  setupRestart: () => Promise<{ ok: boolean }>;
  setupSend: <T>(what: string, body: unknown, method?: string) => Promise<T>;
} & Partial<StorageApi>;

// optional fields have a working default (port 563, 20 connections) or are extras (a GIF key): never "incomplete" for them
const complete = (g: Group) => (g.live ? g.live.set : g.fields.every((f) => f.set || f.optional));
const anySet = (g: Group) => g.fields.some((f) => f.set) || !!g.live;
type Tested = { ok: boolean; detail: string; warn?: boolean; at?: number };
/** a Test result stays this long at least, then the next check of the service takes over */
const TEST_MS = 20_000;
/** a long job is running or asked for: the page follows it every few seconds (bars), else it stays still */
const FOLLOW_MS = 3000;

export function SetupPage() {
  const { source, profile, toast } = useApp();
  const nav = useNavigate();
  const api = source as unknown as Partial<Api>;
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, Tested>>({});
  const [restarting, setRestarting] = useState(false);
  const [storage, setStorage] = useState<StorageView | null>(null);
  const [saves, setSaves] = useState(0);
  const { health, at: checkedAt, failed } = useSetupHealth(source, !!profile?.isAdmin, saves, true);
  const checks = new Map((health?.services ?? []).map((x) => [x.id, x]));
  useInitialFocus('SETUP-updates', [!!v]);

  useEffect(() => {
    if (!api.setupView) return;
    api.setupView().then(setV, (e: Error) => setErr(e.message));
    api.setupStorage?.().then(setStorage, () => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // a saved storage plan: follow it until the updater has switched over
  const storageBusy = !!storage?.progress;
  useEffect(() => {
    if ((!storage?.pending && !storageBusy) || !api.setupStorage) return;
    const t = setInterval(() => api.setupStorage!().then(setStorage, () => undefined), storageBusy ? FOLLOW_MS : 20_000);
    return () => clearInterval(t);
  }, [!!storage?.pending, storageBusy]); // eslint-disable-line react-hooks/exhaustive-deps
  // after "Update now": follow it until the updater has picked it up (the app may restart under us: errors just wait)
  // a bar on screen is followed every few seconds; a request the updater hasn't looked at for minutes (stuck) only slowly
  const waiting = !!v?.updates?.requested || !!v?.updates?.progress || !!v?.provider?.pending;
  const slow = !v?.updates?.progress && !v?.provider?.progress && (!!v?.updates?.stuck || !!v?.provider?.stuck);
  useEffect(() => {
    if (!waiting || !api.setupView) return;
    const t = setInterval(() => api.setupView!(true).then(setV, () => undefined), slow ? 20_000 : FOLLOW_MS);
    return () => clearInterval(t);
  }, [waiting, slow]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!profile?.isAdmin || !api.setupView) {
    return (
      <div className="page settings-page settings-calm setup-page" data-testid="setup-page">
        <h1 className="page-title">Setup</h1>
        <p className="muted settings-intro">Only the admin profile can open Setup.</p>
      </div>
    );
  }

  const restart = async () => {
    setRestarting(true);
    try {
      await api.setupRestart!();
      // the server comes back by itself; reload once it answers again
      const t0 = Date.now();
      const wait = () => setTimeout(() => {
        api.setupView!().then(() => location.reload(), () => (Date.now() - t0 < 120_000 ? wait() : setRestarting(false)));
      }, 3000);
      wait();
    } catch (e) {
      setRestarting(false);
      toast((e as Error).message, 'err');
    }
  };

  const u = v?.updates;
  const updateFailed = !!health?.attention.some((a) => a.id === 'updates');
  // the owner's own server: no updater by design (its deploys keep it current)
  const deploys = !!u && !u.present && !u.expected;
  return (
    <div className="page settings-page settings-calm setup-page" data-testid="setup-page">
      <h1 className="page-title">Setup</h1>
      {err && <p className="warn" role="alert">{err}</p>}
      {v?.bootProblem && (
        <p className="warn setup-boot" role="alert" data-testid="setup-boot-problem">
          A saved value stopped the server starting, so it is using its own settings for now. Fix the red row below, Save, then Restart.
          <small>{v.bootProblem}</small>
        </p>
      )}
      {v && (
        <>
          <section className="settings-section">
            <FocusSection focusKey="SETUP-top" className="settings-list">
              <Focusable
                focusKey="SETUP-updates"
                className="setting"
                testId="setup-updates"
                label={`Automatic updates: ${deploys ? 'On' : u?.auto ? 'On' : 'Off'}`}
                onEnter={async () => {
                  if (deploys) return; // updated by its deploys: there is no switch to flip here
                  try {
                    const next = await api.setupSend!<Updates>('updates', { auto: !u?.auto });
                    setV({ ...v, updates: next });
                  } catch (e) {
                    toast((e as Error).message, 'err');
                  }
                }}
              >
                <span className="setting-label">
                  Automatic updates
                  <small data-testid="setup-version">{versionLine(u)}</small>
                </span>
                <span className="setting-val">{deploys ? 'On' : <>{u?.auto ? 'On' : 'Off'} <Icon name="chevronRight" size={16} /></>}</span>
              </Focusable>
              {u?.present && api.setupSend && (
                <Focusable
                  focusKey="SETUP-update-now"
                  className="setting"
                  testId="setup-update-now"
                  disabled={!!u.requested || !!u.progress}
                  onEnter={async () => {
                    try {
                      const next = await api.setupSend!<Updates>('update-now', {}, 'POST');
                      setV({ ...v, updates: next });
                      toast(newer(u) ? 'Updating: the app restarts by itself in a few minutes' : 'Checking for a new version', 'ok');
                    } catch (e) {
                      toast((e as Error).message, 'err');
                    }
                  }}
                >
                  <span className="setting-label">
                    {u.progress ? (u.progress.steps === 1 ? 'Finishing the update' : newer(u) ? `Updating to ${u.latest!.replace(/^v/, '')}` : u.progress.step > 1 ? 'Updating' : 'Checking for updates') : newer(u) ? `Update now to ${u.latest!.replace(/^v/, '')}` : 'Check for updates'}
                    <small data-testid="setup-update-line">{u.progress ? (u.progress.step === 1 && u.progress.steps > 1 && !newer(u) ? '' : workLine(u.progress, 'Working')) : u.stuck ? 'Not started yet: on the server, run once: sudo docker restart evsiu-updater' : u.requested ? 'Starting…' : newer(u) ? 'Keeps your keys, profiles and data' : u.checkedAt ? `Last checked ${new Date(u.checkedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}</small>
                    {(u.progress || (u.requested && !u.stuck)) && <WorkBar progress={u.progress} label={u.progress ? undefined : 'Starting'} testId="setup-update-bar" />}
                  </span>
                  <span className="setting-val">{u.requested || u.progress ? '' : newer(u) ? 'Update' : 'Check'} <Icon name="chevronRight" size={16} /></span>
                </Focusable>
              )}
              {u?.present && api.setupSend && (
                <Focusable focusKey="SETUP-github-key" className="setting" testId="setup-open-github-key" onEnter={() => setOpen(open === 'github-key' ? null : 'github-key')}>
                  <i className={`setup-dot ${tests['github-key'] ? (tests['github-key'].ok ? (u.key ? 'ok' : 'part') : 'bad') : updateFailed && /key/i.test(u.last?.detail ?? '') ? 'bad' : u.key ? 'set' : 'part'}`} aria-hidden="true" />
                  <span className="setting-label">
                    GitHub key
                    <small>{tests['github-key']?.detail ?? (u.key ? 'Saved: updates download the signed app' : 'Needed once this copy is private (it will be soon)')}</small>
                  </span>
                  <span className="setting-val"><Icon name={open === 'github-key' ? 'chevronDown' : 'chevronRight'} size={16} /></span>
                </Focusable>
              )}
              {open === 'github-key' && api.setupSend && (
                <KeyForm
                  saved={!!u?.key}
                  save={(key) => api.setupSend!<{ ok: boolean; detail: string; updates?: Updates }>('github-key', { key })}
                  onDone={(r) => {
                    setTests({ ...tests, 'github-key': r });
                    if (r.updates) setV({ ...v, updates: r.updates });
                    toast(r.detail, r.ok ? 'ok' : 'err');
                  }}
                />
              )}
              {v.restartPending && (
                <Focusable className="setting setup-restart" testId="setup-restart" disabled={restarting || !v.canRestart} onEnter={restart}>
                  <span className="setting-label">
                    {v.canRestart ? 'Restart to use the new settings' : 'Restart the server to use the new settings'}
                    {restarting && <WorkBar label="Restarting" testId="setup-restart-bar" />}
                  </span>
                  {v.canRestart && <span className="setting-val">{restarting ? 'Restarting…' : 'Restart'}</span>}
                </Focusable>
              )}
            </FocusSection>
          </section>
          <section className="settings-section">
            <FocusSection focusKey="SETUP-groups" className="settings-list">
              {v.groups.map((g) => {
                const tested = tests[g.id];
                // what was just tested by hand, else what the server's own check found
                const t = tested && checkedAt < (tested.at ?? 0) + TEST_MS ? tested : undefined;
                const c = checks.get(g.id);
                const state = lightOf(g, t, c);
                const said = t?.detail ?? (c && (c.state !== 'ok' || g.testable) ? c.detail : undefined);
                const prov = g.id === 'usenet' ? v.provider : undefined;
                return (
                  <Fragment key={g.id}>
                    <Focusable className={`setting${(t && !t.ok) || (c && c.state !== 'ok') ? ' setting-says' : ''}`} focusKey={`SETUP-${g.id}`} testId={`setup-open-${g.id}`} label={`${g.label}: ${said ?? (state === 'set' && failed ? 'couldn’t check it just now' : statusWord(state))}`} onEnter={() => setOpen(open === g.id ? null : g.id)}>
                      <i className={`setup-dot ${state}`} aria-hidden="true" />
                      <span className="setting-label">
                        {g.label}
                        <small>{t ? t.detail : prov?.pending && !prov.stuck ? workLine(prov.progress, 'Sending to AltMount') : c && c.state !== 'ok' ? c.detail : (g.live?.detail ?? (g.id === 'prowlarr' && c ? c.detail : g.about))}</small>
                        {prov?.pending && !prov.stuck && <WorkBar progress={prov.progress ?? { step: 1, steps: 2, label: 'Starting' }} testId="setup-provider-bar" />}
                      </span>
                      <span className="setting-val"><Icon name={open === g.id ? 'chevronDown' : 'chevronRight'} size={16} /></span>
                    </Focusable>
                    {open === g.id && (
                      <GroupForm
                        g={g}
                        check={c}
                        note={g.id === 'usenet' && !(v.provider?.pending && !v.provider.stuck) ? providerNote(v.provider) : undefined}
                        api={api as Api}
                        onSaved={(nv, msg) => {
                          setV(nv);
                          setTests(({ [g.id]: _, ...rest }) => rest);
                          setSaves((n) => n + 1);
                          toast(msg ?? 'Saved', 'ok');
                        }}
                        onTested={(r) => setTests({ ...tests, [g.id]: { ...r, at: Date.now() } })}
                      />
                    )}
                  </Fragment>
                );
              })}
            </FocusSection>
          </section>
          {storage && api.setupStorage && (
            <section className="settings-section">
              <FocusSection focusKey="SETUP-storage" className="settings-list">
                <Focusable className="setting" focusKey="SETUP-storage-row" testId="setup-open-storage" label={`Storage and speed: ${storageWord(storage)}`} onEnter={() => setOpen(open === 'storage' ? null : 'storage')}>
                  <i className={`setup-dot ${storage.result && !storage.result.ok ? 'bad' : storage.pending || storage.progress ? 'part' : 'ok'}`} aria-hidden="true" />
                  <span className="setting-label">
                    Storage and speed
                    <small>{storage.progress ? workLine(storage.progress, 'Switching over') : storageWord(storage)}</small>
                    {storage.progress && <WorkBar progress={storage.progress} testId="setup-storage-bar" />}
                  </span>
                  <span className="setting-val"><Icon name={open === 'storage' ? 'chevronDown' : 'chevronRight'} size={16} /></span>
                </Focusable>
                {open === 'storage' && <StorageForm v={storage} api={api as StorageApi} onView={setStorage} toast={toast} />}
              </FocusSection>
            </section>
          )}
          <section className="settings-section">
            <FocusSection focusKey="SETUP-away" className="settings-list">
              <Focusable className="setting" focusKey="SETUP-away-row" testId="setup-open-away" label={`Away from home: ${v.away ? 'set up' : 'not set up'}`} onEnter={() => setOpen(open === 'away' ? null : 'away')}>
                <i className={`setup-dot ${v.away ? 'set' : 'off'}`} aria-hidden="true" />
                <span className="setting-label">
                  Away from home
                  <small>{v.away ? (v.away.url ?? `http://${v.away.ip}`) : 'Watch over 5G or on other Wi-Fi with Tailscale (free, private)'}</small>
                </span>
                <span className="setting-val"><Icon name={open === 'away' ? 'chevronDown' : 'chevronRight'} size={16} /></span>
              </Focusable>
              {open === 'away' && (
                <div className="setup-form" data-testid="setup-form-away">
                  <Steps steps={v.away ? AWAY_USE : AWAY_SETUP} />
                </div>
              )}
            </FocusSection>
          </section>
          <section className="settings-section">
            <FocusSection focusKey="SETUP-more" className="settings-list">
              <Focusable className="setting" onEnter={() => nav('/settings/server')} testId="setup-back">
                <span>Back to Settings</span>
              </Focusable>
            </FocusSection>
          </section>
        </>
      )}
    </div>
  );
}

/** a newer release than the one running */
function newer(u?: Updates): boolean {
  if (!u?.latest || !u.current) return false;
  const n = (x: string) => x.replace(/^v/, '').split('.').map(Number);
  const [a, b] = [n(u.latest), n(u.current)];
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
}

function versionLine(u?: Updates): string {
  // no updater here by design (the owner's own server, updated by its deploys): nothing is wrong, say so calmly
  if (u && !u.present && !u.expected) return u.current ? `Version ${u.current.replace(/^v/, '')} · Kept up to date automatically` : 'Kept up to date automatically';
  if (!u?.present) return 'Updater not running: on the server, run sudo docker restart evsiu-updater';
  const cur = u.current ? `Version ${u.current.replace(/^v/, '')}` : 'Version unknown';
  // a newer release that could not be installed: say why (a missing GitHub key, a rollback), not only that it exists
  if (u.latest && u.current && u.latest !== u.current) return u.last && !u.last.ok && u.last.to === u.latest ? `${cur} · ${u.last.detail || 'last update rolled back'}` : `${cur} · ${u.latest.replace(/^v/, '')} available`;
  if (u.last && !u.last.ok) return `${cur} · ${u.last.detail || 'last update rolled back'}`;
  return `${cur} · up to date`;
}

/** the GitHub key for updates: steps to make one, a password box, Save (tested by the server first) */
function KeyForm({ saved, save, onDone }: { saved: boolean; save: (key: string) => Promise<{ ok: boolean; detail: string; updates?: Updates }>; onDone: (r: { ok: boolean; detail: string; updates?: Updates }) => void }) {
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
      <Steps steps={GITHUB_KEY_STEPS} />
      {busy && <WorkBar label="Testing the key with GitHub" />}
      <FocusSection focusKey="SETUP-form-github-key" className="setup-fields">
        <FieldRow focusKey="SETUP-field-github-key" className="setup-field">
          <span>Key</span>
          <input className="setup-input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved ? 'Saved ••••' : 'ghp_…'} autoComplete="new-password" spellCheck={false} data-testid="setup-input-github-key" aria-label="GitHub key" />
        </FieldRow>
      </FocusSection>
      <FocusSection focusKey="SETUP-actions-github-key" className="setup-actions" row>
        <Focusable className="btn btn-pill btn-primary" testId="setup-save-github-key" disabled={busy || !key.trim()} onEnter={() => go(key.trim())}>
          {busy ? 'Testing…' : 'Test and save'}
        </Focusable>
        {saved && (
          <Focusable className="btn btn-pill" testId="setup-remove-github-key" disabled={busy} onEnter={() => go('')}>
            Remove
          </Focusable>
        )}
      </FocusSection>
    </div>
  );
}

const GITHUB_KEY_STEPS = [
  'Accept the GitHub invite (email from GitHub) and sign in on github.com.',
  'Settings › Developer settings › Personal access tokens › Tokens (classic) › Generate new token (classic).',
  'Tick repo and read:packages, choose No expiration, then Generate token.',
  'Copy the key (starts with ghp_), paste it here, then Test and save.',
];
const AWAY_SETUP = [
  'On the computer running evsiu Media, run: sudo /opt/evsiu/deploy/home/install.sh --tailscale',
  'Open the sign-in link it prints and log in to your own Tailscale account (free).',
  'It prints your away address and shows it here.',
  'On TrueNAS or Synology: install Tailscale from its app store first, sign in there, then run step 1.',
];
const AWAY_USE = [
  'On your phone or laptop, install the Tailscale app and sign in to the same account.',
  'Open the address above. It works over 5G and any Wi-Fi, and nothing is opened to the internet.',
  'Fire TV or a TV away from home: install Tailscale on it too, then type the address in the app.',
];

/** short numbered steps: where each value comes from and where it goes */
function Steps({ steps }: { steps: string[] }) {
  return (
    <ol className="muted setup-steps" data-testid="setup-steps">
      {steps.map((x) => (
        <li key={x}>{x}</li>
      ))}
    </ol>
  );
}

/** "Add another provider" on the Usenet provider row: straight into AltMount (it tests the login first), never kept here */
function ProviderAdd({ api, onSaved, onTested }: { api: Api; onSaved: (v: View, msg?: string) => void; onTested: (r: { ok: boolean; detail: string }) => void }) {
  const [open, setOpen] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [backup, setBackup] = useState(true);
  const [busy, setBusy] = useState(false);
  if (!open) {
    return (
      <FocusSection focusKey="SETUP-provider-add" className="setup-actions" row>
        <Focusable className="btn btn-pill" testId="setup-provider-add-open" onEnter={() => setOpen(true)}>
          Add another provider
        </Focusable>
      </FocusSection>
    );
  }
  const fields: Array<{ k: string; label: string; ph: string; secret?: boolean }> = [
    { k: 'host', label: 'Server address', ph: 'news.eweka.nl' },
    { k: 'port', label: 'Port', ph: '563' },
    { k: 'user', label: 'User name', ph: '' },
    { k: 'pass', label: 'Password', ph: '', secret: true },
    { k: 'connections', label: 'Connections', ph: '10' },
  ];
  return (
    <div className="setup-add" data-testid="setup-provider-form">
      {busy && <WorkBar label="Testing it and adding it to AltMount" testId="setup-busy-provider-add" />}
      <FocusSection focusKey="SETUP-provider-add-fields" className="setup-fields">
        {fields.map((f) => (
          <FieldRow key={f.k} focusKey={`SETUP-field-provider-${f.k}`} className="setup-field">
            <span>{f.label}</span>
            <input
              className="setup-input mono"
              type={f.secret ? 'password' : 'text'}
              value={vals[f.k] ?? ''}
              onChange={(e) => setVals({ ...vals, [f.k]: e.target.value })}
              placeholder={f.ph}
              autoComplete={f.secret ? 'new-password' : 'off'}
              spellCheck={false}
              data-testid={`setup-provider-${f.k}`}
              aria-label={`New provider ${f.label}`}
            />
          </FieldRow>
        ))}
      </FocusSection>
      <FocusSection focusKey="SETUP-provider-add-actions" className="setup-actions" row>
        <Focusable className="btn btn-pill" testId="setup-provider-backup" label={backup ? 'Backup: only fills pieces the others are missing. Press to use it all the time' : 'Used all the time. Press to make it a backup'} extraProps={{ 'aria-pressed': String(backup) }} onEnter={() => setBackup(!backup)}>
          {backup ? 'As a backup' : 'Used all the time'}
        </Focusable>
        <Focusable
          className="btn btn-pill btn-primary"
          testId="setup-provider-add"
          disabled={busy || !vals.host?.trim() || !vals.user?.trim() || !vals.pass}
          onEnter={async () => {
            setBusy(true);
            try {
              const r = await api.setupSend<{ ok: boolean; detail: string; view: View }>('provider', { ...vals, backup }, 'POST');
              onSaved(r.view, r.detail);
              setVals({});
              setOpen(false);
            } catch (e) {
              onTested({ ok: false, detail: (e as Error).message });
            } finally {
              setBusy(false);
            }
          }}
        >
          {busy ? 'Adding…' : 'Add'}
        </Focusable>
      </FocusSection>
    </div>
  );
}

const statusWord = (state: string) => (state === 'ok' ? 'working' : state === 'set' ? 'set, not checked' : state === 'bad' ? 'needed' : state === 'part' ? 'incomplete' : 'optional');

/** the light: a check or a test decides. Without one it only says how much is filled in, and never green */
function lightOf(g: Group, t: Tested | undefined, c: ServiceCheck | undefined): string {
  if (t) return t.ok ? (t.warn ? 'part' : 'ok') : 'bad';
  if (c) return c.state === 'warn' ? 'part' : c.state;
  return complete(g) ? 'set' : g.required ? 'bad' : anySet(g) ? 'part' : 'off';
}

/** where a provider change stands on its way into AltMount */
function providerNote(p: View['provider']): string | undefined {
  if (!p) return undefined;
  if (p.pending) return p.stuck ? 'Not sent to AltMount yet: on the server, run once: sudo docker restart evsiu-updater' : 'Sending to AltMount…';
  return p.detail;
}

function GroupForm({ g, check, api, note, onSaved, onTested }: { g: Group; check?: ServiceCheck; api: Api; note?: string; onSaved: (v: View, msg?: string) => void; onTested: (r: { ok: boolean; detail: string }) => void }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('');
  const typed = Object.fromEntries(Object.entries(vals).filter(([, x]) => x.trim()));
  // the indexers live in Prowlarr: this row lists them and adds more (Add), it never stores one here
  const addsIndexer = g.id === 'indexer' && !!g.names && !!api.setupSend;
  return (
    <div className="setup-form" data-testid={`setup-form-${g.id}`}>
      {g.steps && <Steps steps={g.steps} />}
      {note && (
        <p className="muted setup-help" data-testid={`setup-note-${g.id}`} role="status">
          {note}
        </p>
      )}
      {addsIndexer && g.names!.length > 0 && (
        <ul className="setup-have" data-testid="setup-indexers">
          {g.names!.map((n) => (
            <li key={n}>
              <i className={`setup-dot ${check?.paused?.includes(n) ? 'bad' : check ? 'ok' : 'set'}`} aria-hidden="true" />
              {n}{check?.paused?.includes(n) ? ' (paused)' : ''}
            </li>
          ))}
        </ul>
      )}
      {g.id === 'usenet' && !!g.names && (
        <ul className="setup-have" data-testid="setup-providers">
          {g.names.map((n) => (
            <li key={n}>
              <i className={`setup-dot ${check && n.replace(/ \(backup\)$/, '') === g.fields.find((f) => f.env === 'NNTP_HOST')?.hint ? (check.state === 'warn' ? 'part' : check.state) : 'set'}`} aria-hidden="true" />
              {n}
            </li>
          ))}
        </ul>
      )}
      {busy && <WorkBar label={busy === 'test' ? `Testing ${g.label}` : g.id === 'indexer' ? 'Adding it to Prowlarr' : 'Saving'} testId={`setup-busy-${g.id}`} />}
      <FocusSection focusKey={`SETUP-form-${g.id}`} className="setup-fields">
        {g.fields.map((f) => (
          <FieldRow key={f.env} focusKey={`SETUP-field-${f.env}`} className="setup-field">
            <span>{f.label}</span>
            <input
              className="setup-input mono"
              type={f.kind === 'secret' ? 'password' : 'text'}
              value={vals[f.env] ?? ''}
              onChange={(e) => setVals({ ...vals, [f.env]: e.target.value })}
              placeholder={f.set ? (f.kind === 'secret' ? `Saved ${f.hint ? `•••• ${f.hint}` : '••••'}` : (f.hint ?? 'Saved')) : (f.placeholder ?? '')}
              autoComplete={f.kind === 'secret' ? 'new-password' : 'off'}
              spellCheck={false}
              data-testid={`setup-input-${f.env}`}
              aria-label={`${g.label} ${f.label}`}
            />
          </FieldRow>
        ))}
      </FocusSection>
      <FocusSection focusKey={`SETUP-actions-${g.id}`} className="setup-actions" row>
        {g.testable && (
          <Focusable
            className="btn btn-pill"
            testId={`setup-test-${g.id}`}
            disabled={!!busy}
            onEnter={async () => {
              setBusy('test');
              try {
                onTested(await api.setupTest(g.id, typed));
              } catch (e) {
                onTested({ ok: false, detail: (e as Error).message });
              } finally {
                setBusy('');
              }
            }}
          >
            {busy === 'test' ? 'Testing…' : 'Test'}
          </Focusable>
        )}
        <Focusable
          className="btn btn-pill btn-primary"
          testId={`setup-save-${g.id}`}
          disabled={!!busy || !Object.keys(typed).length}
          onEnter={async () => {
            setBusy('save');
            try {
              if (addsIndexer) {
                // straight into Prowlarr, as many as you like: nothing is kept on this page
                const r = await api.setupSend<{ ok: boolean; detail: string; view: View }>('indexer', { name: typed.USENET_INDEXER_NAME ?? '', key: typed.USENET_INDEXER_API_KEY ?? '' }, 'POST');
                onSaved(r.view, r.detail);
              } else onSaved(await api.setupSave(typed));
              setVals({});
            } catch (e) {
              onTested({ ok: false, detail: (e as Error).message });
            } finally {
              setBusy('');
            }
          }}
        >
          {busy === 'save' ? (addsIndexer ? 'Adding…' : 'Saving…') : addsIndexer ? (g.names?.length ? 'Add another' : 'Add') : 'Save'}
        </Focusable>
        {g.fields.some((f) => f.source === 'saved') && (
          <Focusable
            className="btn btn-pill"
            testId={`setup-clear-${g.id}`}
            disabled={!!busy}
            label={`Clear what was saved here for ${g.label}`}
            onEnter={async () => {
              setBusy('save');
              try {
                onSaved(await api.setupSave(Object.fromEntries(g.fields.filter((f) => f.source === 'saved').map((f) => [f.env, null]))));
              } finally {
                setBusy('');
              }
            }}
          >
            Clear
          </Focusable>
        )}
        {g.help && !isTvClient() && (
          <a className="btn btn-pill setup-help" href={g.help} target="_blank" rel="noreferrer">
            Where to find it
          </a>
        )}
      </FocusSection>
      {g.id === 'usenet' && !!g.names && !!api.setupSend && <ProviderAdd api={api} onSaved={onSaved} onTested={onTested} />}
    </div>
  );
}
