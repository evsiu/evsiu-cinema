// Settings > Ads > Your ads: the ads folder on the server, managed from the app (admin profiles). Add videos from a phone or computer
// (any common video: the server converts each one so every screen plays it, server/src/ads/library.ts), watch one exactly as it shows
// before a film, rename it (the name is the sponsor on sports ads), remove it. A TV lists and previews; adding needs a file picker.
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { AdItem, AdJob, AdLibraryApi, AdLibraryState } from '../../../shared/types';
import { Focusable, FocusSection } from '../nav/spatial';
import { isTvLayout } from '../app/layout';
import { adClock } from '../player/ads';

const AdBreak = lazy(() => import('../player/AdBreak').then((m) => ({ default: m.AdBreak })));

/** an upload this device is sending now (the server's own job list takes over once every byte is there) */
interface Local { key: string; name: string; frac: number; error?: string; ctl: AbortController }

const ACCEPT = 'video/*,.mp4,.m4v,.mov,.webm,.mkv,.avi,.3gp';
const label = (f: File) => f.name.replace(/\.[^.]+$/, '').replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim() || 'Ad';

export function AdLibrary({ api }: { api: AdLibraryApi }) {
  const [st, setSt] = useState<AdLibraryState | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [locals, setLocals] = useState<Local[]>([]);
  const [preview, setPreview] = useState<AdItem | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const tv = isTvLayout();
  const alive = useRef(true);
  useEffect(() => () => void (alive.current = false), []);

  const load = useCallback(async () => {
    try {
      const s = await api.state();
      if (alive.current) { setSt(s); setErr(null); }
    } catch (e) {
      if (alive.current) setErr((e as Error).message || 'Couldn’t load your ads');
    }
  }, [api]);
  useEffect(() => { void load(); }, [load]);
  // while something is on its way (uploading here, converting on the server) the list refreshes itself
  const busy = locals.some((l) => !l.error) || !!st?.jobs.some((j) => j.state !== 'failed');
  useEffect(() => {
    if (!busy) return;
    const id = setInterval(() => void load(), 1500);
    return () => clearInterval(id);
  }, [busy, load]);

  // one file at a time: a phone on Wi-Fi uploads faster one by one than with four parts fighting
  const chain = useRef<Promise<void>>(Promise.resolve());
  const add = (files: FileList | null) => {
    for (const f of Array.from(files ?? [])) {
      const l: Local = { key: `${f.name}:${f.size}:${Math.random()}`, name: label(f), frac: 0, ctl: new AbortController() };
      setLocals((x) => [...x, l]);
      const set = (p: Partial<Local>) => setLocals((x) => x.map((y) => (y.key === l.key ? { ...y, ...p } : y)));
      chain.current = chain.current.then(async () => {
        if (l.ctl.signal.aborted) return;
        try {
          await api.importFile(f, l.name, (frac) => set({ frac }), l.ctl.signal);
          setLocals((x) => x.filter((y) => y.key !== l.key));
          void load();
        } catch (e) {
          if ((e as Error).name === 'AbortError') { setLocals((x) => x.filter((y) => y.key !== l.key)); return; }
          set({ error: (e as Error).message || 'Upload failed' });
        }
      });
    }
  };

  const ads = st?.ads ?? [];
  const jobs = (st?.jobs ?? []).filter((j) => !locals.some((l) => !l.error && l.name === j.name && j.state === 'uploading'));
  const canAdd = !tv && st?.canImport !== false;
  return (
    <section className="settings-section ad-lib" id="your-ads" data-testid="ad-library">
      <h2 className="row-title">Your ads</h2>
      <FocusSection focusKey="SETTINGS-ad-lib" className="settings-list ad-lib-list">
        {ads.map((a) => <AdRow key={a.id} a={a} api={api} onChanged={load} onPreview={() => setPreview(a)} />)}
        {locals.map((l) => (
          <div key={l.key} className="setting ad-row ad-row-busy" data-testid="ad-upload">
            <span className="ad-thumb ad-thumb-empty" aria-hidden="true"><i style={{ transform: `scaleX(${l.frac})` }} /></span>
            <span className="setting-label">{l.name}<small>{l.error ?? `Uploading · ${Math.round(l.frac * 100)}%`}</small></span>
            <span className="ad-actions">
              <Focusable className="btn btn-pill ad-act" onEnter={() => { l.ctl.abort(); setLocals((x) => x.filter((y) => y.key !== l.key)); }} testId="ad-upload-cancel">
                {l.error ? 'Dismiss' : 'Cancel'}
              </Focusable>
            </span>
          </div>
        ))}
        {jobs.map((j) => <JobRow key={j.id} j={j} api={api} onChanged={load} />)}
        {st && !ads.length && !jobs.length && !locals.length && (
          <p className="ad-lib-empty small muted" data-testid="ad-library-empty">No ads yet.</p>
        )}
        {canAdd ? (
          <Focusable className="setting ad-add" onEnter={() => fileRef.current?.click()} testId="ad-add">
            <span className="setting-label">Add videos<small>From this device. Any length up to 5 minutes</small></span>
          </Focusable>
        ) : (
          st && <p className="ad-lib-empty small muted">{st.canImport === false ? 'This server can’t add videos (no ffmpeg).' : 'Add videos from Settings on a phone or computer.'}</p>
        )}
        {err && <p className="ad-lib-empty small muted" role="alert">{err}</p>}
      </FocusSection>
      <input ref={fileRef} type="file" accept={ACCEPT} multiple hidden data-testid="ad-file" onChange={(e) => { add(e.target.files); e.target.value = ''; }} />
      {preview && <Preview a={preview} onClose={() => setPreview(null)} />}
    </section>
  );
}

