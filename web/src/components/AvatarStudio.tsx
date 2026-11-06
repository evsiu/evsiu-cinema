// Avatar Studio: pick any DiceBear style, then tune it — seed, every part's variant, optional parts on/off, every colour, background, flip/rotate/scale.
// The controls are built from the style's own option descriptor, so all 61 styles customise with their whole setup. Saves a c-… avatar id.
import { useEffect, useMemo, useState } from 'react';
import { AVATAR_STYLES, customAvatarId, loadAvatarStyle, renderAvatarSvg, type AvatarOptions, type LoadedStyle } from '../../../shared/avatars';
import { Focusable, FocusSection } from '../nav/spatial';
import { Icon } from './Icon';
import { GlassLoader } from './ui';

const words = (k: string) => k.replace(/([A-Z])/g, ' $1').replace(/^./, (c) => c.toUpperCase());
const rnd = () => Math.random().toString(36).slice(2, 10);
type Desc = Record<string, { type: string; values?: string[]; min?: number; max?: number }>;

export function AvatarStudio({ initialStyle, initialSeed, initialOptions, onSave, onCancel, focusPrefix = 'AS' }: { initialStyle: string; initialSeed: string; initialOptions?: AvatarOptions; onSave: (id: string) => void; onCancel: () => void; focusPrefix?: string }) {
  const [style, setStyle] = useState(initialStyle);
  const [seed, setSeed] = useState(initialSeed);
  const [opts, setOpts] = useState<AvatarOptions>(initialOptions ?? {});
  const [loaded, setLoaded] = useState<LoadedStyle | null>(null);
  useEffect(() => {
    let live = true;
    setLoaded(null);
    void loadAvatarStyle(style).then((s) => live && setLoaded(s)).catch(() => undefined);
    return () => {
      live = false;
    };
  }, [style]);
  const set = (k: string, v: unknown) => setOpts((o) => {
    const n = { ...o };
    if (v === undefined) delete n[k];
    else n[k] = v;
    return n;
  });
  const svg = useMemo(() => (loaded ? renderAvatarSvg(loaded, { seed, face: 'dddddd', options: opts }, 192) : ''), [loaded, seed, opts]);
  const d = (loaded?.descriptor ?? {}) as Desc;
  const parts = Object.keys(d).filter((k) => k.endsWith('Variant') && d[k]!.values);
  const colors = Object.keys(d).filter((k) => d[k]!.type === 'color');
  const palette = (k: string) => loaded?.definition.colors?.[k.replace(/Color$/, '')]?.values ?? [];
  const first = (k: string) => (Array.isArray(opts[k]) ? String((opts[k] as unknown[])[0]) : '');
  const has = (k: string) => k in d;
  const id = customAvatarId(style, seed, opts);
  const tooLong = id.length > 880;
  const reset = () => setOpts({});
  const randomise = () => {
    const o: AvatarOptions = {};
    for (const k of parts) {
      const vs = d[k]!.values!;
      o[k] = [vs[Math.floor(Math.random() * vs.length)]!];
    }
    for (const k of colors) {
      const p = palette(k).filter((c) => /^[0-9a-f]{6}$/i.test(c));
      if (p.length) o[k] = [p[Math.floor(Math.random() * p.length)]!];
    }
    setSeed(rnd());
    setOpts(o);
  };
  return (
    <div className="studio" data-testid="avatar-studio">
      <div className="studio-preview">
        <span className="avatar-tile avatar-poster studio-face" style={{ background: first('backgroundColor') ? `#${first('backgroundColor')}` : undefined }}>
          <span className="avatar-face" dangerouslySetInnerHTML={{ __html: svg }} />
        </span>
        <FocusSection focusKey={`${focusPrefix}-ACT`} className="studio-actions" row>
          <Focusable focusKey={`${focusPrefix}-shuffle`} className="btn btn-pill" onEnter={randomise} testId="studio-shuffle"><Icon name="sparkle" size={16} /> Surprise me</Focusable>
          <Focusable focusKey={`${focusPrefix}-reset`} className="btn btn-pill" onEnter={reset} testId="studio-reset">Reset</Focusable>
        </FocusSection>
      </div>
      <div className="studio-controls">
        <label className="studio-field">Style
          <select value={style} onChange={(e) => { setStyle(e.target.value); setOpts({}); }} data-testid="studio-style">
            {AVATAR_STYLES.map((s) => <option key={s.key} value={s.key}>{s.label}</option>)}
          </select>
        </label>
        <label className="studio-field">Seed
          <input value={seed} maxLength={40} onChange={(e) => setSeed(e.target.value.replace(/[^\p{L}\p{N} ._'-]/gu, ''))} data-testid="studio-seed" />
        </label>
        {!loaded && <div role="status" aria-label="Loading"><GlassLoader size={32} label="Loading" /></div>}
        {has('backgroundColor') && (
          <Swatches label="Background" colors={palette('backgroundColor')} value={first('backgroundColor')} onChange={(c) => set('backgroundColor', c ? [c] : undefined)} />
        )}
        {parts.map((k) => {
          const base = k.replace(/Variant$/, '');
          const pk = `${base}Probability`;
          const optional = has(pk);
          const on = !optional || opts[pk] !== 0;
          return (
            <div className="studio-row" key={k}>
              <label className="studio-field">{words(base)}
                <select value={first(k)} onChange={(e) => set(k, e.target.value ? [e.target.value] : undefined)} data-testid={`studio-${k}`}>
                  <option value="">Random</option>
                  {d[k]!.values!.map((v) => <option key={v} value={v}>{words(v)}</option>)}
                </select>
              </label>
              {optional && (
                <label className="studio-check"><input type="checkbox" checked={on} onChange={(e) => set(pk, e.target.checked ? (opts[pk] === 0 ? 100 : undefined) : 0)} /> Show</label>
              )}
            </div>
          );
        })}
        {colors.filter((k) => k !== 'backgroundColor').map((k) => (
          <Swatches key={k} label={words(k.replace(/Color$/, ''))} colors={palette(k)} value={first(k)} onChange={(c) => set(k, c ? [c] : undefined)} />
        ))}
        {has('flip') && (
          <label className="studio-field">Flip
            <select value={String(opts.flip ?? '')} onChange={(e) => set('flip', e.target.value ? [e.target.value] : undefined)}>
              <option value="">None</option><option value="horizontal">Horizontal</option><option value="vertical">Vertical</option><option value="both">Both</option>
            </select>
          </label>
        )}
        {has('rotate') && <Slider label="Rotate" min={-45} max={45} step={1} value={Number(opts.rotate ?? 0)} onChange={(v) => set('rotate', v || undefined)} />}
        {has('scale') && <Slider label="Zoom" min={0.5} max={1.5} step={0.05} value={Number(opts.scale ?? 1)} onChange={(v) => set("scale", v === 1 ? undefined : v)} />}
      </div>
      <FocusSection focusKey={`${focusPrefix}-FOOT`} className="studio-foot" row>
        <Focusable focusKey={`${focusPrefix}-cancel`} className="btn btn-pill" onEnter={onCancel} testId="studio-cancel">Cancel</Focusable>
        <Focusable focusKey={`${focusPrefix}-save`} className="btn btn-capsule btn-solid" onEnter={() => !tooLong && seed.trim() && onSave(id)} testId="studio-save">Use this avatar</Focusable>
      </FocusSection>
    </div>
  );
}

function Swatches({ label, colors, value, onChange }: { label: string; colors: string[]; value: string; onChange: (c: string) => void }) {
  const list = colors.filter((c) => /^[0-9a-f]{6}$/i.test(c)).slice(0, 24);
  if (!list.length) return null;
  return (
    <div className="studio-field">{label}
      <div className="studio-swatches" role="group" aria-label={label}>
        <button type="button" className={`sw sw-auto${!value ? ' on' : ''}`} onClick={() => onChange('')} aria-label={`${label}: random`}>?</button>
        {list.map((c) => <button key={c} type="button" className={`sw${value.toLowerCase() === c.toLowerCase() ? ' on' : ''}`} style={{ background: `#${c}` }} onClick={() => onChange(c)} aria-label={`${label} #${c}`} />)}
      </div>
    </div>
  );
}
function Slider({ label, min, max, step, value, onChange }: { label: string; min: number; max: number; step: number; value: number; onChange: (v: number) => void }) {
  return <label className="studio-field">{label}<input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} /></label>;
}
