// Settings > Setup (admin only): every service the server talks to, each with a status dot. Open one to type its
// address / key, Test it, and Save. Keys are write-only: a saved key shows as dots and its last 4 characters, never in
// full. Saved values take effect after a restart (one button). Automatic updates: one switch at the top.
import { Fragment, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useApp } from '../app/context';
import { Icon } from '../components/Icon';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import '../styles/settings-calm.css';
import '../styles/settings-glass.css';
import '../styles/setup.css';
import { StorageForm, storageWord, type StorageApi, type StorageView } from './StorageSection';

type Field = { env: string; label: string; kind: 'url' | 'secret' | 'text'; placeholder?: string; set: boolean; source: 'saved' | 'server' | null; hint?: string };
type Group = { id: string; label: string; about: string; help?: string; required: boolean; testable: boolean; fields: Field[]; steps?: string[] };
type Updates = { auto: boolean; present: boolean; current?: string; latest?: string; checkedAt?: number; last?: { at: number; ok: boolean; to?: string; detail?: string }; requested?: boolean; stuck?: boolean; key?: boolean };
type View = { groups: Group[]; restartPending: boolean; canRestart: boolean; bootProblem?: string; updates: Updates; away?: { url?: string; ip?: string }; provider?: { pending: boolean; stuck?: boolean; ok?: boolean; detail?: string } };
type Api = {
  setupView: () => Promise<View>;
  setupSave: (v: Record<string, string | null>) => Promise<View>;
  setupTest: (g: string, v: Record<string, string>) => Promise<{ ok: boolean; detail: string }>;
  setupRestart: () => Promise<{ ok: boolean }>;
  setupSend: <T>(what: string, body: unknown, method?: string) => Promise<T>;
} & Partial<StorageApi>;

const complete = (g: Group) => g.fields.every((f) => f.set || f.env === 'NNTP_PORT' || f.env === 'NTFY_TOKEN' || f.env === 'KLIPY_API_KEY');
const anySet = (g: Group) => g.fields.some((f) => f.set);