function AdRow({ a, api, onChanged, onPreview }: { a: AdItem; api: AdLibraryApi; onChanged: () => Promise<void>; onPreview: () => void }) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(a.name);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => { if (!confirm) return; const t = setTimeout(() => setConfirm(false), 4000); return () => clearTimeout(t); }, [confirm]);
  const save = async () => {
    const n = name.trim();
    setEditing(false);
    if (!n || n === a.name) { setName(a.name); return; }
    setBusy(true);
    try { await api.rename(a.id, n); await onChanged(); } catch (e) { setMsg((e as Error).message); setName(a.name); } finally { setBusy(false); }
  };
  const remove = async () => {
    if (!confirm) { setConfirm(true); return; }
    setBusy(true);
    try { await api.remove(a.id); await onChanged(); } catch (e) { setMsg((e as Error).message); setBusy(false); setConfirm(false); }
  };
  const meta = [a.durSec ? adClock(a.durSec) : null, a.height ? `${a.height}p` : null].filter(Boolean).join(' · ');
  return (
    <div className={`setting ad-row${busy ? ' ad-row-busy' : ''}`} data-testid={`ad-item-${a.name}`}>
      <span className="ad-thumb" aria-hidden="true">
        {a.thumb ? <img src={a.thumb} alt="" loading="lazy" decoding="async" /> : <video src={a.url} preload="metadata" muted playsInline />}
      </span>
      {editing ? (
        <input
          className="ad-name-input"
          value={name}
          autoFocus
          maxLength={80}
          aria-label="Ad name"
          data-testid="ad-name-input"
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') void save();
            if (e.key === 'Escape') { setName(a.name); setEditing(false); }
          }}
        />
      ) : (
        <span className="setting-label">{a.name}<small>{msg ?? (meta || ' ')}</small></span>
      )}
      <span className="ad-actions">
        <Focusable className="btn btn-pill ad-act" onEnter={onPreview} testId="ad-play" label={`Play ${a.name}`}>Play</Focusable>
        <Focusable className="btn btn-pill ad-act" onEnter={() => { setMsg(null); setEditing(true); }} testId="ad-rename" label={`Rename ${a.name}`}>Rename</Focusable>
        <Focusable className={`btn btn-pill ad-act${confirm ? ' ad-act-confirm' : ''}`} onEnter={() => void remove()} testId="ad-remove" label={`Remove ${a.name}`}>{confirm ? 'Remove?' : 'Remove'}</Focusable>
      </span>
    </div>
  );
}

function JobRow({ j, api, onChanged }: { j: AdJob; api: AdLibraryApi; onChanged: () => Promise<void> }) {
  const text = j.state === 'failed' ? (j.error ?? 'Couldn’t use this video') : j.state === 'preparing' ? 'Getting it ready for every screen' : `Uploading · ${Math.round((j.received / Math.max(1, j.total)) * 100)}%`;
  return (
    <div className={`setting ad-row ad-row-busy${j.state === 'failed' ? ' ad-row-failed' : ''}`} data-testid={`ad-job-${j.state}`}>
      <span className={`ad-thumb ad-thumb-empty${j.state === 'preparing' ? ' ad-thumb-pulse' : ''}`} aria-hidden="true" />
      <span className="setting-label">{j.name}<small>{text}</small></span>
      <span className="ad-actions">
        <Focusable className="btn btn-pill ad-act" onEnter={() => void api.dismiss(j.id).then(onChanged)} testId="ad-job-dismiss">
          {j.state === 'failed' ? 'Dismiss' : 'Cancel'}
        </Focusable>
      </span>
    </div>
  );
}

/** the ad exactly as it plays before a film (the real ad player), over the whole screen; Back or the end closes it */
function Preview({ a, onClose }: { a: AdItem; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' || e.key === 'GoBack' || e.key === 'BrowserBack' || e.key === 'Backspace' || e.keyCode === 4 || e.keyCode === 10009) {
        e.preventDefault();
        e.stopImmediatePropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [onClose]);
  // (on the body, over the top bar and everything else, like the player itself)
  return createPortal(
    <div className="ad-preview" data-testid="ad-preview" role="dialog" aria-label={`Preview of ${a.name}`}>
      <Suspense fallback={null}>
        <AdBreak ads={[a]} endless={false} skippable kind="pre" onEnd={() => undefined} onDone={onClose} />
      </Suspense>
      <button className="ad-preview-close glass glass-dark" onClick={onClose} data-testid="ad-preview-close">Close</button>
    </div>,
    document.body,
  );
}
