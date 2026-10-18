import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Profile } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { ProfileAvatar } from '../components/Avatar';
import { ClerestoryBand } from '../components/ArtGlass';
import { Icon } from '../components/Icon';
import { ErrorNote, Modal, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';

export function ProfilesPage() {
  const { source, setProfile, profile: current, bump } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.listProfiles(), []);
  const [pinFor, setPinFor] = useState<Profile | null>(null);
  /** where to go after signing in (Add profile / Manage sign in as the admin first) */
  const [next, setNext] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  /** Jellyfin passwords aren't always 4 digits: type the full password instead of using the PIN pad */
  const [pwMode, setPwMode] = useState(false);
  const [pw, setPw] = useState('');
  const [newPin, setNewPin] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useInitialFocus(data ? `PROFILE-${current?.id ?? data[0]?.id}` : null, [data]);

  const enter = async (p: Profile, code?: string, then: string | null = next) => {
    if (p.hasPin && code === undefined && current?.id !== p.id) {
      setPin('');
      setPinError('');
      setPw('');
      setNewPin('');
      setPwMode(p.pinKind === 'password');
      setPinFor(p);
      return;
    }
    setBusy(p.id);
    // Add profile / Manage: a scoped admin elevation — the admin's session is used for the manage screens only and
    // the device's viewer (if any) stays who it was (LiveSource / MockSource elevateAdmin)
    if (then && p.isAdmin && source.elevateAdmin) {
      try {
        await source.elevateAdmin(p.id, code);
        setPinFor(null);
        setNext(null);
        nav(then);
      } catch (e) {
        setPinError((e as Error).message);
        setPin('');
      } finally {
        setBusy(null);
      }
      return;
    }
    try {
      const prof = current?.id === p.id && code === undefined ? current : await source.login(p.id, code);
      if (pwMode && code && /^\d{4,8}$/.test(newPin) && source.setAppPin) await source.setAppPin(p.id, code, newPin);
      setProfile(prof);
      bump();
      setPinFor(null);
      setNext(null);
      nav(then ?? '/', { replace: !then });
    } catch (e) {
      setPinError((e as Error).message);
      setPin('');
    } finally {
      setBusy(null);
    }
  };

  /** Add profile / Manage: the admin profile's PIN unlocks it */
  const asAdmin = (path: string) => {
    const admin = data?.find((p) => p.isAdmin);
    if (!admin) return;
    if (current?.isAdmin || source.elevatedAdmin?.()) return nav(path);
    setNext(path);
    void enter(admin, undefined, path);
  };

  // PINs are 4–8 digits: OK submits; a profile whose PIN length is known submits by itself at that length
  const press = (k: string) => {
    if (!pinFor) return;
    if (k === 'del') return setPin((x) => x.slice(0, -1));
    if (k === 'ok') return pin.length >= 4 && void enter(pinFor, pin);
    const n = (pin + k).slice(0, 8);
    setPin(n);
    if (pinFor.pinLength && n.length === pinFor.pinLength) void enter(pinFor, n);
  };
  const dots = pinFor?.pinLength ?? Math.max(4, pin.length);

  return (
    <div className="profiles-page">
      <ClerestoryBand className="profiles-band" />
      <div className="profiles-brand">
        <span className="brand-seal" aria-hidden="true" />
        <span className="brand-word">evsiu</span>
        <span className="brand-sub">Cinema</span>
      </div>
      <h1 className="profiles-title">Who’s watching?</h1>
      {error && <ErrorNote error={error} retry={reload} />}
      {!data && !error && <Spinner />}
      {data && (
        <FocusSection focusKey="PROFILES" className="profiles-grid">
          {data.map((p) => (
            <Focusable key={p.id} focusKey={`PROFILE-${p.id}`} className="profile" onEnter={() => enter(p)} label={`${p.name}${p.hasPin ? ', PIN protected' : ''}`} testId={`profile-${p.name.toLowerCase()}`}>
              <span className="profile-avatar">
                <ProfileAvatar p={p} />
                {busy === p.id && <span className="profile-busy" />}
              </span>
              <span className="profile-name">
                {p.name}
                {p.hasPin && <Icon name="lock" size={16} />}
              </span>
              {p.isKids && <span className="profile-tag">Kids · up to {p.maxCert}</span>}
              {p.isAdmin && <span className="profile-tag">Admin</span>}
            </Focusable>
          ))}
          {data.some((p) => p.isAdmin) && (
            <Focusable focusKey="PROFILE-add" className="profile add" onEnter={() => asAdmin('/profiles/new')} label="Add profile" testId="profile-add">
              <span className="profile-avatar add-tile">
                <Icon name="plus" size={44} />
              </span>
              <span className="profile-name">Add profile</span>
            </Focusable>
          )}
        </FocusSection>
      )}
      {data && (
        <FocusSection focusKey="PROFILES-foot" className="profiles-foot" row>
          {data.some((p) => p.isAdmin) && (
            <Focusable className="btn btn-pill" onEnter={() => asAdmin('/profiles/manage')} testId="profiles-manage">
              Manage profiles
            </Focusable>
          )}
          <Focusable className="btn btn-pill" onEnter={() => nav('/invite')} testId="profiles-have-invite">
            I have an invite code
          </Focusable>
        </FocusSection>
      )}
      <Modal open={!!pinFor} onClose={() => (setPinFor(null), setNext(null))} title={next ? `${pinFor?.name ?? ''}’s PIN — needed to ${next.includes('new') ? 'add' : 'manage'} profiles` : `Enter PIN for ${pinFor?.name ?? ''}`} focusKey="PINPAD">
        <div className="pin-dots" aria-live="polite" data-testid="pin-dots">
          {Array.from({ length: dots }, (_, i) => (
            <span key={i} className={i < pin.length ? 'on' : ''} />
          ))}
        </div>
        {pinError && <p className="pin-error">{pinError}</p>}
        {source.mode === 'mock' && <p className="hint">Demo PIN: 1234</p>}
        {pwMode ? (
          <form
            className="pin-password"
            onSubmit={(e) => {
              e.preventDefault();
              if (pinFor && pw) void enter(pinFor, pw);
            }}
            onKeyDown={(e) => {
              // OK / Enter in either field signs in (two fields and no submit button: no implicit form submission)
              if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') {
                e.preventDefault();
                if (pinFor && pw) void enter(pinFor, pw);
              }
            }}
          >
            <input
              type="password"
              autoFocus
              autoComplete="current-password"
              aria-label={`Password for ${pinFor?.name ?? ''}`}
              placeholder="Jellyfin password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              data-testid="pin-password"
              style={{ width: '100%', padding: '0.8rem 1rem', borderRadius: 12, border: '1px solid rgba(255,255,255,.25)', background: 'rgba(0,0,0,.35)', color: 'inherit', fontSize: '1.1rem' }}
            />
            {source.setAppPin && (
              <input
                type="password"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={8}
                autoComplete="new-password"
                aria-label="Optional: a 4–8 digit PIN for next time"
                placeholder="Optional: set a 4–8 digit PIN for next time"
                value={newPin}
                onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                data-testid="pin-new"
                style={{ width: '100%', marginTop: '0.75rem', padding: '0.8rem 1rem', borderRadius: 12, border: '1px solid rgba(255,255,255,.25)', background: 'rgba(0,0,0,.35)', color: 'inherit', fontSize: '1.1rem' }}
              />
            )}
            <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', marginTop: '1rem' }}>
              <Focusable className="btn btn-pill" onEnter={() => pinFor && pw && void enter(pinFor, pw)} testId="pin-password-go">
                Sign in
              </Focusable>
              <Focusable className="btn btn-pill" onEnter={() => (setPwMode(false), setPw(''))} testId="pin-use-pad">
                Use PIN pad
              </Focusable>
            </div>
          </form>
        ) : (
        <>
        <div className="pinpad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'].map((k, i) => (
            <Focusable
              key={k}
              focusKey={i === 0 ? 'PINPAD-first' : `PIN-${k}`}
              className={`pin-key${k === 'ok' ? ' pin-ok' : ''}`}
              onEnter={() => press(k)}
              label={k === 'del' ? 'Delete' : k === 'ok' ? 'OK' : k}
              testId={`pin-${k}`}
              disabled={k === 'ok' && pin.length < 4}
            >
              {k === 'del' ? <Icon name="backspace" size={22} /> : k === 'ok' ? <Icon name="check" size={22} /> : k}
            </Focusable>
          ))}
        </div>
        <div style={{ display: 'flex', justifyContent: 'center', marginTop: '0.75rem' }}>
          <Focusable className="btn btn-pill" onEnter={() => (setPwMode(true), setPin(''))} testId="pin-use-password">
            Use password instead
          </Focusable>
        </div>
        </>
        )}
      </Modal>
      <PinFocus open={!!pinFor} />
    </div>
  );
}

function PinFocus({ open }: { open: boolean }) {
  useInitialFocus(open ? 'PIN-5' : null, [open]);
  return null;
}