export function SetupPage() {
  const { source, profile, toast } = useApp();
  const nav = useNavigate();
  const api = source as unknown as Partial<Api>;
  const [v, setV] = useState<View | null>(null);
  const [err, setErr] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const [tests, setTests] = useState<Record<string, { ok: boolean; detail: string }>>({});
  const [restarting, setRestarting] = useState(false);
  const [storage, setStorage] = useState<StorageView | null>(null);
  useInitialFocus('SETUP-updates', [!!v]);

  useEffect(() => {
    if (!api.setupView) return;
    api.setupView().then(setV, (e: Error) => setErr(e.message));
    api.setupStorage?.().then(setStorage, () => undefined);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // a saved storage plan: follow it until the updater has switched over
  useEffect(() => {
    if (!storage?.pending || !api.setupStorage) return;
    const t = setInterval(() => api.setupStorage!().then(setStorage, () => undefined), 20_000);
    return () => clearInterval(t);
  }, [!!storage?.pending]); // eslint-disable-line react-hooks/exhaustive-deps
  // after "Update now": follow it until the updater has picked it up (the app may restart under us: errors just wait)
  const waiting = !!v?.updates?.requested || !!v?.provider?.pending;
  useEffect(() => {
    if (!waiting || !api.setupView) return;
    const t = setInterval(() => api.setupView!().then(setV, () => undefined), 20_000);
    return () => clearInterval(t);
  }, [waiting]); // eslint-disable-line react-hooks/exhaustive-deps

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
                label={`Automatic updates: ${u?.auto ? 'On' : 'Off'}`}
                onEnter={async () => {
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
                <span className="setting-val">{u?.auto ? 'On' : 'Off'} <Icon name="chevronRight" size={16} /></span>
              </Focusable>
              {u?.present && api.setupSend && (
                <Focusable
                  focusKey="SETUP-update-now"
                  className="setting"
                  testId="setup-update-now"
                  disabled={!!u.requested}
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
                    {newer(u) ? `Update now to ${u.latest!.replace(/^v/, '')}` : 'Check for updates'}
                    <small>{u.stuck ? 'Not started yet: on the server, run once: sudo docker restart evsiu-updater' : u.requested ? 'Starting within a minute…' : newer(u) ? 'Keeps your keys, profiles and data' : u.checkedAt ? `Last checked ${new Date(u.checkedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}` : ''}</small>
                  </span>
                  <span className="setting-val">{u.requested ? '' : newer(u) ? 'Update' : 'Check'} <Icon name="chevronRight" size={16} /></span>
                </Focusable>
              )}
              {u?.present && api.setupSend && (
                <Focusable focusKey="SETUP-github-key" className="setting" testId="setup-open-github-key" onEnter={() => setOpen(open === 'github-key' ? null : 'github-key')}>
                  <i className={`setup-dot ${u.key ? 'set' : 'part'}`} aria-hidden="true" />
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
                  <span className="setting-label">{v.canRestart ? 'Restart to use the new settings' : 'Restart the server to use the new settings'}</span>
                  {v.canRestart && <span className="setting-val">{restarting ? 'Restarting…' : 'Restart'}</span>}
                </Focusable>
              )}
            </FocusSection>
          </section>
          <section className="settings-section">
            <FocusSection focusKey="SETUP-groups" className="settings-list">
              {v.groups.map((g) => {
                const t = tests[g.id];
                const state = t ? (t.ok ? 'ok' : 'bad') : complete(g) ? 'set' : g.required ? 'bad' : anySet(g) ? 'part' : 'off';
                return (
                  <Fragment key={g.id}>
                    <Focusable className="setting" focusKey={`SETUP-${g.id}`} testId={`setup-open-${g.id}`} label={`${g.label}: ${statusWord(state, t)}`} onEnter={() => setOpen(open === g.id ? null : g.id)}>
                      <i className={`setup-dot ${state}`} aria-hidden="true" />
                      <span className="setting-label">
                        {g.label}
                        <small>{t ? t.detail : g.about}</small>
                      </span>
                      <span className="setting-val"><Icon name={open === g.id ? 'chevronDown' : 'chevronRight'} size={16} /></span>
                    </Focusable>
                    {open === g.id && (
                      <GroupForm
                        g={g}
                        note={g.id === 'usenet' ? providerNote(v.provider) : undefined}
                        api={api as Api}
                        onSaved={(nv) => {
                          setV(nv);
                          toast('Saved', 'ok');
                        }}
                        onTested={(r) => setTests({ ...tests, [g.id]: r })}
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
                  <i className={`setup-dot ${storage.result && !storage.result.ok ? 'bad' : storage.pending ? 'part' : 'set'}`} aria-hidden="true" />
                  <span className="setting-label">
                    Storage and speed
                    <small>{storageWord(storage)}</small>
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
              <Focusable className="setting" onEnter={() => nav('/settings')} testId="setup-back">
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
  if (!u?.present) return 'Updater not running';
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
      <FocusSection focusKey="SETUP-form-github-key" className="setup-fields">
        <label className="setup-field">
          <span>Key</span>
          <input className="setup-input mono" type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={saved ? 'Saved ••••' : 'ghp_…'} autoComplete="new-password" spellCheck={false} data-testid="setup-input-github-key" aria-label="GitHub key" />
        </label>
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

const statusWord = (state: string, t?: { detail: string }) => t?.detail ?? (state === 'set' ? 'set' : state === 'bad' ? 'needed' : state === 'part' ? 'incomplete' : 'optional');

/** where a provider change stands on its way into AltMount */
function providerNote(p: View['provider']): string | undefined {
  if (!p) return undefined;
  if (p.pending) return p.stuck ? 'Not sent to AltMount yet: on the server, run once: sudo docker restart evsiu-updater' : 'Sending to AltMount…';
  return p.detail;
}

function GroupForm({ g, api, note, onSaved, onTested }: { g: Group; api: Api; note?: string; onSaved: (v: View) => void; onTested: (r: { ok: boolean; detail: string }) => void }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('');
  const typed = Object.fromEntries(Object.entries(vals).filter(([, x]) => x.trim()));
  return (
    <div className="setup-form" data-testid={`setup-form-${g.id}`}>
      {g.steps && <Steps steps={g.steps} />}
      {note && (
        <p className="muted setup-help" data-testid={`setup-note-${g.id}`} role="status">
          {note}
        </p>
      )}
      <FocusSection focusKey={`SETUP-form-${g.id}`} className="setup-fields">
        {g.fields.map((f) => (
          <label key={f.env} className="setup-field">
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
          </label>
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
              onSaved(await api.setupSave(typed));
              setVals({});
            } catch (e) {
              onTested({ ok: false, detail: (e as Error).message });
            } finally {
              setBusy('');
            }
          }}
        >
          {busy === 'save' ? 'Saving…' : 'Save'}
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
        {g.help && (
          <a className="btn btn-pill setup-help" href={g.help} target="_blank" rel="noreferrer">
            Where to find it
          </a>
        )}
      </FocusSection>
    </div>
  );
}
