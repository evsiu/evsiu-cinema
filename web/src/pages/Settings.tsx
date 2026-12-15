// Settings (code-split: not needed for first paint).
import { perfLine as launchPerfLine } from '../app/perfmetrics';
import { LANGUAGES, SUB_LANGUAGES } from '../../../shared/lang-options';
import { Fragment, lazy, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { ATTRIBUTION } from '../../../shared/catalog/services';
import type { MockSource } from '../data/mock/MockSource';
import { useNavigate } from 'react-router-dom';
import { LINE_PROFILES, type LineProfile } from '../../../shared/quality/smartstart';
import { STREAMING_QUALITIES, qualityDataPerHour, qualityLabel } from '../../../shared/quality/caps';
import type { CatalogCoverage, CinemaSource, Settings } from '../../../shared/types';
import { formatClock } from '../../../shared/resume';
import { describeAge } from '../../../shared/resume-guard';
import { lastReport, pending } from '../data/progress-queue';
import { useApp } from '../app/context';
import { applyGlassMode } from '../app/glass';
import { FX_LABEL, FX_PREFS, currentFx, loadFxPref, setFxPref, type FxPref } from '../app/fx';
import { HOLD_SPEEDS } from '../nav/hold';
import { setHoldMs } from '../nav/holdKeys';
import { normalizeHoldMs } from '../../../shared/hold';
import { forgetServer, savedServer } from '../app/ServerSetup';
import { Icon } from '../components/Icon';
import { isTvClient } from '../art/loader';
import '../styles/sports.css';
import '../styles/settings-calm.css';
import '../styles/settings-glass.css';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { ProfileAvatar } from '../components/Avatar';
import { notificationPath } from '../../../shared/links';
import { VoiceSettings } from '../voice/VoiceSettings';
import { StatsSection } from './StatsSection';
import { TilesSection } from './TilesSection';
import { CantGetSection } from './CantGetSection';
import { AdLibrary } from './AdLibrary';
import { perfLine, perfReset } from '../nav/perfProbe';
import { swarmBudgetLine } from '../fx/tvBudget';
import { buildDiffers, fetchServerBuild, loadedBuild } from '../app/updateCheck';
import type { BuildReport } from '../../../shared/api';
import { SOUND_CHOICES, fetchAppUpdate, hasNativeUpdates, inNativeShell, nativeCheckUpdates, nativeSound, nativeVersion, setNativeSound, type AppUpdateStatus, type SoundChoice } from '../native/bridge';
import { adsPerBreak } from '../player/ads';
import { inWebOsShell, webOsChangeServer } from '../native/webos';
import { TV_SOUND_CHOICES, setTvSound, tvSound, tvWebSoundAvailable } from '../quality/tvSound';
// the round-5 sections (sharing / invites, history, security) are their own chunk, loaded when Settings opens
const Round5Sections = lazy(() =>
  import('./profiles5').then((m) => ({
    default: () => (
      <>
        <m.SharingSection />
        <m.HistorySection />
        <m.StorageSection />
        <m.SecuritySection />
      </>
    ),
  })),
);

const BreakAudit = lazy(() => import('./profiles5').then((m) => ({ default: m.BreakAuditSection })));

const SETTING_OPTS: { key: keyof Settings; label: string; opts: { v: Settings[keyof Settings]; label: string }[] }[] = [
  { key: 'theme', label: 'Appearance', opts: [{ v: 'night', label: 'Night' }, { v: 'day', label: 'Day' }, { v: 'system', label: 'Automatic' }] },
  { key: 'quality', label: 'Streaming quality', opts: STREAMING_QUALITIES.map((v) => ({ v, label: qualityLabel(v) })) },
  { key: 'autoplayNext', label: 'Autoplay next episode', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'askResume', label: 'Ask before resuming', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'autoplayPreviews', label: 'Autoplay previews', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'previewSound', label: 'Preview sound', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'previewVolumeMode', label: 'Preview volume', opts: [{ v: 'match', label: 'Match playback' }, { v: 'custom', label: 'Custom' }] },
  { key: 'previewVolume', label: 'Volume', opts: [20, 40, 60, 80, 100].map((v) => ({ v, label: `${v} %` })) },
  { key: 'stillWatchingAfter', label: '“Still watching?” after', opts: [{ v: 2, label: '2 episodes' }, { v: 3, label: '3 episodes' }, { v: 5, label: '5 episodes' }, { v: 99, label: 'Never' }] },
  // per profile; any title's page can override them for that title (shared/title-prefs.ts)
  { key: 'defaultAudioLang', label: 'Your language', opts: LANGUAGES.map((l) => ({ v: l.code, label: l.label })) },
  // the original-language rule (shared/title-prefs.ts): any title's page can still change audio / subtitles for that title
  { key: 'originalLanguage', label: 'Play in original language', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'extraAudioLang', label: 'Extra audio language', opts: [{ v: 'off', label: 'Off' }, ...LANGUAGES.map((l) => ({ v: l.code, label: l.label }))] },
  { key: 'defaultSubtitleLang', label: 'Subtitles', opts: [{ v: 'off', label: 'Off' }, ...SUB_LANGUAGES.map((l) => ({ v: l.code, label: l.label }))] },
  { key: 'subtitleSize', label: 'Subtitle size', opts: [{ v: 'small', label: 'Small' }, { v: 'medium', label: 'Medium' }, { v: 'large', label: 'Large' }] },
  { key: 'subtitleStyle', label: 'Subtitle style', opts: [{ v: 'plain', label: 'Plain' }, { v: 'shadow', label: 'Shadow' }, { v: 'box', label: 'Boxed' }] },
  { key: 'prepareNext', label: 'Prepare the next episode', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'prewarm', label: 'Background downloads', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'downloadKeepDays', label: 'Downloads expire', opts: [7, 14, 30].map((v) => ({ v, label: `${v} days` })) },
  { key: 'downloadAfterPlayHours', label: 'After you start watching', opts: [{ v: 48, label: '2 days' }, { v: 168, label: '7 days' }] },
  { key: 'ads', label: 'Your own ads', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'adsOverLive', label: 'Cover live TV breaks', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'adsPre', label: 'Ad before playing', opts: [{ v: 0, label: 'Off' }, { v: 1, label: 'On' }] },
  { key: 'adsEvery', label: 'Ad breaks', opts: [{ v: 0, label: 'Never' }, { v: -1, label: 'Automatic' }, ...[10, 20, 30, 45].map((v) => ({ v, label: `${v} min` }))] },
  { key: 'adsPerBreak', label: 'Ads per break', opts: [1, 2, 3].map((v) => ({ v, label: String(v) })) },
  { key: 'seasonalDecor', label: 'Seasonal decorations', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'glass', label: 'Glass effects', opts: [{ v: 'auto', label: 'Automatic' }, { v: 'full', label: 'Full' }, { v: 'lite', label: 'Lite' }] },
  { key: 'spoilerFree', label: 'Scores', opts: [{ v: true, label: 'Hidden' }, { v: false, label: 'Shown' }] },
  { key: 'sportsOdds', label: 'Betting odds', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'sportsWinProb', label: 'Win probability', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'liveSaveQuality', label: 'Saved games quality', opts: [{ v: 'best', label: 'Best' }, { v: '1080', label: '1080p' }, { v: '720', label: '720p' }, { v: '540', label: '540p' }, { v: '360', label: '360p' }] },
];

const MOCK_OPTS: typeof SETTING_OPTS = [
  { key: 'mockLine', label: 'Simulated connection', opts: (Object.keys(LINE_PROFILES) as LineProfile[]).map((k) => ({ v: k, label: LINE_PROFILES[k].label })) },
];

/** Streaming quality's line follows the choice: what it does, and at a fixed step about how much data an hour uses */
function qualityHint(q: string): string {
  if (q === 'original') return 'Full quality, even away from home';
  const gb = qualityDataPerHour(q);
  return gb ? `Up to about ${gb} an hour` : 'Auto plays the best this device handles';
}

/** one short line each, only where the name alone doesn't say it */
const HINTS: Record<string, string> = {
  prepareNext: 'Loads one episode ahead',
  prewarm: 'Loads Continue Watching titles early',
  originalLanguage: 'Subtitles in your language when it isn’t',
  extraAudioLang: 'Ready on new titles before you press play',
  ads: 'Plays the videos in Your ads',
  adsOverLive: 'Only on channels that mark their breaks',
  adsEvery: 'Films and episodes only',
  spoilerFree: 'Reveal them on each game',
  sportsOdds: 'Hidden while scores are hidden',
  sportsWinProb: 'Hidden while scores are hidden',
  downloadKeepDays: 'Unwatched downloads renew when online',
  liveSaveQuality: 'For Start from beginning. Live stays full quality',
};
const GROUPS: { title: string; keys: string[] }[] = [
  { title: 'Playback', keys: ['quality', 'autoplayNext', 'askResume', 'stillWatchingAfter', 'prepareNext', 'prewarm'] },
  { title: 'Language & subtitles', keys: ['defaultAudioLang', 'originalLanguage', 'defaultSubtitleLang', 'extraAudioLang', 'subtitleSize', 'subtitleStyle'] },
  { title: 'Previews', keys: ['autoplayPreviews', 'previewSound', 'previewVolumeMode', 'previewVolume'] },
  { title: 'Appearance', keys: ['theme', 'glass', 'seasonalDecor'] },
  { title: 'Downloads', keys: ['downloadKeepDays', 'downloadAfterPlayHours'] },
  { title: 'Sports', keys: ['spoilerFree', 'sportsOdds', 'sportsWinProb', 'liveSaveQuality'] },
  { title: 'Ads', keys: ['ads', 'adsOverLive', 'adsPre', 'adsEvery', 'adsPerBreak'] },
];
/** the options in titled groups; anything not named above lands in a last group so a new setting is never hidden */
function groupedOpts(mock: boolean, kids: boolean, st: Settings) {
  const all = [...SETTING_OPTS, ...(mock ? MOCK_OPTS : [])];
  const used = new Set(GROUPS.flatMap((g) => g.keys));
  // follow-up rows appear only when the switch above them is on, so the list stays short
  const hidden = new Set<string>([
    ...(st.autoplayPreviews === false ? ['previewSound', 'previewVolumeMode', 'previewVolume'] : []),
    ...(st.previewSound === false ? ['previewVolumeMode', 'previewVolume'] : []),
    ...(st.previewVolumeMode !== 'custom' ? ['previewVolume'] : []),
    ...(!st.ads ? ['adsOverLive', 'adsPre', 'adsEvery', 'adsPerBreak'] : []),
    // the rule decides subtitles while it is on
    ...(st.originalLanguage !== false ? ['defaultSubtitleLang'] : []),
  ]);
  const groups = GROUPS.map((g) => ({ title: g.title, items: g.keys.filter((k) => !hidden.has(k)).map((k) => all.find((o) => o.key === k)).filter((o): o is (typeof all)[number] => !!o) }));
  const rest = all.filter((o) => !used.has(o.key));
  if (rest.length) groups.push({ title: mock ? 'Demo' : 'Other', items: rest });
  // market data is never offered on a kids profile
  return groups.filter((g) => !(kids && g.title === 'Downloads')).map((g) => (kids && g.title === 'Sports' ? { ...g, items: g.items.filter((o) => o.key === 'spoilerFree') } : g)).filter((g) => g.items.length);
}

/** jump chips for every section on the page (one row, scrolls sideways); the chip of the section in view is lit */
const groupId = (t: string) => `group-${t.toLowerCase().replace(/[^a-z]+/g, '-')}`;
/** the short chip name of a group (the section keeps its full title) */
const CHIP: Record<string, string> = { 'Language & subtitles': 'Language' };

function SectionRail({ groups, extra }: { groups: string[]; extra: { id: string; label: string; after: string }[] }) {
  const items = [{ id: 'profile', label: 'Profile' }];
  // the demo's own group gets no chip: the rail stays on one line at the column's width
  for (const t of groups.filter((g) => g !== 'Demo')) {
    items.push({ id: groupId(t), label: CHIP[t] ?? t });
    for (const x of extra.filter((e) => e.after === t)) items.push({ id: x.id, label: x.label });
  }
  for (const x of extra.filter((e) => !groups.includes(e.after))) items.push({ id: x.id, label: x.label });
  items.push({ id: 'about', label: 'About' });
  const [on, setOn] = useState('profile');
  // a chip that was chosen stays lit while its jump scrolls (the last sections sit too low on the page ever to reach the spy band, so
  // About never lit: the press looked dead)
  const chosenAt = useRef(0);
  useEffect(() => {
    const els = items.map((i) => document.getElementById(i.id)).filter((e): e is HTMLElement => !!e);
    if (!els.length || typeof IntersectionObserver === 'undefined') return;
    const io = new IntersectionObserver((es) => {
      const vis = es.filter((e) => e.isIntersecting).sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (vis && performance.now() - chosenAt.current > 1000) setOn(vis.target.id);
    }, { rootMargin: '-15% 0px -70% 0px' });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [items.map((i) => i.id).join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <FocusSection focusKey="SET-RAIL" className="sg-rail set-rail" row testId="settings-rail">
      {items.map((i) => (
        <Focusable
          key={i.id}
          focusKey={`SET-jump-${i.id}`}
          className={`rail-chip${on === i.id ? ' is-selected' : ''}`}
          selected={on === i.id}
          onEnter={() => {
            chosenAt.current = performance.now();
            setOn(i.id);
            document.getElementById(i.id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }}
          testId={`settings-jump-${i.id}`}
        >
          {i.label}
        </Focusable>
      ))}
    </FocusSection>
  );
}

/** a row that shows or hides the detail under it (diagnostics, admin tools): kept closed so the page reads short */
function Disclosure({ id, label, children }: { id: string; label: string; children: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <FocusSection focusKey={`SET-more-${id}`} className="settings-list">
        <Focusable className="setting" focusKey={`SET-${id}`} onEnter={() => setOpen((o) => !o)} testId={`settings-${id}`} label={`${label}: ${open ? 'shown' : 'hidden'}`}>
          <span>{label}</span>
          <span className="setting-val">
            {open ? 'Hide' : 'Show'} <Icon name={open ? 'chevronDown' : 'chevronRight'} size={16} />
          </span>
        </Focusable>
      </FocusSection>
      {open && <div className="settings-detail" data-testid={`settings-${id}-body`}>{children}</div>}
    </>
  );
}

const SOUND_LABEL: Record<SoundChoice, string> = { auto: 'Auto', best: 'Best', dd: 'Dolby Digital 5.1', pcm: 'PCM' };
const SOUND_HINT: Record<SoundChoice, string> = {
  auto: 'Best, or Dolby Digital 5.1 if the sound stutters',
  best: 'Atmos, DD+ and TrueHD when the soundbar takes them',
  dd: 'Try this if the rear speakers crackle',
  pcm: 'Decoded on this TV',
};

/** the TV app's update status for this page: the installed version, and a newer build on the server (null outside the TV app) */
function useAppUpdate(): AppUpdateStatus | null {
  const [st, setSt] = useState<AppUpdateStatus | null>(() => {
    const v = nativeVersion();
    return inNativeShell() ? { installed: v?.replace(/\s*\(\d+\)$/, '') || null, available: null } : null;
  });
  useEffect(() => {
    if (!inNativeShell()) return;
    const ac = new AbortController();
    void fetchAppUpdate(ac.signal).then((r) => r && !ac.signal.aborted && setSt(r));
    return () => ac.abort();
  }, []);
  return st;
}

/**
 * The app update row (TV app only). Apps with "update:1" open their own update card (check, Update now, Install); an older
 * app cannot be driven from here, so the row says where its update lives (Menu on Who's watching) and takes you there.
 */
function UpdateRow({ st, focusKey, testId }: { st: AppUpdateStatus; focusKey: string; testId: string }) {
  const nav = useNavigate();
  const direct = hasNativeUpdates();
  const ver = st.installed ? `Version ${st.installed}` : '';
  const hint = !direct
    ? 'On Who’s watching, press Menu ☰, then Check for updates'
    : st.available
      ? `Version ${st.available} is ready`
      : ver;
  return (
    <Focusable
      focusKey={focusKey}
      className={`setting${st.available ? ' setting-update-ready' : ''}`}
      testId={testId}
      onEnter={direct ? nativeCheckUpdates : () => nav('/profiles')}
      label={st.available ? 'Update available' : 'Check for updates'}
    >
      <span className="setting-label">
        {st.available ? 'Update available' : 'Check for updates'}
        {hint && <small>{hint}</small>}
      </span>
      <span className="setting-val">
        {st.available && direct ? 'Update' : null} <Icon name="chevronRight" size={16} />
      </span>
    </Focusable>
  );
}

/** This TV (the Android TV / Fire TV app only): Soundbar audio and app updates, the same choices as the player's Info panel and Menu on Who's watching */
function ThisTvSection({ update }: { update: AppUpdateStatus | null }) {
  const [sound, setSound] = useState(nativeSound);
  // LG / Samsung (the TV's own engine): the manual choice, kept on this TV (quality/tvSound.ts)
  const [webSound, setWebSound] = useState(() => (!sound && tvWebSoundAvailable() ? tvSound() : null));
  if (!sound && !update && !webSound) return null;
  return (
    <section className="settings-section" id="this-tv" data-testid="this-tv">
      <h2 className="row-title">This TV</h2>
      <FocusSection focusKey="SETTINGS-this-tv" className="settings-list">
        {update && <UpdateRow st={update} focusKey="SET-update" testId="setting-update" />}
        {sound && (
          <Focusable
            focusKey="SET-sound"
            className="setting"
            testId="setting-sound"
            label={`Soundbar audio: ${SOUND_LABEL[sound.choice]}`}
            onEnter={() => {
              const next = SOUND_CHOICES[(SOUND_CHOICES.indexOf(sound.choice) + 1) % SOUND_CHOICES.length]!;
              setNativeSound(next);
              setSound(nativeSound() ?? { choice: next, fallback: false });
            }}
          >
            <span className="setting-label">
              Soundbar audio
              <small>{sound.choice === 'auto' && sound.fallback ? 'Using Dolby Digital 5.1 after stutters' : SOUND_HINT[sound.choice]}</small>
            </span>
            <span className="setting-val">
              {SOUND_LABEL[sound.choice]} <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
        {webSound && (
          <Focusable
            focusKey="SET-sound"
            className="setting"
            testId="setting-sound"
            label={`Soundbar audio: ${SOUND_LABEL[webSound]}`}
            onEnter={() => {
              const next = TV_SOUND_CHOICES[(TV_SOUND_CHOICES.indexOf(webSound) + 1) % TV_SOUND_CHOICES.length]!;
              setTvSound(next);
              setWebSound(next);
            }}
          >
            <span className="setting-label">
              Soundbar audio
              <small>{webSound === 'best' ? 'Atmos and DD+ when the soundbar takes them' : SOUND_HINT[webSound]}</small>
            </span>
            <span className="setting-val">
              {SOUND_LABEL[webSound]} <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
      </FocusSection>
    </section>
  );
}

/** Watch party across homes: a TV shows a code to join with; a phone or computer sends a party to a TV (pages/PartyTv.tsx) */
function WatchPartySection() {
  const nav = useNavigate();
  const tv = isTvClient() || inNativeShell();
  return (
    <section className="settings-section" id="watch-party" data-testid="settings-watch-party">
      <h2 className="row-title">Watch party</h2>
      <FocusSection focusKey="SETTINGS-watch-party" className="settings-list">
        <Focusable focusKey="SET-party" className="setting" testId={tv ? 'setting-party-tv' : 'setting-party-send'} onEnter={() => nav(tv ? '/together/tv' : '/together/pair')}>
          <span className="setting-label">
            {tv ? 'Join a party on this TV' : 'Watch on TV'}
            <small>{tv ? 'Shows a code; send the party from your phone' : 'Send a party to a TV that shows a code'}</small>
          </span>
          <span className="setting-val">
            <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
        {!tv && (
          <Focusable className="setting" testId="setting-party-join" onEnter={() => nav('/together/join')}>
            <span className="setting-label">
              Join with a link
              <small>Paste a party link from a friend with their own server</small>
            </span>
            <span className="setting-val">
              <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
      </FocusSection>
    </section>
  );
}

/** the open weather backdrops' renderer, tier and frame rate (set by components/weather/WeatherBackdrop while one is on screen) */
function weatherDiag(): string {
  const f = (window as unknown as { __evsiuWeather?: () => { renderer: string; tier: string; fps: number; size: string; degraded: boolean }[] }).__evsiuWeather;
  const d = f?.() ?? [];
  return d.length ? d.map((x) => `${x.renderer} ${x.tier} ${x.size} ${Math.round(x.fps)} fps${x.degraded ? ' (degraded)' : ''}`).join('; ') : 'none open';
}

/** Effects: how much motion the app uses (this device; app/fx.ts). Shows what Automatic resolved to. */
function EffectsSetting() {
  const [pref, setPref] = useState<FxPref>(loadFxPref);
  const [tier, setTier] = useState(currentFx);
  return (
    <Focusable
      focusKey="SET-fx"
      className="setting"
      onEnter={() => {
        const next = FX_PREFS[(FX_PREFS.indexOf(pref) + 1) % FX_PREFS.length]!;
        setPref(next);
        setTier(setFxPref(next));
      }}
      testId="setting-fx"
      label={`Motion: ${FX_LABEL[pref]}`}
    >
      <span className="setting-label">
        Motion
        <small>This device only</small>
      </span>
      <span className="setting-val" data-fx-pref={pref} data-fx-tier={tier}>
        {FX_LABEL[pref]} <Icon name="chevronRight" size={16} />
      </span>
    </Focusable>
  );
}

/** Hold speed: how long OK is held on a tile before its options open (saved with the profile, so every device follows it) */
function HoldSpeedSetting() {
  const { settings, setSettings } = useApp();
  const ms = normalizeHoldMs(settings.holdMs);
  const word = (v: number) => (v === 350 ? 'Quick' : v === 600 ? 'Slow' : 'Normal');
  return (
    <Focusable
      focusKey="SET-hold"
      className="setting"
      onEnter={() => {
        const next = HOLD_SPEEDS[(HOLD_SPEEDS.indexOf(ms as never) + 1) % HOLD_SPEEDS.length]!;
        setHoldMs(next); // this device at once; the profile's copy goes to the server with the other settings
        setSettings({ ...settings, holdMs: next });
      }}
      testId="setting-hold"
      label={`Hold speed: ${word(ms)}`}
    >
      <span className="setting-label">
        Hold speed
        <small>Hold OK on a tile for its options</small>
      </span>
      <span className="setting-val" data-hold-ms={ms}>
        {word(ms)} <Icon name="chevronRight" size={16} />
      </span>
    </Focusable>
  );
}

/** Settings › Setup row: says which service needs attention (a missing key, a paused indexer, an update that rolled back),
 * else whether this server runs the newest release ("Version 0.18.3 · Up to date"), so nobody has to wonder */
function SetupRow({ source, onOpen }: { source: CinemaSource; onOpen: () => void }) {
  const [need, setNeed] = useState<string[]>([]);
  const [update, setUpdate] = useState('');
  const [current, setCurrent] = useState('');
  useEffect(() => {
    let live = true;
    const api = source as unknown as { setupHealth?: () => Promise<{ problem?: string; attention: Array<{ label: string }>; update?: string; current?: string }> };
    api.setupHealth?.().then((h) => {
      if (!live) return;
      setNeed([...(h.problem ? ['Server settings'] : []), ...h.attention.map((a) => a.label)]);
      setUpdate(h.update?.replace(/^v/, '') ?? '');
      setCurrent(h.current?.replace(/^v/, '') ?? '');
    }, () => undefined);
    return () => { live = false; };
  }, [source]);
  return (
    <Focusable className="setting" focusKey="SET-setup" onEnter={onOpen} testId="open-setup">
      <span className="setting-label">
        Setup
        <small data-testid="setup-attention">{need.length ? `Needs attention: ${need.slice(0, 3).join(', ')}${need.length > 3 ? ` +${need.length - 3}` : ''}` : update ? `Update available: ${update}` : current ? `Version ${current} · Up to date` : 'Keys and updates'}</small>
      </span>
      {(need.length > 0 || !!update) && <span className="setup-attn-dot" aria-hidden />}
      <Icon name="chevronRight" size={16} />
    </Focusable>
  );
}

/** "Resume: Low Tide S1E3 · this app sent 21:04 (progress) 12 s ago · server 21:04 from report, 12 s ago · queued 0": what the app thinks, so a wrong resume point can be told from a wrong server one */
function ResumeDiag({ source }: { source: CinemaSource }) {
  const [line, setLine] = useState('looking…');
  useEffect(() => {
    let live = true;
    const kv = typeof localStorage !== 'undefined' ? localStorage : undefined;
    const who = source.currentProfile()?.id || undefined;
    const mine = lastReport(kv, who);
    const queued = kv ? pending(kv, Date.now(), who).length : 0;
    if (!mine) { setLine(`nothing played on this device yet · queued ${queued}`); return; }
    const now = Date.now();
    const me = `this app sent ${formatClock(mine.positionSec)} (${mine.event}) ${describeAge(now - mine.at)}`;
    setLine(`${me} · asking the server…`);
    void (source.savedPosition?.(mine.itemId) ?? Promise.resolve(undefined)).then((p) => {
      if (!live) return;
      const srv = p?.ledger ? `server holds ${p.ledger.played && !p.ledger.positionSec ? 'watched' : formatClock(p.ledger.positionSec)} (${p.ledger.source}, ${describeAge(p.serverNow - p.ledger.updatedAt)})` : source.savedPosition ? 'server holds nothing for it' : 'no server';
      const jf = p?.jellyfin && p.jellyfin.positionSec > 0 ? ` · Jellyfin ${formatClock(p.jellyfin.positionSec)}` : '';
      setLine(`${p?.title ?? mine.title ?? 'last title'}: ${me} · ${srv}${jf} · queued ${queued}`);
    });
    return () => { live = false; };
  }, [source]);
  return <p data-testid="resume-diag">Resume: {line}</p>;
}

export default function SettingsPage() {
  const { settings, setSettings, profile, source, setProfile } = useApp();
  const nav = useNavigate();
  // the first control on the page (Change picture), not a row from the middle of it: Appearance is the fifth group, so focusing its row on arrival
  // scrolled the page two screens down before the person had pressed anything
  useInitialFocus(profile ? 'SET-picture' : 'SET-jump-profile', []);
  const notes = source.notifications();
  const caps = source.caps();
  useEffect(() => () => source.markNotificationsRead(), [source]);
  const groups = groupedOpts(source.mode === 'mock', !!profile?.isKids, settings);
  // Settings > Ads > Your ads (the server's ads folder): one api object for the page's life
  const [adLib, setAdLib] = useState<import('../../../shared/types').AdLibraryApi | null>(null);
  useEffect(() => {
    if (!settings.ads || !profile?.isAdmin || adLib) return;
    const get = source.adLibrary ? source.adLibrary() : source.mode === 'live' ? import('../data/live/adLibraryApi').then((m) => m.adLibraryFor(source)) : Promise.resolve(null);
    void get.then((a) => a && setAdLib(a)).catch(() => undefined);
  }, [settings.ads, profile?.isAdmin, source]); // eslint-disable-line react-hooks/exhaustive-deps
  const update = useAppUpdate();
  const tv = !!nativeSound() || !!update || tvWebSoundAvailable();
  const extra = [
    ...(tv ? [{ id: 'this-tv', label: 'This TV', after: 'Playback' }] : []),
    { id: 'stats', label: 'Stats', after: '' },
  ];
  return (
    <div className="page settings-page settings-calm" data-testid="settings-page">
      <h1 className="page-title">Settings</h1>
      <SectionRail groups={groups.map((g) => g.title)} extra={extra} />
      {update?.available && (
        <section className="settings-section settings-update-ready" data-testid="update-ready">
          <FocusSection focusKey="SETTINGS-update-ready" className="settings-list">
            <UpdateRow st={update} focusKey="SET-update-top" testId="setting-update-top" />
          </FocusSection>
        </section>
      )}
      {profile && (
        <section className="settings-section settings-profile-section" id="profile">
          <FocusSection focusKey="SET-PROFILE" className="settings-profile" row>
            <ProfileAvatar p={profile} className="settings-avatar" />
            <span className="settings-profile-text">
              <span className="settings-profile-name" data-testid="settings-profile-name">{profile.name}</span>
              {profile.isKids && <span className="small muted">Kids · up to {profile.maxCert}</span>}
            </span>
            <Focusable focusKey="SET-picture" className="btn btn-pill" onEnter={() => nav('/settings/picture')} testId="change-picture">
              Change picture
            </Focusable>
            <Focusable
              className="btn btn-pill"
              onEnter={() => {
                source.logout();
                setProfile(null);
                nav('/profiles');
              }}
              testId="switch-profile"
              label="Switch profile"
            >
              Switch profile
            </Focusable>
            {profile.isAdmin && (
              <Focusable className="btn btn-pill" onEnter={() => nav('/profiles/manage')} testId="settings-manage-profiles">
                Manage profiles
              </Focusable>
            )}
          </FocusSection>
        </section>
      )}
      {groups.map((g) => (
        <Fragment key={g.title}>
        <section className="settings-section" id={groupId(g.title)}>
          <h2 className="row-title">{g.title}</h2>
          <FocusSection focusKey={`SETTINGS-${g.title}`} className="settings-list">
            {g.items.map((s) => {
              // (an older profile may hold 2 or 3 "ads before playback": that is one ad now, shown as On)
              const stored = s.key === 'adsPre' ? Math.min(1, Math.max(0, Number(settings.adsPre) || 0)) : s.key === 'adsPerBreak' ? adsPerBreak(settings) : s.key === 'liveSaveQuality' ? (settings.liveSaveQuality ?? 'best') : settings[s.key];
              const i = s.opts.findIndex((o) => o.v === stored);
              const cur = s.opts[Math.max(0, i)];
              // Automatic glass that chose lite because the browser draws without a graphics card says so (and how to get the clear look back)
              const softGlass = s.key === 'glass' && cur.v === 'auto' && document.documentElement.dataset.glassWhy === 'software';
              const hint = softGlass ? 'Lite: turn on hardware acceleration in this browser for clear glass' : s.key === 'quality' ? qualityHint(String(cur.v)) : HINTS[s.key];
              return (
                <Fragment key={s.key}>
                <Focusable
                  focusKey={`SET-${s.key}`}
                  className="setting"
                  onEnter={() => {
                    const v = s.opts[(i + 1) % s.opts.length].v;
                    setSettings({ ...settings, [s.key]: v });
                    if (s.key === 'glass') applyGlassMode(v as Settings['glass']);
                  }}
                  testId={`setting-${s.key}`}
                  label={`${s.label}: ${cur.label}`}
                >
                  <span className="setting-label">
                    {s.label}
                    {hint && <small>{hint}</small>}
                  </span>
                  <span className="setting-val">
                    {cur.label} <Icon name="chevronRight" size={16} />
                  </span>
                </Focusable>
                {s.key === 'glass' && <EffectsSetting />}
                {s.key === 'glass' && <HoldSpeedSetting />}
                </Fragment>
              );
            })}
          </FocusSection>
        </section>
        {g.title === 'Playback' && <ThisTvSection update={update} />}
        {g.title === 'Ads' && settings.ads && profile?.isAdmin && adLib && <AdLibrary api={adLib} />}
        {g.title === 'Playback' && <WatchPartySection />}
        </Fragment>
      ))}
      <StatsSection source={source} />
      <CantGetSection source={source} />
      <VoiceSettings />
      <Suspense fallback={null}>
        <Round5Sections />
      </Suspense>
      {profile?.isAdmin && (
        <section className="settings-section" id="admin-tools">
          <h2 className="row-title">Server</h2>
          <FocusSection focusKey="SETTINGS-setup" className="settings-list">
              <SetupRow source={source} onOpen={() => nav('/settings/setup')} />
            </FocusSection>
          {source.getTiles && (
            <Disclosure id="tile-changes" label="Tile changes">
              <TilesSection source={source} />
            </Disclosure>
          )}
          <Disclosure id="server-tools" label="Health, catalog and ad-break tools">
            <StackHealth source={source} />
            <CoverageAbout source={source} />
            <Suspense fallback={null}>
              <BreakAudit />
            </Suspense>
          </Disclosure>
        </section>
      )}
      <section className="settings-section" id="group-more">
        <h2 className="row-title">More</h2>
        <FocusSection focusKey="SETTINGS-more" className="settings-list">
        {import.meta.env.VITE_SERVER_SETUP === '1' && (
          <Focusable
            className="setting"
            onEnter={() => {
              forgetServer();
              location.reload();
            }}
            testId="change-server"
          >
            <span>Server address</span>
            <span className="setting-val">{savedServer() ?? '—'}</span>
          </Focusable>
        )}
        {inWebOsShell() && (
          <Focusable className="setting" onEnter={webOsChangeServer} testId="change-server">
            <span>Server address</span>
            <span className="setting-val">{location.origin}</span>
          </Focusable>
        )}
        <Focusable className="setting" onEnter={() => nav('/remote')} testId="open-remote">
          <span>Use as a remote</span>
          <Icon name="remote" size={16} />
        </Focusable>
        <Focusable className="setting" onEnter={() => nav('/browse')} focusKey="SET-browse">
          <span>Browse categories</span>
          <Icon name="chevronRight" size={16} />
        </Focusable>
        </FocusSection>
      </section>
      {source.mode === 'mock' && <ConnectTmdb />}
      {notes.length > 0 && (
        <section className="settings-section" id="notifications">
          <h2 className="row-title">Notifications</h2>
          <ul className="notes">
            {notes.map((n) => (
              <li key={n.id} className={n.read ? '' : 'unread'}>
                <span className="avail avail-ready">
                  <span className="avail-mark" />
                </span>
                <button className="link" onClick={() => nav(notificationPath(n))} data-testid={`note-${n.id}`}>
                  {n.message}
                </button>
                <span className="muted"> · {new Date(n.at).toLocaleString('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <section className="settings-section about-credits" id="about" data-testid="licenses">
        <h2 className="row-title">About</h2>
        <BuildAbout />
        <p className="small muted" data-testid="avatar-credits">
          Pictures and details from{' '}
          <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer">
            TMDB
          </a>
          ; this product uses the TMDB API but is not endorsed or certified by TMDB.
        </p>
        <p className="small muted" data-testid="weather-credits">
          Weather by{' '}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Open-Meteo.com
          </a>{' '}
          (CC BY 4.0); shader shapes after Inigo Quilez (
          <a href="https://iquilezles.org/" target="_blank" rel="noreferrer">
            iquilezles.org
          </a>
          ).
        </p>
        <Disclosure id="details" label="Device details">
          <div className="mono muted settings-diag">
            <p>
              Source: {source.mode === 'mock' ? 'MockSource (simulated, in-browser)' : 'Live (Jellyfin + Seerr via BFF)'} · Profile: {profile?.name}
              {profile?.maxCert ? ` · up to ${profile.maxCert}` : ''}
            </p>
            <p>
              Device: {caps.cls} · {caps.hdr.dv ? 'Dolby Vision' : caps.hdr.hdr10 ? 'HDR10' : 'SDR'}
              {caps.hdr.hdr10plus ? ' · HDR10+' : ''} · audio {caps.passthrough ? 'passthrough' : 'decoded'}
              {caps.networkCapMbps ? ` · Ethernet cap ${caps.networkCapMbps} Mbps` : ''} · glass {document.documentElement.dataset.glass ?? 'full'} · effects {document.documentElement.dataset.fx ?? 'full'}
            </p>
            <p data-testid="nav-diag">Navigation: {perfLine()} <Focusable className="chip" onEnter={perfReset} testId="nav-diag-reset" label="Reset the navigation measurement">reset</Focusable></p>
            <ResumeDiag source={source} />
            <p data-testid="weather-diag">Weather backdrop: {weatherDiag()}</p>
            <p data-testid="swarm-diag">Loader (Preparing screen): {swarmBudgetLine()}</p>
            <p data-testid="perf-diag">Launch speed (last page opened at launch): {launchPerfLine()}</p>
            <p>Build {__BUILD_TIME__}</p>
          </div>
        </Disclosure>
      </section>
    </div>
  );
}


/**
 * Settings → Connect TMDB (demo only): paste a TMDB API key (v3) or read-access token (v4). The demo then calls TMDB
 * directly from this browser and every row, title page, person and search becomes real. The key is stored only in
 * this browser's localStorage; it is never part of the built file.
 */
function ConnectTmdb() {
  const { source, bump, toast } = useApp();
  const mock = source as unknown as MockSource;
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [connected, setConnected] = useState(!!mock.tmdbConnected);
  return (
    <section className="settings-section tmdb-connect" id="tmdb" data-testid="tmdb-connect">
      <h2 className="row-title">Connect TMDB (optional)</h2>
      <p className="muted settings-intro">
        Add a free TMDB key for real posters and what’s popular now. It stays in this browser.
      </p>
      {connected ? (
        <FocusSection focusKey="TMDB" className="tmdb-row" row>
          <span className="avail avail-ready">
            <span className="avail-mark" />
            <span className="avail-word">Connected — rows come from TMDB</span>
          </span>
          <Focusable
            className="btn btn-pill"
            testId="tmdb-disconnect"
            onEnter={() => {
              mock.disconnectTmdb();
              setConnected(false);
              bump();
              toast('Disconnected from TMDB', 'info');
            }}
          >
            Disconnect
          </Focusable>
        </FocusSection>
      ) : (
        <FocusSection focusKey="TMDB" className="tmdb-row" row>
          <input className="tmdb-key mono" value={key} onChange={(e) => setKey(e.target.value)} placeholder="TMDB API key (v3) or read access token (v4)" aria-label="TMDB API key or read access token" data-testid="tmdb-key" autoComplete="off" spellCheck={false} />
          <Focusable
            className="btn btn-pill"
            testId="tmdb-connect-btn"
            disabled={busy || !key.trim()}
            onEnter={async () => {
              setBusy(true);
              setErr('');
              try {
                await mock.connectTmdb(key);
                setConnected(true);
                setKey('');
                bump();
                toast('Connected to TMDB', 'ok');
              } catch (e) {
                setErr((e as Error).message);
              } finally {
                setBusy(false);
              }
            }}
          >
            {busy ? 'Checking…' : 'Connect'}
          </Focusable>
        </FocusSection>
      )}
      {err && (
        <p className="warn" role="alert" data-testid="tmdb-error">
          {err}
        </p>
      )}
      <p className="small muted attribution-inline">
        {ATTRIBUTION.tmdb}. {ATTRIBUTION.justwatch}.
      </p>
    </section>
  );
}

const fmtBuildTime = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' });
};
/** Settings > About (admin only): what the library holds vs what search and the rails can reach, so a missing title can be told apart from a capped rail */
function CoverageAbout({ source }: { source: CinemaSource }) {
  const [c, setC] = useState<CatalogCoverage | null | undefined>(undefined);
  const [busy, setBusy] = useState(false);
  const load = () => {
    setBusy(true);
    source.getCoverage().then(setC, () => setC(null)).finally(() => setBusy(false));
  };
  const n = (x: number) => x.toLocaleString('en-US');
  return (
    <div className="build-about coverage-about" data-testid="catalog-coverage">
      <h3 className="row-title">Catalog coverage</h3>
      {c === undefined && (
        <Focusable className="btn btn-pill" focusKey="ABOUT-coverage" onEnter={load} testId="coverage-load">{busy ? 'Reading…' : 'Check catalog coverage'}</Focusable>
      )}
      {c === null && <p className="muted" data-testid="coverage-error">Couldn’t read the coverage just now.</p>}
      {c && (
        <>
          <dl className="build-grid">
            <dt>Jellyfin reports</dt>
            <dd data-testid="coverage-jellyfin">{n(c.library.jellyfinReports.movies)} movies · {n(c.library.jellyfinReports.series)} shows</dd>
            <dt>Searchable</dt>
            <dd data-testid="coverage-searchable">{n(c.library.searchable.movies)} movies · {n(c.library.searchable.series)} shows</dd>
            {c.library.dropped.map((d) => (
              <Fragment key={d.reason}>
                <dt>Left out: {d.reason}</dt>
                <dd>{n(d.count)}{d.examples.length ? ` · ${d.examples.slice(0, 3).join(', ')}` : ''}</dd>
              </Fragment>
            ))}
            <dt>With overview / tags</dt>
            <dd>{n(c.library.fieldCoverage.overview)} / {n(c.library.fieldCoverage.tags)}</dd>
            <dt>Themes</dt>
            <dd>{c.themes.total} · in season: {c.themes.inSeason.join(', ') || 'none'}</dd>
          </dl>
          {c.rails.length > 0 && (
            <ul className="coverage-rails" data-testid="coverage-rails">
              {c.rails.map((r) => (
                <li key={`${r.page}:${r.id}`} className={r.capped ? 'bad' : 'ok'}>
                  <b>{r.page} · {r.title}</b> <span>{r.returned} of {r.eligible}{r.capped ? ' (capped, no See all)' : r.seeAll ? ' (See all)' : ''}</span>
                </li>
              ))}
            </ul>
          )}
          {c.notes.map((t) => <p key={t} className="small muted">{t}</p>)}
        </>
      )}
    </div>
  );
}

/** Settings > About: exactly which build this device runs (commit, version, time) and which one the server has */
function BuildAbout() {
  const [server, setServer] = useState<BuildReport | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void fetchServerBuild().then((b) => live && setServer(b));
    return () => { live = false; };
  }, []);
  const stale = buildDiffers(loadedBuild, server?.web);
  return (
    <div className="build-about" data-testid="build-about">
      <h3 className="row-title">Build</h3>
      <dl className="build-grid">
        <dt>This device</dt>
        <dd data-testid="build-loaded"><b className="mono">{loadedBuild.sha}</b> · v{loadedBuild.version} · built {loadedBuild.time ? fmtBuildTime(loadedBuild.time) : 'time unknown'}</dd>
        <dt>Server</dt>
        <dd data-testid="build-server">
          {server === undefined ? 'Checking…' : server ? <><b className="mono">{server.server.sha}</b> · v{server.server.version} · built {server.server.time ? fmtBuildTime(server.server.time) : 'time unknown'}</> : 'Not reachable from here'}
        </dd>
        {server?.web && (
          <>
            <dt>Web build served</dt>
            <dd data-testid="build-served"><b className="mono">{server.web.sha}</b> · built {fmtBuildTime(server.web.time)}</dd>
          </>
        )}
      </dl>
      {server?.web && (
        <p className={`build-state ${stale ? 'warn' : 'ok'}`} data-testid="build-state">
          {stale ? 'The server has a newer build than this page. Reload to get it.' : 'This device runs the build the server is serving.'}
        </p>
      )}
    </div>
  );
}

type AuditView = { running?: boolean; progress?: { phase: string; done: number; total: number; elapsedMs: number } | null; at: string; summary: string; thinCollections: string[]; thinSeasonal?: string[]; seeAllIssues?: string[]; searchIssues?: string[]; pages: { page: string; rows: number; thinRows: string[]; problems: string[]; error?: string }[] };
type Health = { ok: boolean; services: Array<{ name: string; ok: boolean; ms: number; detail: string }> };
/** Admin only: every service the app depends on (Jellyfin, Seerr, Radarr/Sonarr, the media mount, cache disk) with timings */
function StackHealth({ source }: { source: unknown }) {
  const live = source as { catalogAudit?: (run?: boolean) => Promise<AuditView>; stackHealth?: () => Promise<Health>; pipelineStats?: () => Promise<{ count: number; medianSec: number | null; p90Sec: number | null; slowestSec: number | null }> };
  const [pl, setPl] = useState<{ count: number; medianSec: number | null; p90Sec: number | null; slowestSec: number | null } | null>(null);
  const [h, setH] = useState<Health | null>(null);
  const [err, setErr] = useState(false);
  const [au, setAu] = useState<AuditView | null>(null);
  const [auBusy, setAuBusy] = useState(false);
  // the audit runs on the server in the background: ask for it, then poll its progress until it has a finished report
  const audit = (fresh: boolean) => {
    setAuBusy(true);
    live.catalogAudit?.(fresh).then(setAu, () => setAuBusy(false));
  };
  useEffect(() => {
    if (!auBusy) return;
    const t = setInterval(() => {
      live.catalogAudit?.(false).then((r) => { setAu(r); if (!r.running) setAuBusy(false); }, () => undefined);
    }, 2000);
    return () => clearInterval(t);
  }, [auBusy]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (au?.running && !auBusy) setAuBusy(true); }, [au?.running]); // eslint-disable-line react-hooks/exhaustive-deps
  const run = () => {
    setErr(false);
    live.stackHealth?.().then(setH, () => setErr(true));
    live.pipelineStats?.().then(setPl, () => undefined);
  };
  useEffect(run, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (!live.stackHealth) return null;
  return (
    <div className="stack-health" data-testid="stack-health">
      <h3 className="row-title">
        System health {h && <span className={h.ok ? 'ok' : 'bad'}>{h.ok ? 'All up' : 'Needs attention'}</span>}
      </h3>
      {err && <p className="muted">Couldn’t read the stack just now.</p>}
      <ul>
        {(h?.services ?? []).map((x) => (
          <li key={x.name} className={x.ok ? 'ok' : 'bad'}>
            <i aria-hidden="true" /> <b>{x.name}</b> <span>{x.detail}</span> <em>{x.ms} ms</em>
          </li>
        ))}
      </ul>
      {pl && pl.count > 0 && (
        <p className="muted" data-testid="pipeline-stats">
          Request → ready since the last restart: median {pl.medianSec} s · slowest {pl.slowestSec} s · {pl.count} title{pl.count === 1 ? '' : 's'}
        </p>
      )}
      <Focusable className="btn btn-pill" onEnter={run} testId="stack-health-refresh">
        Re-check
      </Focusable>
      {live.catalogAudit && (
        <div className="catalog-audit" data-testid="catalog-audit">
          <h3 className="row-title">Catalog audit</h3>
          {auBusy && au?.progress && <p className="muted" data-testid="catalog-audit-progress">Checking: {au.progress.phase} · {au.progress.done}/{au.progress.total} · {Math.round(au.progress.elapsedMs / 1000)} s</p>}
          {au?.at ? (
            <>
              <p className="muted">{au.summary} · {new Date(au.at).toLocaleString()}</p>
              <ul>
                {au.pages.filter((p) => p.error || p.problems.length || p.thinRows.length).map((p) => (
                  <li key={p.page} className="bad"><i aria-hidden="true" /> <b>{p.page}</b> <span>{p.error ?? [...p.thinRows.slice(0, 4).map((x) => `thin: ${x}`), ...p.problems.slice(0, 3)].join(' · ')}</span></li>
                ))}
                {(au.seeAllIssues?.length ?? 0) > 0 && <li className="bad"><i aria-hidden="true" /> <b>See all</b> <span>{au.seeAllIssues!.slice(0, 4).join('; ')}</span></li>}
                {(au.searchIssues?.length ?? 0) > 0 && <li className="bad"><i aria-hidden="true" /> <b>Search</b> <span>{au.searchIssues!.slice(0, 6).join('; ')}</span></li>}
                {(au.thinSeasonal?.length ?? 0) > 0 && <li className="bad"><i aria-hidden="true" /> <b>Seasonal tiles</b> <span>{au.thinSeasonal!.slice(0, 8).join(', ')}</span></li>}
                {au.thinCollections.length > 0 && <li className="bad"><i aria-hidden="true" /> <b>Collections</b> <span>{au.thinCollections.slice(0, 8).join(', ')}</span></li>}
              </ul>
            </>
          ) : <p className="muted">Not run yet.</p>}
          <Focusable className="btn btn-pill" onEnter={() => audit(true)} testId="catalog-audit-run">{auBusy ? 'Checking…' : au?.at ? 'Run again' : 'Run the audit'}</Focusable>
        </div>
      )}
    </div>
  );
}
