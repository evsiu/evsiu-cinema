// Settings (code-split: not needed for first paint).
import { perfLine as launchPerfLine } from '../app/perfmetrics';
import { LANGUAGES, ORIGINAL_AUDIO } from '../../../shared/title-prefs';
import { Fragment, lazy, Suspense, useEffect, useRef, useState } from 'react';
import { ATTRIBUTION } from '../../../shared/catalog/services';
import type { MockSource } from '../data/mock/MockSource';
import { useNavigate } from 'react-router-dom';
import { LINE_PROFILES, type LineProfile } from '../../../shared/quality/smartstart';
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
import '../styles/sports.css';
import { Focusable, FocusSection, useInitialFocus } from '../nav/spatial';
import { ProfileAvatar } from '../components/Avatar';
import { notificationPath } from '../../../shared/links';
import { VoiceSettings } from '../voice/VoiceSettings';
import { perfLine, perfReset } from '../nav/perfProbe';
import { swarmBudgetLine } from '../fx/tvBudget';
import { buildDiffers, fetchServerBuild, loadedBuild } from '../app/updateCheck';
import type { BuildReport } from '../../../shared/api';
// the round-5 sections (sharing / invites, history, security) are their own chunk, loaded when Settings opens
const Round5Sections = lazy(() =>
  import('./profiles5').then((m) => ({
    default: () => (
      <>
        <m.SharingSection />
        <m.HistorySection />
        <m.RecentlyPlayedSection />
        <m.StorageSection />
        <m.BreakAuditSection />
        <m.SecuritySection />
      </>
    ),
  })),
);

