// Round 10: volume sliders (web / desktop only). Apple style: a speaker button; the glass track expands from it
// horizontally on hover or focus. Keyboard: the slider takes ←/→ (previews) or ↑/↓ (the player) while focused, the
// mouse wheel over it and a click / drag on the track. Phones (iOS: no page-controlled volume) and TVs (the remote
// drives system volume) get the speaker / mute button only.
import { useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';
import { Focusable } from '../nav/spatial';
import { Icon } from './Icon';

const TV_UA = /Tizen|Web0S|webOS|SMART-TV|SmartTV|AFT|BRAVIA|; wv\)/i;

/** a slider makes sense here: a desktop / laptop browser (a fine pointer or a keyboard), not a phone or a TV */
export function volumeSliderAllowed(): boolean {
  if (typeof window === 'undefined') return false;
  if (TV_UA.test(navigator.userAgent) || document.documentElement.classList.contains('layout-tv')) return false;
  // iOS / Android phones and tablets: volume belongs to the hardware buttons
  if (window.matchMedia?.('(hover: none) and (pointer: coarse)').matches) return false;
  if (/iPhone|iPad|iPod/.test(navigator.userAgent)) return false;
  return true;
}

export const clampVol = (v: number) => Math.max(0, Math.min(100, Math.round(v)));

/**
 * Smoothly move a media element's volume to `to` (0–1) over `ms` — no clicks. Returns a cancel function. Each element
 * has at most one ramp running (a new one replaces the old).
 */
const ramps = new WeakMap<HTMLMediaElement, () => void>();
export function rampVolume(el: HTMLMediaElement, to: number, ms = 160, done?: () => void): () => void {
  ramps.get(el)?.();
  const from = el.volume;
  const target = Math.max(0, Math.min(1, to));
  if (Math.abs(from - target) < 0.005 || ms <= 0) {
    el.volume = target;
    done?.();
    return () => {};
  }
  const t0 = performance.now();
  let raf = 0;
  let live = true;
  const step = () => {
    if (!live) return;
    const k = Math.min(1, (performance.now() - t0) / ms);
    el.volume = from + (target - from) * k;
    if (k < 1) raf = requestAnimationFrame(step);
    else {
      ramps.delete(el);
      done?.();
    }
  };
  raf = requestAnimationFrame(step);
  const cancel = () => {
    live = false;
    cancelAnimationFrame(raf);
    ramps.delete(el);
  };
  ramps.set(el, cancel);
  return cancel;
}

export function VolumeControl({
  value, muted, onChange, onToggleMute, axis = 'horizontal', keys = 'leftRight', step = 5, testId, focusKey, className = '', slider = volumeSliderAllowed(), onArrowOut, buttonTestId, labels = ['Mute', 'Unmute'], buttonClass = 'btn btn-circle',
}: {
  /** the speaker button's test id (default `${testId}-mute`) */
  buttonTestId?: string;
  /** the button's label when sound is on / off */
  labels?: [string, string];
  buttonClass?: string;
  /** 0–100 */
  value: number;
  muted: boolean;
  onChange: (v: number) => void;
  onToggleMute: () => void;
  axis?: 'horizontal';
  /** which arrow keys change the value while the slider has focus (the others move focus on) */
  keys?: 'leftRight' | 'upDown';
  step?: number;
  testId: string;
  focusKey?: string;
  className?: string;
  slider?: boolean;
  /** arrow presses on the mute button (e.g. the hero's Up → tab bar) */
  onArrowOut?: (dir: string) => boolean;
}) {
  const track = useRef<HTMLDivElement>(null);
  const shown = muted ? 0 : value;
  const fromPointer = (e: ReactPointerEvent) => {
    const r = track.current?.getBoundingClientRect();
    if (!r || !r.width) return;
    onChange(clampVol(((e.clientX - r.left) / r.width) * 100));
  };
  // the wheel over the control changes the level (a non-passive listener: the page must not scroll meanwhile)
  const root = useRef<HTMLDivElement>(null);
  const wheel = useRef({ shown, onChange, step });
  wheel.current = { shown, onChange, step };
  useEffect(() => {
    const el = root.current;
    if (!el || !slider) return;
    const f = (e: WheelEvent) => {
      e.preventDefault();
      e.stopPropagation();
      const w = wheel.current;
      w.onChange(clampVol(w.shown + (e.deltaY < 0 ? w.step : -w.step)));
    };
    el.addEventListener('wheel', f, { passive: false });
    return () => el.removeEventListener('wheel', f);
  }, [slider]);
  const icon = muted || value === 0 ? 'mute' : 'audio';
  return (
    <div className={`vol vol-${axis}${slider ? ' has-slider' : ''} ${className}`} data-testid={testId} ref={root}>
      <Focusable className={`${buttonClass} vol-btn`} focusKey={focusKey} label={muted ? labels[1] : labels[0]} onEnter={onToggleMute} onArrow={onArrowOut} selected={!muted} testId={buttonTestId ?? `${testId}-mute`}>
        <Icon name={icon} size={22} />
      </Focusable>
      {slider && (
        <Focusable
          as="div"
          className="vol-track-wrap"
          role="slider"
          label="Volume"
          testId={`${testId}-slider`}
          extraProps={{ 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(shown), 'aria-valuetext': `${shown} %`, 'aria-orientation': 'horizontal' }}
          onKeyDown={(e) => {
            // keyboard focus (Tab / a click) on the slider itself: the arrows are its keys, not the D-pad's
            const dir = ({ ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down' } as Record<string, string>)[e.key];
            if (!dir) return;
            const up = keys === 'leftRight' ? dir === 'right' : dir === 'up';
            const down = keys === 'leftRight' ? dir === 'left' : dir === 'down';
            if (!up && !down) return;
            e.preventDefault();
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            onChange(clampVol(shown + (up ? step : -step)));
          }}
          onArrow={(dir) => {
            const up = keys === 'leftRight' ? dir === 'right' : dir === 'up';
            const down = keys === 'leftRight' ? dir === 'left' : dir === 'down';
            if (up || down) {
              onChange(clampVol(shown + (up ? step : -step)));
              return false;
            }
            return onArrowOut ? onArrowOut(dir) : true;
          }}
        >
          <div
            className="vol-track"
            ref={track}
            onPointerDown={(e) => {
              e.stopPropagation();
              (e.currentTarget as HTMLElement).setPointerCapture?.(e.pointerId);
              fromPointer(e);
            }}
            onPointerMove={(e) => e.buttons & 1 && fromPointer(e)}
          >
            <span className="vol-fill" style={{ transform: `scaleX(${shown / 100})` }} data-testid={`${testId}-fill`} />
            <span className="vol-knob" style={{ left: `${shown}%` }} />
          </div>
        </Focusable>
      )}
    </div>
  );
}
