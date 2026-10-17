import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Profile } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { ProfileAvatar } from '../components/Avatar';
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
  const [busy, setBusy] = useState<string | null>(null);
  useInitialFocus(data ? `PROFILE-${current?.id ?? data[0]?.id}` : null, [data]);

  const enter = async (p: Profile, code?: string, then: string | null = next) => {
    if (p.hasPin && code === undefined && current?.id !== p.id) {
      setPin('');
      setPinError('');
      setPinFor(p);
      return;
    }
    setBusy(p.id);
    try {
      const prof = current?.id === p.id && code === undefined ? current : await source.login(p.id, code);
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
    if (current?.isAdmin) return nav(path);
    setNext(path);
    void enter(admin, undefined, path);
  };

  const press = (k: string) => {
    if (!pinFor) return;
    if (k === 'del') return setPin((x) => x.slice(0, -1));
    const n = (pin + k).slice(0, 4);
    setPin(n);
    if (n.length === 4) void enter(pinFor, n);
  };

  return (
    <div className="profiles-page">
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
          {[0, 1, 2, 3].map((i) => (
            <span key={i} className={i < pin.length ? 'on' : ''} />
          ))}
        </div>
        {pinError && <p className="pin-error">{pinError}</p>}
        {source.mode === 'mock' && <p className="hint">Demo PIN: 1234</p>}
        <div className="pinpad">
          {['1', '2', '3', '4', '5', '6', '7', '8', '9', '', '0', 'del'].map((k, i) =>
            k ? (
              <Focusable key={k} focusKey={i === 0 ? 'PINPAD-first' : `PIN-${k}`} className="pin-key" onEnter={() => press(k)} label={k === 'del' ? 'Delete' : k} testId={`pin-${k}`}>
                {k === 'del' ? <Icon name="backspace" size={22} /> : k}
              </Focusable>
            ) : (
              <span key={i} />
            ),
          )}
        </div>
      </Modal>
      <PinFocus open={!!pinFor} />
    </div>
  );
}

function PinFocus({ open }: { open: boolean }) {
  useInitialFocus(open ? 'PIN-5' : null, [open]);
  return null;
}