const SETTING_OPTS: { key: keyof Settings; label: string; opts: { v: Settings[keyof Settings]; label: string }[] }[] = [
  { key: 'theme', label: 'Appearance', opts: [{ v: 'night', label: 'Night (Midnight)' }, { v: 'day', label: 'Day' }, { v: 'system', label: 'Match system' }] },
  { key: 'quality', label: 'Streaming quality', opts: [{ v: 'auto', label: 'Auto (Direct Play first)' }, { v: 'original', label: 'Original' }, { v: '1080p', label: '1080p' }, { v: '720p', label: '720p' }] },
  { key: 'autoplayNext', label: 'Autoplay next episode', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'askResume', label: 'Ask before resuming', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'autoplayPreviews', label: 'Autoplay previews', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'previewSound', label: 'Preview sound', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'previewVolumeMode', label: 'Preview volume', opts: [{ v: 'match', label: 'Match playback' }, { v: 'custom', label: 'Custom' }] },
  { key: 'previewVolume', label: 'Custom preview volume', opts: [20, 40, 60, 80, 100].map((v) => ({ v, label: `${v} %` })) },
  { key: 'stillWatchingAfter', label: '“Still watching?” after', opts: [{ v: 2, label: '2 episodes' }, { v: 3, label: '3 episodes' }, { v: 5, label: '5 episodes' }, { v: 99, label: 'Never' }] },
  // per profile; any title's page can override them for that title (shared/title-prefs.ts)
  { key: 'defaultAudioLang', label: 'Audio language', opts: [...LANGUAGES.map((l) => ({ v: l.code, label: l.label })), { v: ORIGINAL_AUDIO, label: 'Original (the file’s own)' }] },
  { key: 'defaultSubtitleLang', label: 'Subtitles', opts: [{ v: 'off', label: 'Off' }, ...LANGUAGES.map((l) => ({ v: l.code, label: l.label }))] },
  // language rules: a category's own default, below a title's own choice and above the two defaults (shared/title-prefs.ts)
  { key: 'animeAudioLang', label: 'Anime audio', opts: [{ v: 'default', label: 'Same as above' }, ...LANGUAGES.map((l) => ({ v: l.code, label: l.label })), { v: ORIGINAL_AUDIO, label: 'Original (the file’s own)' }] },
  { key: 'animeSubtitleLang', label: 'Anime subtitles', opts: [{ v: 'default', label: 'Same as above' }, { v: 'off', label: 'Off' }, ...LANGUAGES.map((l) => ({ v: l.code, label: l.label }))] },
  { key: 'foreignFilms', label: 'Foreign-language films & shows', opts: [{ v: 'original', label: 'Original audio + subtitles' }, { v: 'default', label: 'Use my audio language' }] },
  { key: 'subtitleSize', label: 'Subtitle size', opts: [{ v: 'small', label: 'Small' }, { v: 'medium', label: 'Medium' }, { v: 'large', label: 'Large' }] },
  { key: 'subtitleStyle', label: 'Subtitle style', opts: [{ v: 'plain', label: 'Plain' }, { v: 'shadow', label: 'Drop shadow' }, { v: 'box', label: 'Boxed' }] },
  { key: 'defaultLane', label: 'Default version', opts: [{ v: 'now', label: 'Play now (fast start)' }, { v: 'best', label: 'Best quality (when available)' }] },
  { key: 'prepareNext', label: 'Prepare the next episode', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'prewarm', label: 'Background downloads', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'ads', label: 'Your own ads', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'adsOverLive', label: 'Cover live TV ad breaks', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'adsPre', label: 'Ad before a film or episode', opts: [{ v: 0, label: 'Off' }, { v: 1, label: 'On' }] },
  { key: 'adsEvery', label: 'Ad breaks in films and episodes', opts: [{ v: 0, label: 'Never' }, { v: -1, label: 'Automatic' }, ...[10, 20, 30, 45].map((v) => ({ v, label: `${v} min` }))] },
  { key: 'seasonalDecor', label: 'Seasonal decorations', opts: [{ v: true, label: 'On' }, { v: false, label: 'Off' }] },
  { key: 'glass', label: 'Glass effects', opts: [{ v: 'auto', label: 'Automatic' }, { v: 'full', label: 'Full (live blur)' }, { v: 'lite', label: 'Lite (faster on TVs)' }] },
  { key: 'spoilerFree', label: 'Sports scores', opts: [{ v: true, label: 'Hidden (spoiler-free)' }, { v: false, label: 'Shown' }] },
  { key: 'sportsOdds', label: 'Odds on game pages', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
  { key: 'sportsWinProb', label: 'Win probability', opts: [{ v: false, label: 'Off' }, { v: true, label: 'On' }] },
];

const MOCK_OPTS: typeof SETTING_OPTS = [
  { key: 'mockLine', label: 'Simulated connection', opts: (Object.keys(LINE_PROFILES) as LineProfile[]).map((k) => ({ v: k, label: LINE_PROFILES[k].label })) },
];

const HINTS: Record<string, string> = {
  autoplayPreviews: 'Trailers on featured titles and when you pause on a poster',
  prepareNext: 'Downloads one episode ahead while you watch',
  prewarm: 'Starts titles from Continue Watching early, using your indexers',
  ads: 'Plays random mp4s from the server’s ads folder (cache/ads) — an ad counter shows the time left. The same ad never plays twice in a row',
  adsOverLive: 'Live TV: when a channel signals an ad break, your ads play back to back for exactly as long as the real break lasts (the channel’s frame, logo and bugs stay), then the channel returns. Only channels that mark their breaks are covered (Pluto, FOX LiveNOW, Cheddar, CBS local news, …); a channel that marks none, such as CNN, gets no ads, never one on tuning in',
  adsPre: 'One ad before a film or episode starts. Never on a live channel',
  adsEvery: 'Films and episodes: one ad at a seam (a chapter, a commercial marker) every so often. Automatic follows the length: about every 8 min for a sitcom, 12 for a drama, 25 for a film. Not used on live TV',
  seasonalDecor: 'Halloween, holidays and other seasons',
  defaultLane: 'Play now starts fastest; Best is the highest quality file',
  quality: 'Auto plays the best this device can handle',
  animeAudioLang: 'Anime is detected from its details (animation made in Japan). A title’s own choice still wins',
  foreignFilms: 'Titles not originally in English play in their own language with subtitles in yours',
  stillWatchingAfter: 'Asks before playing on and on',
  spoilerFree: 'Hide scores until you choose to see them',
  sportsOdds: 'Betting lines and the market-implied chance on a game page. Informational only, off by default. Not shown while scores are hidden, and never on kids profiles',
  sportsWinProb: 'The pre-game predictor and the live win-probability line. A separate switch from odds. Not shown while scores are hidden, and never on kids profiles',
};
const GROUPS: { title: string; keys: string[] }[] = [
  { title: 'Playback', keys: ['quality', 'defaultLane', 'autoplayNext', 'askResume', 'stillWatchingAfter', 'prepareNext', 'prewarm'] },
  { title: 'Language & subtitles', keys: ['defaultAudioLang', 'defaultSubtitleLang', 'animeAudioLang', 'animeSubtitleLang', 'foreignFilms', 'subtitleSize', 'subtitleStyle'] },
  { title: 'Ads', keys: ['ads', 'adsOverLive', 'adsPre', 'adsEvery'] },
  { title: 'Previews', keys: ['autoplayPreviews', 'previewSound', 'previewVolumeMode', 'previewVolume'] },
  { title: 'Appearance', keys: ['theme', 'glass', 'seasonalDecor', 'spoilerFree'] },
  { title: 'Sports data', keys: ['sportsOdds', 'sportsWinProb'] },
];
/** the options in titled groups; anything not named above lands in a last group so a new setting is never hidden */
function groupedOpts(mock: boolean, kids = false, customVolume = true) {
  const all = [...SETTING_OPTS, ...(mock ? MOCK_OPTS : [])];
  const used = new Set(GROUPS.flatMap((g) => g.keys));
  const groups = GROUPS.map((g) => ({ title: g.title, items: g.keys.filter((k) => customVolume || k !== 'previewVolume').map((k) => all.find((o) => o.key === k)).filter((o): o is (typeof all)[number] => !!o) }));
  const rest = all.filter((o) => !used.has(o.key));
  if (rest.length) groups.push({ title: mock ? 'Demo' : 'Other', items: rest });
  // market data is never offered on a kids profile
  return groups.filter((g) => !(kids && g.title === 'Sports data')).filter((g) => g.items.length);
}

/** jump chips for every section on the page (one row, scrolls sideways); the chip of the section in view is lit */
function SectionRail({ groups }: { groups: string[] }) {
  const items = [
    { id: 'profile', label: 'Profile' },
    ...groups.map((t) => ({ id: `group-${t.toLowerCase().replace(/[^a-z]+/g, '-')}`, label: t })),
    { id: 'group-more', label: 'More' },
    { id: 'notifications', label: 'Notifications' },
    { id: 'about', label: 'About' },
  ];
  const [on, setOn] = useState('profile');
  // a chip that was chosen stays lit while its jump scrolls (the last sections sit too low on the page ever to reach the spy band, so
  // About / Notifications / More never lit: the press looked dead)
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
  }, [groups.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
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
      label={`Effects: ${FX_LABEL[pref]}`}
    >
      <span className="setting-label">
        Effects
        <small>Motion and animation on this device. Automatic is calm on TVs and when your system asks for reduced motion</small>
      </span>
      <span className="setting-val" data-fx-pref={pref} data-fx-tier={tier}>
        {pref === 'auto' ? `Automatic · ${tier === 'full' ? 'Full' : tier === 'lite' ? 'Lite' : 'Off'}` : FX_LABEL[pref]} <Icon name="chevronRight" size={16} />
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
        <small>How long to hold OK on a tile for its options (kept with your profile). Menu opens them at once</small>
      </span>
      <span className="setting-val" data-hold-ms={ms}>
        {word(ms)} · {ms} ms <Icon name="chevronRight" size={16} />
      </span>
    </Focusable>
  );
}

