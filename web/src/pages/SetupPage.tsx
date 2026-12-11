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

type Field = { env: string; label: string; kind: 'url' | 'secret' | 'text'; placeholder?: string; set: boolean; source: 'saved' | 'server' | null; hint?: string };
type Group = { id: string; label: string; about: string; help?: string; required: boolean; testable: boolean; fields: Field[] };
type Updates = { auto: boolean; present: boolean; current?: string; latest?: string; checkedAt?: number; last?: { at: number; ok: boolean; to?: string; detail?: string } };
type View = { groups: Group[]; restartPending: boolean; canRestart: boolean; bootProblem?: string; updates: Updates };
type Api = {
  setupView: () => Promise<View>;
  setupSave: (v: Record<string, string | null>) => Promise<View>;
  setupTest: (g: string, v: Record<string, string>) => Promise<{ ok: boolean; detail: string }>;
  setupRestart: () => Promise<{ ok: boolean }>;
  setupUpdates: (auto: boolean) => Promise<Updates>;
};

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
  useInitialFocus('SETUP-updates', [!!v]);

  useEffect(() => {
    if (!api.setupView) return;
    api.setupView().then(setV, (e: Error) => setErr(e.message));
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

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
                    const next = await api.setupUpdates!(!u?.auto);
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

function versionLine(u?: Updates): string {
  if (!u?.present) return 'Updater not running';
  const cur = u.current ? `Version ${u.current.replace(/^v/, '')}` : 'Version unknown';
  // a newer release that could not be installed: say why (a missing GitHub key, a rollback), not only that it exists
  if (u.latest && u.current && u.latest !== u.current) return u.last && !u.last.ok && u.last.to === u.latest ? `${cur} · ${u.last.detail || 'last update rolled back'}` : `${cur} · ${u.latest.replace(/^v/, '')} available`;
  if (u.last && !u.last.ok) return `${cur} · ${u.last.detail || 'last update rolled back'}`;
  return `${cur} · up to date`;
}

const statusWord = (state: string, t?: { detail: string }) => t?.detail ?? (state === 'set' ? 'set' : state === 'bad' ? 'needed' : state === 'part' ? 'incomplete' : 'optional');

function GroupForm({ g, api, onSaved, onTested }: { g: Group; api: Api; onSaved: (v: View) => void; onTested: (r: { ok: boolean; detail: string }) => void }) {
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState<'' | 'test' | 'save'>('');
  const typed = Object.fromEntries(Object.entries(vals).filter(([, x]) => x.trim()));
  return (
    <div className="setup-form" data-testid={`setup-form-${g.id}`}>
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
