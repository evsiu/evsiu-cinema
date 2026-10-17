// Round 10: the inline "sign in again" sheet (app/reauth.ts). It opens over whatever is on screen — the route, the
// page's scroll and focus stay — asks for the PIN (pad, 4–8 digits) or the password, and the request that found the
// session ended is retried as soon as it signs in. "Switch profile" is the only way to Who's watching.
import { useEffect, useState } from 'react';
import { reauth, type ReauthAsk } from '../app/reauth';
import { Focusable, getCurrentFocusKey, setFocus, useInitialFocus } from '../nav/spatial';
import { ProfileAvatar } from './Avatar';
import { Icon } from './Icon';
import { Modal } from './ui';

export function ReauthSheet() {
  const [ask, setAsk] = useState<ReauthAsk | null>(null);
  const [pin, setPin] = useState('');
  const [pw, setPw] = useState('');
  const [usePw, setUsePw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => reauth.subscribe((a) => {
    setAsk(a);
    setBusy(false);
    setPin('');
    if (a) {
      setUsePw(a.kind === 'password');
      setBack((k) => k ?? getCurrentFocusKey());
    }
  }), []);
  // focus returns to where it was once the sheet closes
  useEffect(() => {
    if (ask || !back) return;
    const k = back;
    setBack(null);
    setTimeout(() => setFocus(k), 30);
  }, [ask, back]);
  useInitialFocus(ask ? (usePw ? 'REAUTH-go' : 'REAUTH-5') : null, [!!ask, usePw]);
  if (!ask) return null;
  const submit = (secret: string) => {
    if (!secret || busy) return;
    setBusy(true);
    ask.answer(secret);
  };
  const press = (k: string) => {
    if (k === 'del') return setPin((x) => x.slice(0, -1));
    if (k === 'ok') return submit(pin);
    const n = (pin + k).slice(0, 8);
    setPin(n);
  };
  return (
    <Modal open onClose={() => ask.answer(null)} title={`Welcome back, ${ask.profile.name}`} focusKey="REAUTH" className="reauth-sheet">
      <div data-testid="reauth-sheet" className="reauth">
        <div className="reauth-who">
          <span className="reauth-avatar">
            <ProfileAvatar p={ask.profile} />
          </span>
          <p className="reauth-why">Your sign-in on this device ended. Enter your {usePw ? 'password' : 'PIN'} to carry on right where you were.</p>
        </div>
        {ask.error && (
          <p className="pin-error" data-testid="reauth-error" role="alert">
            {ask.error}
          </p>
        )}
        {usePw ? (
          <form
            className="pin-password"
            onSubmit={(e) => {
              e.preventDefault();
              submit(pw);
            }}
          >
            <input
              type="password"
              autoFocus
              autoComplete="current-password"
              aria-label={`Password for ${ask.profile.name}`}
              placeholder="Password"
              value={pw}
              onChange={(e) => setPw(e.target.value)}
              data-testid="reauth-password"
              className="reauth-input"
            />
            <div className="reauth-row">
              <Focusable className="btn btn-pill" focusKey="REAUTH-go" onEnter={() => submit(pw)} testId="reauth-go">
                {busy ? 'Signing in…' : 'Sign in'}
              </Focusable>
              <Focusable className="btn btn-pill" onEnter={() => setUsePw(false)} testId="reauth-use-pad">
                Use PIN pad
              </Focusable>
            </div>
          </form>
        ) : (
          <>
            <div className="pin-dots" aria-live="polite" data-testid="reauth-dots">
              {Array.from({ length: Math.max(4, pin.length) }, (_, i) => (
                <span key={i} className={i < pin.length ? 'on' : ''} />
              ))}
            </div>
            <div className="pinpad">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', 'del', '0', 'ok'].map((k) => (
                <Focusable key={k} focusKey={`REAUTH-${k}`} className={`pin-key${k === 'ok' ? ' pin-ok' : ''}`} onEnter={() => press(k)} label={k === 'del' ? 'Delete' : k === 'ok' ? 'Sign in' : k} testId={`reauth-pin-${k}`} disabled={k === 'ok' && pin.length < 4}>
                  {k === 'del' ? <Icon name="backspace" size={22} /> : k === 'ok' ? <Icon name="check" size={22} /> : k}
                </Focusable>
              ))}
            </div>
            <div className="reauth-row">
              <Focusable className="btn btn-pill" onEnter={() => setUsePw(true)} testId="reauth-use-password">
                Use password instead
              </Focusable>
            </div>
          </>
        )}
        <div className="reauth-row">
          <Focusable className="btn-text" onEnter={() => ask.answer(null)} testId="reauth-switch">
            Switch profile
          </Focusable>
        </div>
      </div>
    </Modal>
  );
}