/** "Resume: Low Tide S1E3 · this app sent 21:04 (progress) 12 s ago · server 21:04 from report, 12 s ago · queued 0": what the app thinks, so a wrong resume point can be told from a wrong server one */
function ResumeDiag({ source }: { source: CinemaSource }) {
  const [line, setLine] = useState('looking…');
  useEffect(() => {
    let live = true;
    const kv = typeof localStorage !== 'undefined' ? localStorage : undefined;
    const mine = lastReport(kv);
    const queued = kv ? pending(kv).length : 0;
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
  return (
    <div className="page settings-page" data-testid="settings-page">
      <h1 className="page-title">Settings</h1>
      <SectionRail groups={groupedOpts(source.mode === 'mock', !!profile?.isKids, settings.previewVolumeMode === 'custom').map((g) => g.title)} />
      {profile && (
        <section className="settings-section settings-profile-section" id="profile">
          <h2 className="row-title">Profile</h2>
          <FocusSection focusKey="SET-PROFILE" className="settings-profile" row>
            <ProfileAvatar p={profile} className="settings-avatar" />
            <span className="settings-profile-text">
              <span className="settings-profile-name">{profile.name}</span>
              <span className="small muted">{profile.isAdmin ? 'Admin' : profile.isKids ? `Kids · up to ${profile.maxCert}` : 'Profile'}</span>
            </span>
            <Focusable focusKey="SET-picture" className="btn btn-pill" onEnter={() => nav('/settings/picture')} testId="change-picture">
              Change picture
            </Focusable>
            {profile.isAdmin && (
              <Focusable className="btn btn-pill" onEnter={() => nav('/profiles/manage')} testId="settings-manage-profiles">
                Manage profiles
              </Focusable>
            )}
          </FocusSection>
          {profile.isAdmin && <StackHealth source={source} />}
        </section>
      )}
      {groupedOpts(source.mode === 'mock', !!profile?.isKids, settings.previewVolumeMode === 'custom').map((g) => (
        <section key={g.title} className="settings-section" id={`group-${g.title.toLowerCase().replace(/[^a-z]+/g, '-')}`}>
          <h2 className="row-title">{g.title}</h2>
          <FocusSection focusKey={`SETTINGS-${g.title}`} className="settings-list">
            {g.items.map((s) => {
              // (an older profile may hold 2 or 3 "ads before playback": that is one ad now, shown as On)
              const stored = s.key === 'adsPre' ? Math.min(1, Math.max(0, Number(settings.adsPre) || 0)) : settings[s.key];
              const i = s.opts.findIndex((o) => o.v === stored);
              const cur = s.opts[Math.max(0, i)];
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
                    {HINTS[s.key] && <small>{HINTS[s.key]}</small>}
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
      ))}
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
        <Focusable className="setting" onEnter={() => nav('/remote')} testId="open-remote">
          <span>Use as a remote / send to TV</span>
          <Icon name="remote" size={16} />
        </Focusable>
        <Focusable className="setting" onEnter={() => nav('/browse')} focusKey="SET-browse">
          <span>Browse categories</span>
          <Icon name="chevronRight" size={16} />
        </Focusable>
        <Focusable
          className="setting"
          onEnter={() => {
            source.logout();
            setProfile(null);
            nav('/profiles');
          }}
          testId="switch-profile"
        >
          <span>Switch profile</span>
          <span className="setting-val">{profile?.name}</span>
        </Focusable>
        </FocusSection>
      </section>
      <VoiceSettings />
      <Suspense fallback={null}>
        <Round5Sections />
      </Suspense>
      {source.mode === 'mock' && <ConnectTmdb />}
      <section className="settings-section" id="notifications">
        <h2 className="row-title">Notifications</h2>
        {notes.length === 0 && <p className="muted">Nothing yet. You’ll hear here when a requested title is ready.</p>}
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
      <section className="settings-section about-credits" id="about" data-testid="licenses">
        <h2 className="row-title">About &amp; licenses</h2>
        <BuildAbout />
        {profile?.isAdmin && <CoverageAbout source={source} />}
        <p className="small muted" data-testid="avatar-credits">
          Posters, logos, previews and profile pictures come from TMDB. This product uses the TMDB API but is not endorsed or certified by{' '}
          <a href="https://www.themoviedb.org" target="_blank" rel="noreferrer">
            TMDB
          </a>
          . Nothing is stored on the server except small ids.
        </p>
        <p className="small muted" data-testid="weather-credits">
          Weather data by{' '}
          <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">
            Open-Meteo.com
          </a>{' '}
          (CC BY 4.0). The weather backdrop is drawn by our own shader; its signed-distance shape helpers follow formulas published by Inigo Quilez (
          <a href="https://iquilezles.org/" target="_blank" rel="noreferrer">
            iquilezles.org
          </a>
          ).
        </p>
      </section>
      <section className="settings-section mono muted">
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
      <p className="muted">
        The demo’s rows use Netflix’s official weekly Top 10 (real titles, generated artwork). With your own free TMDB key it shows what’s popular on every service right now — Netflix, HBO Max, Disney+, Prime Video, Apple TV, Hulu, Paramount+, Peacock — with real posters, logos, cast and trailers. The key stays in this browser only.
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
