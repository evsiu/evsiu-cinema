import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate, useParams } from 'react-router-dom';
import type { Profile } from '../../../shared/types';
import { useApp, useData } from '../app/context';
import { ProfileAvatar } from '../components/Avatar';
import { Icon } from '../components/Icon';
import { ErrorNote, Modal, Spinner } from '../components/ui';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { useSubtiles } from '../components/useSubtiles';

/** (the app's first download has no room for a screen that only an ended party's link opens) */
const PartyEnded = lazy(() => import('../party/PartyEnded').then((m) => ({ default: m.PartyEnded })));

/** one "Who's watching?" tile; holding OK offers Switch / Manage (PIN and admin steps stay in the page's handlers) */
function ProfileTile({ p, current, busy, enter, manage }: { p: Profile; current: boolean; busy: boolean; enter: () => void; manage?: () => void }) {
  const hold = useSubtiles('profile', { p, current, enter, manage }, p.name);
  return (
    <Focusable focusKey={`PROFILE-${p.id}`} extraProps={hold} className="profile" onEnter={enter} label={`${p.name}${p.isKids ? `, kids, up to ${p.maxCert}` : ''}${p.hasPin ? ', PIN protected' : ''}`} testId={`profile-${p.name.toLowerCase()}`}>
      <span className="profile-avatar">
        <ProfileAvatar p={p} />
        {busy && <span className="profile-busy" />}
      </span>
      <span className="profile-name">
        {p.name}
        {p.hasPin && <Icon name="lock" size={16} />}
      </span>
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
  // a watch-party link opened before signing in comes back here afterwards (only that page: never an outside address)
  const query = new URLSearchParams(useLocation().search);
  const after = query.get('next');
  // evsiu Home's own Who's watching on the box (evsiu://profiles?pick=…&next=…): that profile, then a title, the player or Home
  const pick = query.get('pick');
  const homeNext = after && /^\/(play\/[A-Za-z0-9_-]{1,64}|title\/(movie|show)\/[A-Za-z0-9_-]{1,64})?$/.test(after) ? after : null;
  const backTo = after && (/^\/party\/[A-Za-z0-9._%-]+$/.test(after) || /^\/together\/join(\?remote=1)?$/.test(after) || after === '/together/tv' || /^\/together\/pair(\?c=[A-Za-z]{6})?$/.test(after)) ? after : pick ? homeNext : null;
  // the profile last used, while it is still on the list (one removed since has no tile): else the first
  useInitialFocus(data ? `PROFILE-${data.find((p) => p.id === current?.id)?.id ?? data[0]?.id ?? 'add'}` : null, [data]);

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
      nav(then ?? backTo ?? '/', { replace: !then });
    } catch (e) {
      setPinError((e as Error).message);
    } finally {
      setBusy(null);
    }
  };

  // a pick from evsiu Home signs that profile in at once (only one without a PIN or password; that one shows its prompt)
  const picked = useRef(false);
  useEffect(() => {
    if (!pick || !data || picked.current) return;
    const p = data.find((x) => x.id === pick);
    if (!p) return;
    picked.current = true;
    void enter(p, undefined, null);
  }, [pick, data]); // eslint-disable-line react-hooks/exhaustive-deps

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
      {data && !data.length && (
        // the guest entrance lists only profiles this browser redeemed: none yet
        <p className="profiles-empty" data-testid="profiles-empty">
          Open your invite link to get started. Already in the household? Use your usual evsiu Media address.
        </p>
      )}
      {data && (
        <FocusSection focusKey="PROFILES" className="profiles-grid">
          {data.map((p) => (
            <ProfileTile key={p.id} p={p} current={current?.id === p.id} busy={busy === p.id} enter={() => void enter(p)} manage={data.some((x) => x.isAdmin) ? () => asAdmin('/profiles/manage') : undefined} />
          ))}
          {data.some((p) => p.isAdmin) && (
            <Focusable focusKey="PROFILE-add" className="profile add" onEnter={() => asAdmin('/profiles/new')} label="Add profile" testId="profile-add">
              <span className="profile-avatar add-tile">
                <Icon name="plus" size={40} />
              </span>
              <span className="profile-name">Add profile</span>
            </Focusable>
          )}
        </FocusSection>
      )}
      {data && (
        // quiet ways in: profile settings, and a place to type an invite code (its link opens the same page)
        <FocusSection focusKey="PROFILES-foot" className="profiles-foot" row>
          {data.some((p) => p.isAdmin) && (
            <Focusable className="btn btn-pill" onEnter={() => asAdmin('/profiles/manage')} testId="profiles-manage">
              Manage profiles
            </Focusable>
          )}
          <Focusable className="btn btn-pill" onEnter={() => nav('/invite')} testId="profiles-invite">
            I have an invite
          </Focusable>
        </FocusSection>
      )}
      <Modal open={!!pinFor} onClose={() => (setPinFor(null), setNext(null))} title={pinFor?.name ?? ''} focusKey="PINPAD" className="pin-modal">
        {pinError && <p className="pin-error">{pinError}</p>}
        <form className="pin-password" onSubmit={(e) => { e.preventDefault(); if (pinFor && pw) void enter(pinFor, pw); }}>
          <input
            type="password"
            className="pin-field"
            autoFocus
            autoComplete="current-password"
            aria-label={`Password for ${pinFor?.name ?? ''}`}
            placeholder="Password"
            value={pw}
            onChange={(e) => setPw(e.target.value)}
            onKeyDown={(e) => e.stopPropagation()}
            data-testid="pin-password"
          />
          <div className="pin-actions">
            <Focusable focusKey="PINPAD-first" className="btn btn-pill" onEnter={() => pinFor && pw && void enter(pinFor, pw)} testId="pin-password-go">
              Sign in
            </Focusable>
          </div>
        </form>
      </Modal>
    </div>
  );
}

/**
 * A watch-party link (/party/<ticket>): sign in first if needed, then open the party's play page, which joins the group.
 * The ticket is signed and expires (server/src/security/guest.ts); a guest's own profile is enough to use it.
 */
export function PartyPage() {
  const { source, profile } = useApp();
  const nav = useNavigate();
  const { ticket = '' } = useParams();
  const [err, setErr] = useState<Error | null>(null);
  useEffect(() => {
    if (!profile) {
      nav(`/profiles?next=${encodeURIComponent(`/party/${ticket}`)}`, { replace: true });
      return;
    }
    const wt = source.watchTogether();
    if (!wt.openParty) return setErr(new Error('Watch parties aren’t available here.'));
    let on = true;
    void wt
      .openParty(ticket)
      .then(({ groupId, path }) => on && nav(`${path}${path.includes('?') ? '&' : '?'}party=${encodeURIComponent(groupId)}`, { replace: true }))
      .catch((e: Error) => on && setErr(e));
    return () => void (on = false);
  }, [profile?.id, ticket]); // eslint-disable-line react-hooks/exhaustive-deps
  const gone = err as (Error & { status?: number; play?: string }) | null;
  if (gone?.status === 410) return <Suspense fallback={<div className="profiles-page"><Spinner label="Joining the watch party" /></div>}><PartyEnded play={gone.play} /></Suspense>;
  return (
    <div className="profiles-page" data-testid="party-page">
      <h1 className="profiles-title">Watch party</h1>
      {err ? <ErrorNote error={err} /> : <Spinner label="Joining the watch party" />}
      {err && (
        <FocusSection focusKey="PARTY-foot" className="profiles-foot" row>
          <Focusable className="btn btn-pill" onEnter={() => nav('/')} testId="party-home">
            Go home
          </Focusable>
        </FocusSection>
      )}
    </div>
  );
}
