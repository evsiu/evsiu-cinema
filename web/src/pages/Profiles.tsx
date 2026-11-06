import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import type { Profile } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { ProfileAvatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { ErrorNote, Modal, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { useSubtiles } from '../components/useSubtiles';


/** one "Who's watching?" tile; holding OK offers Switch / Manage (PIN and admin steps stay in the page's handlers) */
function ProfileTile({ p, current, busy, enter, manage }: { p: Profile; current: boolean; busy: boolean; enter: () => void; manage?: () => void }) {
  const hold = useSubtiles('profile', { p, current, enter, manage }, p.name);
  return (
    <Focusable focusKey={`PROFILE-${p.id}`} extraProps={hold} className="profile" onEnter={enter} label={`${p.name}${p.hasPin ? ', PIN protected' : ''}`} testId={`profile-${p.name.toLowerCase()}`}>
      <span className="profile-avatar">
        <ProfileAvatar p={p} />
        {busy && <span className="profile-busy" />}
      </span>
      <span className="profile-name">
        {p.name}
        {p.hasPin && <Icon name="lock" size={16} />}
      </span>
      {p.isKids && <span className="profile-tag">Kids · up to {p.maxCert}</span>}
      {p.isAdmin && <span className="profile-tag">Admin</span>}
    </Focusable>
  );
}

export function ProfilesPage() {
  const { source, setProfile, profile: current, bump } = useApp();
  const nav = useNavigate();
  const { data, error, reload } = useData(() => source.listProfiles(), []);
  const [pinFor, setPinFor] = useState<Profile | null>(null);
  /** where to go after signing in (Add profile / Manage sign in as the admin first) */
  const [next, setNext] = useState<string | null>(null);
  const [pinError, setPinError] = useState('');
  // profiles are open: one tap signs in. Only a profile whose Jellyfin account still has a password (it couldn't be cleared) asks for it here.
  const [pw, setPw] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  useInitialFocus(data ? `PROFILE-${current?.id ?? data[0]?.id}` : null, [data]);

  const enter = async (p: Profile, code?: string, then: string | null = next) => {
    if (p.hasPin && code === undefined && current?.id !== p.id) {
      setPinError('');
      setPw('');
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
      } finally {
        setBusy(null);
      }
      return;
    }
    try {
      const prof = current?.id === p.id && code === undefined ? current : await source.login(p.id, code);
      setProfile(prof);
      bump();
      setPinFor(null);
      setNext(null);
      nav(then ?? '/', { replace: !then });
    } catch (e) {
      setPinError((e as Error).message);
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

  return (
    <div className="profiles-page">
      <div className="profiles-brand">
        <span className="brand-seal" aria-hidden="true" />
        <span className="brand-word">media</span>
      </div>
      <h1 className="profiles-title">Who’s watching?</h1>
      {error && <ErrorNote error={error} retry={reload} />}
      {!data && !error && <Spinner />}
      {data && (
        <FocusSection focusKey="PROFILES" className="profiles-grid">
          {data.map((p) => (
            <ProfileTile key={p.id} p={p} current={current?.id === p.id} busy={busy === p.id} enter={() => void enter(p)} manage={data.some((x) => x.isAdmin) ? () => asAdmin('/profiles/manage') : undefined} />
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
      <Modal open={!!pinFor} onClose={() => (setPinFor(null), setNext(null))} title={`Password for ${pinFor?.name ?? ''}`} focusKey="PINPAD">
        {pinError && <p className="pin-error">{pinError}</p>}
        <form className="pin-password" onSubmit={(e) => { e.preventDefault(); if (pinFor && pw) void enter(pinFor, pw); }}>
          <input
            type="password"
            autoFocus
            autoComplete="current-password"
            aria-label={`Password for ${pinFor?.name ?? ''}`}
            placeholder="Jellyfin password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            data-testid="pin-password"
            style={{ width: '100%', padding: '0.8rem 1rem', borderRadius: 12, border: '1px solid rgba(255,255,255,.25)', background: 'rgba(0,0,0,.35)', color: 'inherit', fontSize: '1.1rem' }}
          />
          <div style={{ display: 'flex', gap: '0.75rem', justifyContent: 'center', marginTop: '1rem' }}>
            <Focusable focusKey="PINPAD-first" className="btn btn-pill" onEnter={() => pinFor && pw && void enter(pinFor, pw)} testId="pin-password-go">
              Sign in
            </Focusable>
          </div>
        </form>
      </Modal>
    </div>
  );
}
