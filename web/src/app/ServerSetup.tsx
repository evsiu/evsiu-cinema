// First run of the packaged TV app: which evsiu Cinema server to use. The TV must reach the BFF on the home network
// (LAN IP, or cinema.evsiu.com resolved to the NPM LAN address by split-horizon DNS) — never through the Cloudflare
// tunnel, which would push every stream through the home upload and isn't allowed for video.
import { useState } from 'react';
import { API, type ConfigResponse } from '../../../shared/api';

const KEY = 'evsiu.server';

export function savedServer(): string | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function forgetServer(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* ignore */
  }
}

export async function checkServer(base: string): Promise<{ ok: boolean; cfg?: ConfigResponse; error?: string }> {
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 5000);
    const res = await fetch(`${base.replace(/\/$/, '')}${API.config}`, { signal: ctl.signal });
    clearTimeout(t);
    if (!res.ok) return { ok: false, error: `The server answered ${res.status}.` };
    const cfg = (await res.json()) as ConfigResponse;
    if (cfg.mode !== 'live') return { ok: false, cfg, error: 'That server runs in demo mode (MODE=mock).' };
    if (cfg.via === 'tunnel' || cfg.streaming === false)
      return { ok: false, cfg, error: 'This address goes through the Cloudflare tunnel, so video can’t stream. Use the home-network address (see below).' };
    return { ok: true, cfg };
  } catch {
    return { ok: false, error: 'No evsiu Cinema server answered at that address.' };
  }
}

export function ServerSetup({ suggested, onDone }: { suggested: string; onDone: (base: string) => void }) {
  const [url, setUrl] = useState(suggested);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    setBusy(true);
    setMsg(null);
    const base = url.trim().replace(/\/$/, '');
    const r = await checkServer(base);
    setBusy(false);
    if (!r.ok) return setMsg(r.error ?? 'Could not connect.');
    try {
      localStorage.setItem(KEY, base);
    } catch {
      /* the TV keeps localStorage; if not, ask again next time */
    }
    onDone(base);
  };
  return (
    <div className="page server-setup" data-testid="server-setup">
      <h1 className="page-title">Connect to your evsiu Cinema server</h1>
      <p className="muted page-sub">Use the address on your home network, e.g. <code>http://192.168.1.20:8095</code>, or <code>https://cinema.evsiu.com</code> if your router’s DNS points it at the NAS (split-horizon). The Cloudflare tunnel address won’t stream video.</p>
      <form
        className="server-form"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <input className="server-input" value={url} onChange={(e) => setUrl(e.target.value)} aria-label="Server address" data-testid="server-url" autoFocus spellCheck={false} />
        <button className="btn btn-primary" type="submit" disabled={busy} data-testid="server-connect">
          {busy ? 'Checking…' : 'Connect'}
        </button>
      </form>
      {msg && (
        <p className="server-error" role="alert" data-testid="server-error">
          {msg}
        </p>
      )}
    </div>
  );
}
