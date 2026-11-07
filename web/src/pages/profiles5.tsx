// Round 5 (code-split): add / edit / delete profiles, the avatar picker with "upload your own" (cropped to the
// squircle), invite links and the invitee's onboarding, the 2FA step-up prompt, and the Settings sections for
// sharing, security and watch history.
import { AvatarStudio } from "../components/AvatarStudio";
import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  Fragment,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useNavigate, useParams } from "react-router-dom";
import { AVATAR_CATALOG, AVATAR_CATEGORIES, AVATAR_COUNT, avatarEntry, isAvatarId, randomAvatarId, resolveAvatarId, searchAvatars, type AvatarCategory } from "../../../shared/avatars";
import type {
  AdminProfile,
  AuditEntry,
  ClearMediaView,
  CreatedInvite,
  Invite,
  InvitePublic,
  JanitorStatus,
  LedgerExportFile,
  NewProfileInput,
  Profile,
  ProfileLimits,
  ProfilePatch,
  ProtectedTitleView,
  TwoFactorSetup,
  TwoFactorStatus,
} from "../../../shared/types";
import { useApp, useData } from "../app/context";
import { leavesPhrase } from "../../../shared/janitor-policy";
import type { BreakSpanView, BreakSummaryView } from "../../../shared/types";
import { AvatarTile, ProfileAvatar } from "../components/Avatar";
import { load, save } from "../data/store";
import { Icon } from "../components/Icon";
import { ErrorNote, Modal, Spinner } from "../components/ui";
import {
  Focusable,
  FocusSection,
  useBackHandler,
  useInitialFocus,
} from "../nav/spatial";
import "../styles/round5.css";

export const KIDS_LIMITS = ["G", "PG", "PG-13", "TV-Y7", "TV-PG", "TV-14"];

// ---------- 2FA step-up ----------
type Coded = Error & { code?: string };

/**
 * Wraps admin calls: when the server (or the demo) answers "mfa_required", ask for the 6-digit code, verify it, and
 * retry the call once. Renders its own prompt.
 */
export function useAdminCall(): {
  run: <T>(fn: () => Promise<T>) => Promise<T>;
  prompt: ReactNode;
} {
  const { source } = useApp();
  const [pending, setPending] = useState<{
    resolve: (ok: boolean) => void;
  } | null>(null);
  const run = useCallback(async <T,>(fn: () => Promise<T>): Promise<T> => {
    try {
      return await fn();
    } catch (e) {
      if ((e as Coded).code !== "mfa_required") throw e;
      const ok = await new Promise<boolean>((resolve) =>
        setPending({ resolve }),
      );
      if (!ok) throw new Error("Two-factor code needed for this");
      return fn();
    }
  }, []);
  const prompt = (
    <CodePrompt
      open={!!pending}
      title="Two-factor code"
      note={
        source.mode === "mock"
          ? "Demo code: 246810"
          : "Open your authenticator app and enter the code for evsiu Media."
      }
      onCancel={() => {
        pending?.resolve(false);
        setPending(null);
      }}
      onCode={async (code) => {
        await source.verifyTwoFactor(code);
        pending?.resolve(true);
        setPending(null);
      }}
    />
  );
  return { run, prompt };
}

/** a 6-digit code pad (TV) + input (phone/desktop) */
export function CodePrompt({
  open,
  title,
  note,
  onCode,
  onCancel,
}: {
  open: boolean;
  title: string;
  note?: string;
  onCode: (code: string) => Promise<void>;
  onCancel: () => void;
}) {
  const [code, setCode] = useState("");
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (open) {
      setCode("");
      setErr("");
    }
  }, [open]);
  const submit = async (c: string) => {
    setBusy(true);
    setErr("");
    try {
      await onCode(c);
    } catch (e) {
      setErr((e as Error).message);
      setCode("");
    } finally {
      setBusy(false);
    }
  };
  const press = (k: string) => {
    if (k === "del") return setCode((x) => x.slice(0, -1));
    const next = (code + k).slice(0, 6);
    setCode(next);
    if (next.length === 6) void submit(next);
  };
  useInitialFocus(open ? "CODE-5" : null, [open]);
  return (
    <Modal
      open={open}
      onClose={onCancel}
      title={title}
      focusKey="CODEPAD"
      className="code-modal"
    >
      {note && <p className="muted center">{note}</p>}
      <input
        className="code-input mono"
        inputMode="numeric"
        autoComplete="one-time-code"
        value={code}
        maxLength={6}
        aria-label="6-digit code"
        data-testid="code-input"
        onChange={(e) => {
          const v = e.target.value.replace(/\D/g, "").slice(0, 6);
          setCode(v);
          if (v.length === 6) void submit(v);
        }}
      />
      <div className="pin-dots six" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5].map((i) => (
          <span key={i} className={i < code.length ? "on" : ""} />
        ))}
      </div>
      {err && <p className="pin-error">{err}</p>}
      {busy && <p className="muted center">Checking…</p>}
      <div className="pinpad">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9", "", "0", "del"].map(
          (k, i) =>
            k ? (
              <Focusable
                key={k}
                focusKey={`CODE-${k}`}
                className="pin-key"
                onEnter={() => press(k)}
                label={k === "del" ? "Delete" : k}
                testId={`code-${k}`}
              >
                {k === "del" ? <Icon name="backspace" size={22} /> : k}
              </Focusable>
            ) : (
              <span key={i} />
            ),
        )}
      </div>
    </Modal>
  );
}

const isTvLayout = () =>
  typeof document !== "undefined" &&
  document.documentElement.classList.contains("layout-tv");

// ---------- name entry: input (phones, keyboards) + a D-pad keyboard (TV) ----------
const ROWS = ["ABCDEFGHIJKLM", "NOPQRSTUVWXYZ", "1234567890-'."];
export function NameField({
  value,
  onChange,
  id = "NAME",
  autoFocus,
}: {
  value: string;
  onChange: (v: string) => void;
  id?: string;
  autoFocus?: boolean;
}) {
  const [shift, setShift] = useState(true);
  const type = (k: string) => {
    onChange((value + (shift ? k : k.toLowerCase())).slice(0, 32));
    if (shift && /[A-Z]/.test(k)) setShift(false);
  };
  // the D-pad keyboard only exists in the 10-foot layout (elsewhere it would be invisible but still focusable)
  const tv = isTvLayout();
  return (
    <div className="name-field">
      <input
        className="name-input"
        value={value}
        maxLength={32}
        autoFocus={autoFocus && !tv}
        onChange={(e) => onChange(e.target.value)}
        placeholder="Name"
        aria-label="Name"
        data-testid="name-input"
        autoComplete="off"
        spellCheck={false}
      />
      {tv && (
        <FocusSection
          focusKey={`${id}-KB`}
          className="grid-kb"
          ariaLabel="Keyboard"
        >
          {ROWS.map((row, r) => (
            <div key={r} className="grid-kb-row">
              {row.split("").map((k) => (
                <Focusable
                  key={k}
                  focusKey={`${id}-K-${k}`}
                  className="gk-key"
                  onEnter={() => type(k)}
                  label={k}
                  testId={`nk-${k}`}
                >
                  {shift ? k : k.toLowerCase()}
                </Focusable>
              ))}
            </div>
          ))}
          <div className="grid-kb-row">
            <Focusable
              className={`gk-key wide${shift ? " on" : ""}`}
              onEnter={() => setShift((x) => !x)}
              label="Shift"
            >
              ⇧
            </Focusable>
            <Focusable
              className="gk-key xwide"
              onEnter={() => onChange((value + " ").slice(0, 32))}
              label="Space"
            >
              <Icon name="space" size={20} />
            </Focusable>
            <Focusable
              className="gk-key wide"
              onEnter={() => onChange(value.slice(0, -1))}
              label="Delete"
              testId="nk-del"
            >
              <Icon name="backspace" size={20} />
            </Focusable>
          </div>
        </FocusSection>
      )}
    </div>
  );
}

// ---------- avatars ----------
const RECENT_KEY = "avatars.recent";
const RECENT_MAX = 16;
type PickerTab = "all" | "recent" | AvatarCategory;
const tabKey = (t: PickerTab) => t.toLowerCase().replace(/[^a-z]+/g, "-");

/** the avatars this device picked lately (newest first) */
export function recentAvatars(): string[] {
  try {
    return load<string[]>(RECENT_KEY, []).filter(isAvatarId).slice(0, RECENT_MAX);
  } catch {
    return [];
  }
}
export function rememberAvatar(id: string) {
  try {
    save(RECENT_KEY, [id, ...recentAvatars().filter((x) => x !== id)].slice(0, RECENT_MAX));
  } catch {
    /* storage full / blocked: no recents */
  }
}

/**
 * Round 20: the avatar picker — TMDB title posters grouped by series (shared/avatar-catalog.json). Category tabs (All, Recently
 * used, each category), a search over names and keywords, a large grid of tiles (lazy-loaded images) with the current
 * one marked, and "Upload a photo" (the crop flow) / "Remove photo". Mouse, touch and the D-pad (tabs → grid → actions).
 */
export function AvatarPicker({
  value,
  onPick,
  image,
  onImage,
  focusPrefix = "AV",
}: {
  value: string;
  onPick: (id: string) => void;
  /** the uploaded photo (URL / data URL) when one is set */
  image?: string | null;
  /** upload (a cropped data URL) / remove (null) a photo; absent = photos aren't offered */
  onImage?: (dataUrl: string | null) => void;
  focusPrefix?: string;
}) {
  const [crop, setCrop] = useState<string | null>(null);
  const [studio, setStudio] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const tv = isTvLayout();
  const [recent] = useState(recentAvatars);
  // the D-pad moves through one category at a time on the TV (fewer tiles to measure); "All" elsewhere
  const [tab, setTab] = useState<PickerTab>(() => avatarEntry(value)?.category ?? AVATAR_CATEGORIES[0]!);
  const [q, setQ] = useState("");
  const tabs: { t: PickerTab; label: string }[] = [
    ...(recent.length ? [{ t: "recent" as const, label: "Recently used" }] : []),
    ...AVATAR_CATEGORIES.map((c) => ({ t: c, label: c })),
  ];
  const shown = useMemo(() => {
    const base =
      tab === "all"
        ? AVATAR_CATALOG
        : tab === "recent"
          ? recent.map((id) => avatarEntry(id)!).filter(Boolean)
          : AVATAR_CATALOG.filter((e) => e.category === tab);
    return q.trim() ? searchAvatars(q).slice(0, 120) : base; // a search looks through every style
  }, [tab, q, recent]);
  const current = resolveAvatarId(value, "");
  const pick = (id: string) => {
    onPick(id);
    if (image) onImage?.(null);
  };
  return (
    <div className="avatar-picker" data-testid="avatar-picker-root">
      <FocusSection focusKey={`${focusPrefix}-TABS`} className="avatar-tabs" row ariaLabel="Avatar categories">
        {tabs.map(({ t, label }) => (
          <Focusable
            key={t}
            focusKey={`${focusPrefix}-tab-${tabKey(t)}`}
            className={`chip avatar-tab${tab === t ? " on" : ""}`}
            onEnter={() => setTab(t)}
            selected={tab === t}
            testId={`avatar-tab-${tabKey(t)}`}
          >
            {label}
          </Focusable>
        ))}
      </FocusSection>
      <FocusSection focusKey={`${focusPrefix}-TOOLS`} className="avatar-tools" row>
        <Focusable
          as="div"
          focusKey={`${focusPrefix}-search`}
          className="avatar-search"
          onEnter={() => searchRef.current?.focus()}
          label="Search avatars"
        >
          <Icon name="search" size={18} />
          <input
            ref={searchRef}
            type="search"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder={`Search ${AVATAR_COUNT} avatars`}
            aria-label="Search avatars"
            data-testid="avatar-search"
            autoComplete="off"
            spellCheck={false}
          />
        </Focusable>
        <Focusable focusKey={`${focusPrefix}-studio`} className="btn btn-pill" onEnter={() => setStudio(true)} testId="avatar-studio-open">
          <Icon name="sparkle" size={16} /> Customise
        </Focusable>
        {onImage && !tv && (
          <Focusable
            focusKey={`${focusPrefix}-upload`}
            className="btn btn-pill"
            onEnter={() => fileRef.current?.click()}
            testId="avatar-upload"
          >
            <Icon name="plus" size={16} /> Upload a photo
          </Focusable>
        )}
        {onImage && image && (
          <Focusable
            focusKey={`${focusPrefix}-remove`}
            className="btn btn-pill"
            onEnter={() => onImage(null)}
            testId="avatar-remove-photo"
          >
            <Icon name="trash" size={16} /> Remove photo
          </Focusable>
        )}
      </FocusSection>
      <FocusSection
        focusKey={`${focusPrefix}-GRID`}
        className="avatar-grid"
        ariaLabel="Profile pictures"
        testId="avatar-picker"
      >
        {image && (
          <Focusable
            focusKey={`${focusPrefix}-photo`}
            className="avatar-choice photo selected"
            onEnter={() => undefined}
            label="Your photo (in use)"
            selected
            testId="avatar-photo"
          >
            <img className="avatar-tile avatar-img" src={image} alt="" />
          </Focusable>
        )}
        {shown.map((e, i) => {
          const sel = !image && current === e.id;
          const heading = tab === "all" && !q.trim() && (i === 0 || shown[i - 1]!.category !== e.category);
          return (
            <Fragment key={e.id}>
            {heading && <h3 className="avatar-series" data-testid={`avatar-series-${tabKey(e.category)}`}>{e.category}</h3>}
            <Focusable
              focusKey={`${focusPrefix}-${e.id}`}
              className={`avatar-choice fx${sel ? " selected" : ""}`}
              onEnter={() => pick(e.id)}
              label={`${e.label}${sel ? " (selected)" : ""}`}
              title={e.label}
              selected={sel}
              testId={`avatar-${e.id}`}
            >
              <AvatarTile id={e.id} lazy={i > 24} />
              {sel && (
                <span className="avatar-check" aria-hidden="true">
                  <Icon name="check" size={16} />
                </span>
              )}
            </Focusable>
            </Fragment>
          );
        })}
        {!shown.length && (
          <p className="muted avatar-empty" data-testid="avatar-empty">
            No avatars match “{q}”.
          </p>
        )}
      </FocusSection>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        hidden
        data-testid="avatar-file"
        onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const r = new FileReader();
          r.onload = () => setCrop(String(r.result));
          r.readAsDataURL(f);
          e.target.value = "";
        }}
      />
      {studio && (() => {
        const cur = avatarEntry(resolveAvatarId(value, "")) ?? AVATAR_CATALOG[0]!;
        return (
          <Modal open onClose={() => setStudio(false)} title="Avatar Studio" className="studio-modal" focusKey={`${focusPrefix}-STUDIO`}>
            <AvatarStudio initialStyle={cur.style} initialSeed={cur.seed} initialOptions={cur.options} focusPrefix={`${focusPrefix}S`} onCancel={() => setStudio(false)} onSave={(id) => { pick(id); setStudio(false); }} />
          </Modal>
        );
      })()}
      <Cropper
        src={crop}
        onDone={(png) => {
          setCrop(null);
          onImage?.(png);
        }}
        onCancel={() => setCrop(null)}
      />
    </div>
  );
}

/** the same superellipse-ish squircle the avatars use (96 box), for the crop mask */
function squircle(ctx: CanvasRenderingContext2D, size: number) {
  const k = size / 96;
  ctx.beginPath();
  ctx.moveTo(48 * k, 0);
  ctx.bezierCurveTo(9 * k, 0, 0, 9 * k, 0, 48 * k);
  ctx.bezierCurveTo(0, 87 * k, 9 * k, 96 * k, 48 * k, 96 * k);
  ctx.bezierCurveTo(87 * k, 96 * k, 96 * k, 87 * k, 96 * k, 48 * k);
  ctx.bezierCurveTo(96 * k, 9 * k, 87 * k, 0, 48 * k, 0);
  ctx.closePath();
}

/** Crop an uploaded picture to the squircle: drag to move, slider / ± to zoom; exports a 512×512 PNG. */
export function Cropper({
  src,
  onDone,
  onCancel,
}: {
  src: string | null;
  onDone: (png: string) => void;
  onCancel: () => void;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [img, setImg] = useState<HTMLImageElement | null>(null);
  const [zoom, setZoom] = useState(1);
  const [off, setOff] = useState({ x: 0, y: 0 });
  const drag = useRef<{ x: number; y: number; ox: number; oy: number } | null>(
    null,
  );
  useEffect(() => {
    setImg(null);
    setZoom(1);
    setOff({ x: 0, y: 0 });
    if (!src) return;
    const i = new Image();
    i.onload = () => setImg(i);
    i.src = src;
  }, [src]);
  const draw = useCallback(
    (c: HTMLCanvasElement, size: number, mask: boolean) => {
      const ctx = c.getContext("2d");
      if (!ctx || !img) return;
      ctx.clearRect(0, 0, size, size);
      ctx.save();
      squircle(ctx, size);
      ctx.clip();
      const cover = Math.max(size / img.width, size / img.height) * zoom;
      const w = img.width * cover;
      const h = img.height * cover;
      ctx.drawImage(
        img,
        (size - w) / 2 + off.x * (size / 320),
        (size - h) / 2 + off.y * (size / 320),
        w,
        h,
      );
      ctx.restore();
      if (mask) {
        ctx.save();
        squircle(ctx, size);
        ctx.lineWidth = size / 48;
        ctx.strokeStyle = "rgba(7,9,11,0.9)";
        ctx.stroke();
        ctx.restore();
      }
    },
    [img, zoom, off],
  );
  useEffect(() => {
    if (canvas.current) draw(canvas.current, 320, true);
  }, [draw]);
  useInitialFocus(src ? "CROP-done" : null, [src]);
  return (
    <Modal
      open={!!src}
      onClose={onCancel}
      title="Fit your picture"
      focusKey="CROP"
      className="crop-modal"
    >
      {!img && <Spinner />}
      <canvas
        ref={canvas}
        width={320}
        height={320}
        className="crop-canvas"
        data-testid="crop-canvas"
        onPointerDown={(e) => {
          (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
          drag.current = { x: e.clientX, y: e.clientY, ox: off.x, oy: off.y };
        }}
        onPointerMove={(e) => {
          if (!drag.current) return;
          setOff({
            x: drag.current.ox + e.clientX - drag.current.x,
            y: drag.current.oy + e.clientY - drag.current.y,
          });
        }}
        onPointerUp={() => (drag.current = null)}
      />
      <div className="crop-tools">
        <Focusable
          className="btn btn-icon"
          onEnter={() => setZoom((z) => Math.max(1, z - 0.15))}
          label="Zoom out"
        >
          −
        </Focusable>
        <input
          type="range"
          min={1}
          max={3}
          step={0.01}
          value={zoom}
          onChange={(e) => setZoom(Number(e.target.value))}
          aria-label="Zoom"
        />
        <Focusable
          className="btn btn-icon"
          onEnter={() => setZoom((z) => Math.min(3, z + 0.15))}
          label="Zoom in"
        >
          +
        </Focusable>
      </div>
      <FocusSection focusKey="CROP-ACT" className="modal-actions" row>
        <Focusable className="btn btn-pill" onEnter={onCancel} focusKey="CROP-cancel">
          Cancel
        </Focusable>
        <Focusable
          className="btn btn-pill btn-primary"
          focusKey="CROP-done"
          testId="crop-done"
          disabled={!img}
          onEnter={() => {
            const c = document.createElement("canvas");
            c.width = c.height = 512;
            draw(c, 512, false);
            onDone(c.toDataURL("image/png"));
          }}
        >
          Use picture
        </Focusable>
      </FocusSection>
    </Modal>
  );
}

function Chips<T extends string | number | null>({
  label,
  value,
  opts,
  onPick,
  k,
}: {
  label: string;
  value: T;
  opts: { v: T; label: string }[];
  onPick: (v: T) => void;
  k: string;
}) {
  return (
    <div className="field">
      <span className="field-label">{label}</span>
      <FocusSection focusKey={k} className="chips" row>
        {opts.map((o) => (
          <Focusable
            key={String(o.v)}
            focusKey={`${k}-${String(o.v)}`}
            className={`chip${o.v === value ? " on" : ""}`}
            selected={o.v === value}
            onEnter={() => onPick(o.v)}
            testId={`${k.toLowerCase()}-${String(o.v)}`}
          >
            {o.label}
          </Focusable>
        ))}
      </FocusSection>
    </div>
  );
}

function download(name: string, data: unknown) {
  try {
    const url = URL.createObjectURL(
      new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }),
    );
    const a = document.createElement("a");
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
  } catch {
    /* previews without downloads: the export is still returned to the caller */
  }
}

// ---------- add / edit a profile ----------
const DEFAULT_EDITOR_LIMITS: ProfileLimits = {
  maxStreams: 2,
  remoteMbps: 8,
  movieQuota: undefined,
  tvQuota: undefined,
  quotaDays: 7,
};
const LIMIT_KEYS = ["maxStreams", "remoteMbps", "movieQuota", "tvQuota", "quotaDays"] as const;
const sameLimits = (a: ProfileLimits, b: ProfileLimits) =>
  LIMIT_KEYS.every((k) => (a[k] ?? null) === (b[k] ?? null));

export function ProfileEditorPage() {
  const { id } = useParams();
  const { source, toast, profile: me, bump, setProfile: setMe } = useApp();
  const nav = useNavigate();
  const { run, prompt } = useAdminCall();
  const editing = !!id;
  const { data: list, error } = useData(
    () => run(() => source.adminProfiles()),
    [],
  );
  const existing = useMemo(() => list?.find((p) => p.id === id), [list, id]);
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState(() => randomAvatarId());
  const [image, setImage] = useState<string | null>(null);
  const [kids, setKids] = useState<string | null>(null);
  const [limits, setLimits] = useState<ProfileLimits>(DEFAULT_EDITOR_LIMITS);
  const [confirmDel, setConfirmDel] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!existing) return;
    setName(existing.name);
    setAvatar(resolveAvatarId(existing.avatar, existing.name));
    setKids(existing.isKids ? (existing.maxCert ?? "PG") : null);
    setLimits({ ...limits, ...existing.limits });
    setImage(existing.image?.kind === "url" ? existing.image.url : null);
  }, [existing]); // eslint-disable-line react-hooks/exhaustive-deps
  useInitialFocus(
    list
      ? editing
        ? "PE-save"
        : isTvLayout()
          ? "NAME-K-A"
          : `AV-${avatar}`
      : null,
    [!!list],
  );
  useBackHandler(() => nav(-1));
  // the two-factor prompt must render while the list is still loading: that is exactly when it is asked for
  if (error) return <><ErrorNote error={error} />{prompt}</>;
  if (!list) return <><Spinner />{prompt}</>;
  if (editing && !existing)
    return <ErrorNote error={new Error("Unknown profile")} />;
  const save = async () => {
    setBusy(true);
    setErr("");
    try {
      let saved: AdminProfile;
      const wasUpload = !!image && image.startsWith("data:");
      const warnings: string[] = [];
      if (editing) {
        // round 11: only what changed is sent — an unchanged avatar never replaces the uploaded photo, and the Jellyfin
        // user image is written once (the new photo, or the new avatar's tile, or the tile when the photo is removed)
        const ex = existing!;
        const patch: ProfilePatch = {};
        if (name.trim() !== ex.name) patch.name = name;
        if (!wasUpload && avatar !== resolveAvatarId(ex.avatar, ex.name)) patch.avatar = avatar;
        if (!ex.isAdmin) {
          const exKids = ex.isKids ? (ex.maxCert ?? "PG") : null;
          if (kids !== exKids) patch.kidsMax = kids;
          if (!sameLimits(limits, { ...DEFAULT_EDITOR_LIMITS, ...ex.limits })) patch.limits = limits;
        }
        saved = Object.keys(patch).length ? await run(() => source.updateProfile(id!, patch)) : ex;
        if (saved.warning) warnings.push(saved.warning);
        if (wasUpload) saved = { ...saved, ...(await run(() => source.setProfileImage(saved.id, image))) };
        else if (!image && ex.image && !patch.avatar) {
          const r: Profile & { warning?: string } = await run(() => source.setProfileImage(saved.id, null));
          if (r.warning) warnings.push(r.warning);
        }
        if (patch.avatar) rememberAvatar(avatar);
      } else {
        const input: NewProfileInput = {
          name,
          avatar,
          kidsMax: kids,
          limits,
        };
        saved = await run(() => source.createProfile(input));
        if (saved.warning) warnings.push(saved.warning);
        if (wasUpload) await run(() => source.setProfileImage(saved.id, image));
        rememberAvatar(avatar);
      }
      // the signed-in profile was edited: the corner badge, sidebar and everything else update now (round 9)
      if (saved.id === me?.id) setMe(source.currentProfile());
      toast(
        editing ? `Saved ${saved.name}` : `${saved.name} can now sign in`,
        "ok",
      );
      for (const w of warnings) toast(w, "err");
      bump();
      nav(-1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    setBusy(true);
    try {
      const exp: LedgerExportFile = await run(() => source.deleteProfile(id!));
      download(
        `evsiu-progress-${(existing?.name ?? "profile").replace(/[^\w-]/g, "_")}.json`,
        exp,
      );
      toast(
        `Deleted ${existing?.name} — their watch history was downloaded`,
        "info",
      );
      bump();
      nav("/profiles/manage", { replace: true });
    } catch (e) {
      setErr((e as Error).message);
      setConfirmDel(false);
    } finally {
      setBusy(false);
    }
  };
  const preview = {
    name: name || "New profile",
    avatar,
    image: image ? ({ kind: "url", url: image } as const) : undefined,
  };
  return (
    <div className="page profile-editor" data-testid="profile-editor">
      <aside className="pe-preview">
        <ProfileAvatar p={preview} className="pe-avatar" />
        <h1 className="pe-name">
          {name || (editing ? existing!.name : "New profile")}
        </h1>
        <p className="muted">
          {kids
            ? `Kids · up to ${kids}`
            : existing?.isAdmin
              ? "Admin"
              : "Everything on your NAS and more"}
        </p>
        {!editing && (
          <p className="small muted">
            Creates a Jellyfin user with access to the libraries, and a matching
            Seerr user for requests.
          </p>
        )}
      </aside>
      <div className="pe-form">
        <section className="pe-section">
          <h2 className="row-title">Name</h2>
          <NameField value={name} onChange={setName} autoFocus={false} />
        </section>
        <section className="pe-section">
          <h2 className="row-title">Picture</h2>
          <AvatarPicker
            value={avatar}
            onPick={setAvatar}
            image={image}
            onImage={setImage}
          />
        </section>
        {!existing?.isAdmin && (
          <section className="pe-section">
            <h2 className="row-title">Kids profile</h2>
            <Chips
              k="PE-KIDS"
              label="Allowed up to"
              value={kids}
              onPick={setKids}
              opts={[
                { v: null, label: "Not a kids profile" },
                ...KIDS_LIMITS.map((c) => ({ v: c, label: c })),
              ]}
            />
          </section>
        )}
        {!existing?.isAdmin && (
          <section className="pe-section">
            <h2 className="row-title">Limits</h2>
            <Chips
              k="PE-STREAMS"
              label="Screens at once"
              value={limits.maxStreams ?? 2}
              onPick={(v) => setLimits({ ...limits, maxStreams: v })}
              opts={[1, 2, 3, 4].map((v) => ({ v, label: String(v) }))}
            />
            <Chips
              k="PE-REMOTE"
              label="Away from home (the upload is 18 Mbps for everyone)"
              value={limits.remoteMbps ?? 8}
              onPick={(v) => setLimits({ ...limits, remoteMbps: v })}
              opts={[4, 6, 8, 12].map((v) => ({ v, label: `${v} Mbps` }))}
            />
            <Chips
              k="PE-MOVIES"
              label="Movie requests per week"
              value={limits.movieQuota ?? null}
              onPick={(v) =>
                setLimits({ ...limits, movieQuota: v ?? undefined })
              }
              opts={[
                { v: null, label: "No limit" },
                ...[3, 5, 10].map((v) => ({ v, label: String(v) })),
              ]}
            />
            <Chips
              k="PE-TV"
              label="Season requests per week"
              value={limits.tvQuota ?? null}
              onPick={(v) => setLimits({ ...limits, tvQuota: v ?? undefined })}
              opts={[
                { v: null, label: "No limit" },
                ...[2, 5].map((v) => ({ v, label: String(v) })),
              ]}
            />
          </section>
        )}
        {err && (
          <p className="warn" role="alert" data-testid="pe-error">
            {err}
          </p>
        )}
        <FocusSection focusKey="PE-ACT" className="pe-actions" row>
          <Focusable
            focusKey="PE-save"
            className="btn btn-pill btn-primary"
            onEnter={save}
            disabled={busy || !name.trim()}
            testId="pe-save"
          >
            {busy ? "Saving…" : editing ? "Save" : "Add profile"}
          </Focusable>
          <Focusable className="btn btn-pill" onEnter={() => nav(-1)} focusKey="NP-cancel">
            Cancel
          </Focusable>
          {editing && !existing!.isAdmin && existing!.id !== me?.id && (
            <Focusable
              className="btn btn-pill btn-danger"
              onEnter={() => setConfirmDel(true)}
              testId="pe-delete"
            >
              <Icon name="trash" size={16} /> Delete profile
            </Focusable>
          )}
        </FocusSection>
      </div>
      <Modal
        open={confirmDel}
        onClose={() => setConfirmDel(false)}
        title={`Delete ${existing?.name ?? ""}?`}
        focusKey="DEL"
      >
        <p className="muted">
          Their watch history (the progress ledger) is downloaded first and kept
          with the nightly backups. Their requests stay in Seerr’s history.
        </p>
        <FocusSection focusKey="DEL-ACT" className="modal-actions" row>
          <Focusable
            className="btn btn-pill"
            onEnter={() => setConfirmDel(false)}
          >
            Keep
          </Focusable>
          <Focusable
            className="btn btn-pill btn-danger"
            onEnter={remove}
            testId="pe-delete-confirm"
          >
            Delete
          </Focusable>
        </FocusSection>
      </Modal>
      {prompt}
    </div>
  );
}

// ---------- manage profiles ----------
export function ManageProfilesPage() {
  const { source, version } = useApp();
  const nav = useNavigate();
  const { run, prompt } = useAdminCall();
  const { data, error, reload } = useData(
    () => run(() => source.adminProfiles()),
    [version],
  );
  useInitialFocus(data ? `MP-${data[0]?.id}` : null, [!!data]);
  useBackHandler(() => nav("/profiles"));
  return (
    <div className="profiles-page manage" data-testid="manage-profiles">
      <h1 className="profiles-title">Manage profiles</h1>
      {error && <ErrorNote error={error} retry={reload} />}
      {!data && !error && <Spinner />}
      {data && (
        <FocusSection focusKey="MANAGE" className="profiles-grid">
          {data.map((p) => (
            <Focusable
              key={p.id}
              focusKey={`MP-${p.id}`}
              className="profile editing"
              onEnter={() => nav(`/profiles/edit/${encodeURIComponent(p.id)}`)}
              label={`Edit ${p.name}`}
              testId={`manage-${p.name.toLowerCase()}`}
            >
              <span className="profile-avatar">
                <ProfileAvatar p={p} />
                <span className="edit-badge" aria-hidden="true">
                  ✎
                </span>
              </span>
              <span className="profile-name">{p.name}</span>
              <span className="profile-tag">
                {p.isAdmin
                  ? "Admin"
                  : p.isKids
                    ? `Kids · ${p.maxCert}`
                    : `${p.limits.maxStreams ?? "∞"} screen${p.limits.maxStreams === 1 ? "" : "s"}`}
              </span>
            </Focusable>
          ))}
          <Focusable
            className="profile add"
            onEnter={() => nav("/profiles/new")}
            label="Add profile"
            testId="manage-add"
          >
            <span className="profile-avatar add-tile">
              <Icon name="plus" size={44} />
            </span>
            <span className="profile-name">Add profile</span>
          </Focusable>
        </FocusSection>
      )}
      <FocusSection focusKey="MANAGE-DONE" className="profiles-foot" row>
        <Focusable
          className="btn btn-pill"
          onEnter={() => nav("/profiles")}
          testId="manage-done"
        >
          Done
        </Focusable>
      </FocusSection>
      {prompt}
    </div>
  );
}

// ---------- invite onboarding (no profile needed) ----------
export function InvitePage() {
  const { code: param } = useParams();
  const { source, setProfile, bump, toast } = useApp();
  const nav = useNavigate();
  const [code, setCode] = useState(param ?? "");
  const [info, setInfo] = useState<InvitePublic | null>(null);
  const [step, setStep] = useState<
    "code" | "name" | "picture" | "done"
  >(param ? "name" : "code");
  const [name, setName] = useState("");
  const [avatar, setAvatar] = useState(() => randomAvatarId());
  const [err, setErr] = useState("");
  const [busy, setBusy] = useState(false);
  const [created, setCreated] = useState<Profile | null>(null);
  const check = useCallback(
    async (c: string) => {
      setErr("");
      try {
        const i = await source.inviteInfo(c.trim());
        setInfo(i);
        if (i.valid) setStep("name");
        else setStep("code");
      } catch (e) {
        setErr((e as Error).message);
      }
    },
    [source],
  );
  useEffect(() => {
    if (param) void check(param);
  }, [param, check]);
  useInitialFocus(
    step === "name"
      ? isTvLayout()
        ? "INV-K-A"
        : null
      : step === "picture"
        ? `INVAV-${avatar}`
        : step === "done"
          ? "INV-start"
          : "INV-check",
    [step],
  );
  const create = async () => {
    setBusy(true);
    setErr("");
    try {
      const p = await source.redeemInvite(code, {
        name: name.trim(),
        avatar,
      });
      setCreated(p);
      setStep("done");
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const steps = ["name", "picture"] as const;
  return (
    <div className="invite-page" data-testid="invite-page">
      <div className="invite-card glass glass-dark">
        <div className="profiles-brand">
          <span className="brand-seal" aria-hidden="true" />
          <span className="brand-word">media</span>
        </div>
        {step === "code" && (
          <>
            <h1 className="invite-title">
              {info && !info.valid
                ? "This invite can’t be used"
                : "You’re invited"}
            </h1>
            <p className="muted center" data-testid="invite-reason">
              {info && !info.valid
                ? info.reason
                : "Enter the code from your invite (it looks like ABCD-EFGH-JKLM)."}
            </p>
            <input
              className="code-input wide mono"
              value={code}
              onChange={(e) => setCode(e.target.value.toUpperCase())}
              placeholder="XXXX-XXXX-XXXX"
              aria-label="Invite code"
              data-testid="invite-code"
              autoComplete="off"
              spellCheck={false}
            />
            <FocusSection focusKey="INV-CODE" className="modal-actions" row>
              <Focusable
                focusKey="INV-check"
                className="btn btn-pill btn-primary"
                onEnter={() => check(code)}
                disabled={code.replace(/[^A-Z0-9]/gi, "").length < 12}
                testId="invite-check"
              >
                Continue
              </Focusable>
            </FocusSection>
          </>
        )}
        {step !== "code" && step !== "done" && (
          <>
            <h1 className="invite-title">
              Welcome to {info?.serverName ?? "evsiu"}
            </h1>
            <p className="muted center">
              {info?.label ? `Invite: ${info.label}. ` : ""}Make a profile of
              your own — your own Up Next, My List and recommendations.
            </p>
            <ol className="invite-steps" aria-label="Steps">
              {steps.map((s, i) => (
                <li
                  key={s}
                  className={
                    s === step
                      ? "on"
                      : steps.indexOf(step as (typeof steps)[number]) > i
                        ? "done"
                        : ""
                  }
                >
                  <span className="ring" aria-hidden="true" />
                  {["Your name", "A picture"][i]}
                </li>
              ))}
            </ol>
          </>
        )}
        {step === "name" && (
          <section className="invite-step">
            <NameField id="INV" value={name} onChange={setName} autoFocus />
            <FocusSection focusKey="INV-NEXT1" className="modal-actions" row>
              <Focusable
                className="btn btn-pill btn-primary"
                onEnter={() => setStep("picture")}
                disabled={!name.trim()}
                testId="invite-next"
              >
                Next
              </Focusable>
            </FocusSection>
          </section>
        )}
        {step === "picture" && (
          <section className="invite-step">
            <AvatarPicker
              value={avatar}
              onPick={setAvatar}
              focusPrefix="INVAV"
            />
            <FocusSection focusKey="INV-NEXT2" className="modal-actions" row>
              <Focusable
                className="btn btn-pill"
                onEnter={() => setStep("name")}
              >
                Back
              </Focusable>
              <Focusable
                className="btn btn-pill btn-primary"
                onEnter={() => void create()}
                disabled={busy}
                testId="invite-next"
              >
                {busy ? "Creating…" : "Create profile"}
              </Focusable>
            </FocusSection>
          </section>
        )}
        {step === "done" && created && (
          <section className="invite-step center" data-testid="invite-done">
            <ProfileAvatar p={created} className="invite-avatar" />
            <h1 className="invite-title">Hello, {created.name}</h1>
            <p className="muted">
              Your profile is ready. Away from
              home, watch through Tailscale — the invite email explains how.
            </p>
            <FocusSection focusKey="INV-DONE" className="modal-actions" row>
              <Focusable
                focusKey="INV-start"
                className="btn btn-pill btn-primary"
                testId="invite-start"
                onEnter={async () => {
                  try {
                    const p = await source.login(created.id);
                    setProfile(p);
                    bump();
                    nav("/", { replace: true });
                  } catch (e) {
                    // the profile exists; signing in from here failed — say why, then pick it on Who's watching
                    toast(
                      `Your profile is ready, but signing in didn’t work (${(e as Error).message || "try again"}). Choose ${created.name} to start.`,
                      "err",
                    );
                    nav("/profiles", { replace: true });
                  }
                }}
              >
                Start watching
              </Focusable>
            </FocusSection>
          </section>
        )}
        {err && (
          <p className="pin-error" role="alert" data-testid="invite-error">
            {err}
          </p>
        )}
      </div>
    </div>
  );
}

// ---------- Settings sections ----------
export function SharingSection() {
  const { source, profile, version, toast } = useApp();
  const nav = useNavigate();
  const { run, prompt } = useAdminCall();
  const admin = !!profile?.isAdmin;
  const { data: profiles } = useData(
    () =>
      admin
        ? run(() => source.adminProfiles())
        : Promise.resolve([] as AdminProfile[]),
    [version, admin],
  );
  const [invites, setInvites] = useState<Invite[] | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);
  const [made, setMade] = useState<CreatedInvite | null>(null);
  const [opts, setOpts] = useState<{
    label: string;
    hours: number;
    maxUses: number;
    kidsMax: string | null;
  }>({ label: "", hours: 72, maxUses: 1, kidsMax: null });
  const [err, setErr] = useState("");
  const loadInvites = useCallback(() => {
    if (admin)
      void run(() => source.listInvites())
        .then(setInvites)
        .catch((e: Error) => {
          // not "no invites": the list couldn't be read
          setInvites([]);
          toast(`Couldn’t load your invites — ${e.message || "try again"}`, "err");
        });
  }, [admin, run, source, toast]);
  useEffect(loadInvites, [loadInvites]);
  if (!admin) return null;
  return (
    <section
      className="settings-section sharing"
      id="sharing"
      data-testid="sharing-section"
    >
      <h2 className="row-title">Profiles &amp; sharing</h2>
      <p className="muted">
        Everyone gets their own profile: their own Up Next, My List,
        recommendations and watch history. Friends and family elsewhere join
        with an invite link and watch through Tailscale.
      </p>
      <FocusSection focusKey="SHARE-P" className="share-profiles" row>
        {(profiles ?? []).map((p) => (
          <Focusable
            key={p.id}
            className="share-profile"
            onEnter={() => nav(`/profiles/edit/${encodeURIComponent(p.id)}`)}
            label={`Edit ${p.name}`}
          >
            <ProfileAvatar p={p} />
            <span>{p.name}</span>
          </Focusable>
        ))}
        <Focusable
          className="share-profile add"
          onEnter={() => nav("/profiles/new")}
          testId="settings-add-profile"
        >
          <span className="avatar-tile add-tile">
            <Icon name="plus" size={26} />
          </span>
          <span>Add profile</span>
        </Focusable>
        <Focusable
          className="btn btn-pill"
          onEnter={() => (setMade(null), setErr(""), setInviteOpen(true))}
          testId="invite-open"
        >
          <Icon name="share" size={16} /> Invite someone
        </Focusable>
      </FocusSection>
      {invites && invites.length > 0 && (
        <ul className="invite-list" data-testid="invite-list">
          {invites.slice(0, 8).map((i) => (
            <li key={i.id} className={i.active ? "active" : ""}>
              <span className="mono">{i.label ?? "Invite"}</span>
              <span className="muted">
                {i.revoked
                  ? "withdrawn"
                  : i.uses >= i.maxUses
                    ? "used"
                    : Date.parse(i.expiresAt) < Date.now()
                      ? "expired"
                      : `${i.maxUses - i.uses} use${i.maxUses - i.uses === 1 ? "" : "s"} left · until ${new Date(i.expiresAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
              </span>
              {i.active && (
                <button
                  className="link"
                  onClick={() =>
                    void run(() => source.revokeInvite(i.id))
                      .then(() => {
                        toast("Invite withdrawn", "info");
                        loadInvites();
                      })
                      .catch((e: Error) =>
                        toast(`Couldn’t withdraw the invite — ${e.message || "try again"}`, "err"),
                      )
                  }
                >
                  Withdraw
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      <Modal
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        title={made ? "Send this invite" : "Invite someone"}
        focusKey="INVITE"
        className="invite-modal"
      >
        {!made ? (
          <>
            <input
              className="name-input"
              value={opts.label}
              onChange={(e) => setOpts({ ...opts, label: e.target.value })}
              placeholder="Who is it for? (optional)"
              aria-label="Label"
              data-testid="invite-label"
            />
            <Chips
              k="INV-H"
              label="Valid for"
              value={opts.hours}
              onPick={(v) => setOpts({ ...opts, hours: v })}
              opts={[
                { v: 24, label: "1 day" },
                { v: 72, label: "3 days" },
                { v: 168, label: "7 days" },
              ]}
            />
            <Chips
              k="INV-U"
              label="Can be used"
              value={opts.maxUses}
              onPick={(v) => setOpts({ ...opts, maxUses: v })}
              opts={[
                { v: 1, label: "Once" },
                { v: 3, label: "3 times" },
                { v: 5, label: "5 times" },
              ]}
            />
            <Chips
              k="INV-K"
              label="Kids profiles"
              value={opts.kidsMax}
              onPick={(v) => setOpts({ ...opts, kidsMax: v })}
              opts={[
                { v: null, label: "No" },
                { v: "PG", label: "Up to PG" },
                { v: "TV-Y7", label: "Up to TV-Y7" },
              ]}
            />
            {err && <p className="warn">{err}</p>}
            <FocusSection focusKey="INV-ACT" className="modal-actions" row>
              <Focusable
                className="btn btn-pill btn-primary"
                testId="invite-create"
                onEnter={async () => {
                  setErr("");
                  try {
                    setMade(
                      await run(() =>
                        source.createInvite({
                          label: opts.label || undefined,
                          hours: opts.hours,
                          maxUses: opts.maxUses,
                          kidsMax: opts.kidsMax,
                        }),
                      ),
                    );
                    loadInvites();
                  } catch (e) {
                    setErr((e as Error).message);
                  }
                }}
              >
                Create invite
              </Focusable>
            </FocusSection>
          </>
        ) : (
          <div className="invite-made" data-testid="invite-made">
            {made.qrSvg && (
              <div
                className="qr"
                dangerouslySetInnerHTML={{ __html: made.qrSvg }}
              />
            )}
            <p className="invite-code mono" data-testid="invite-code-shown">
              {made.code}
            </p>
            <p className="invite-url mono small" data-testid="invite-url">
              {made.url}
            </p>
            <p className="muted small">
              Shown once. Valid until{" "}
              {new Date(made.invite.expiresAt).toLocaleString("en-US", {
                weekday: "short",
                month: "short",
                day: "numeric",
                hour: "numeric",
                minute: "2-digit",
              })}{" "}
              ·{" "}
              {made.invite.maxUses === 1
                ? "one profile"
                : `${made.invite.maxUses} profiles`}
              .
            </p>
            <FocusSection focusKey="INV-COPY" className="modal-actions" row>
              <Focusable
                className="btn btn-pill"
                testId="invite-copy"
                onEnter={async () => {
                  // confirm the copy; a browser without clipboard access (http://IP, TV) says where the link is
                  try {
                    if (!navigator.clipboard) throw new Error("no clipboard");
                    await navigator.clipboard.writeText(made.url);
                    toast("Invite link copied", "ok");
                  } catch {
                    toast("Couldn’t copy here — the link is shown above (or scan the QR code)", "info");
                  }
                }}
              >
                Copy link
              </Focusable>
              <Focusable
                className="btn btn-pill btn-primary"
                onEnter={() => setInviteOpen(false)}
                testId="invite-close"
              >
                Done
              </Focusable>
            </FocusSection>
          </div>
        )}
      </Modal>
      {prompt}
    </section>
  );
}

export function SecuritySection() {
  const { source, profile } = useApp();
  const [st, setSt] = useState<TwoFactorStatus | null>(null);
  const [setup, setSetup] = useState<TwoFactorSetup | null>(null);
  const [mode, setMode] = useState<"enrol" | "disable" | null>(null);
  const [audit, setAudit] = useState<AuditEntry[] | null>(null);
  const [err, setErr] = useState("");
  const { run, prompt } = useAdminCall();
  useEffect(() => {
    void source
      .twoFactorStatus()
      .then(setSt)
      .catch((e: Error) => {
        setSt(null);
        setErr(`Couldn’t read the two-factor status — ${e.message || "try again"}`);
      });
  }, [source]);
  if (!profile?.isAdmin) return null;
  return (
    <section
      className="settings-section security"
      id="security"
      data-testid="security-section"
    >
      <h2 className="row-title">Security</h2>
      <FocusSection focusKey="SEC" className="settings-list">
        <Focusable
          className="setting"
          testId="2fa-toggle"
          onEnter={async () => {
            setErr("");
            try {
              if (st?.enrolled) return setMode("disable");
              setSetup(await source.startTwoFactor());
              setMode("enrol");
            } catch (e) {
              setErr((e as Error).message);
            }
          }}
        >
          <span>Two-factor authentication (admin)</span>
          <span className="setting-val" data-testid="2fa-state">
            {st?.enrolled ? "On" : "Off"} <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
        <Focusable
          className="setting"
          testId="audit-open"
          onEnter={() =>
            void run(() => source.auditLog())
              .then(setAudit)
              .catch((e) => setErr((e as Error).message))
          }
        >
          <span>Activity log</span>
          <span className="setting-val">
            Profiles, invites, sign-ins <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
      </FocusSection>
      {err && <p className="warn">{err}</p>}
      {setup && mode === "enrol" && (
        <div className="totp-setup" data-testid="totp-setup">
          {setup.qrSvg ? (
            <div
              className="qr"
              dangerouslySetInnerHTML={{ __html: setup.qrSvg }}
            />
          ) : null}
          <div>
            <p>
              Scan with an authenticator app (or type the key), then enter the
              6-digit code.
            </p>
            <p className="mono small secret" data-testid="totp-secret">
              {setup.secret.replace(/(.{4})/g, "$1 ").trim()}
            </p>
          </div>
        </div>
      )}
      <CodePrompt
        open={mode !== null}
        title={
          mode === "disable" ? "Turn off two-factor" : "Confirm two-factor"
        }
        note={
          source.mode === "mock"
            ? "Demo code: 246810"
            : mode === "disable"
              ? "Enter a current code to turn it off."
              : "Enter the code your app shows now."
        }
        onCancel={() => (setMode(null), setSetup(null))}
        onCode={async (c) => {
          const s =
            mode === "disable"
              ? await source.disableTwoFactor(c)
              : await source.confirmTwoFactor(c);
          setSt(s);
          setMode(null);
          setSetup(null);
        }}
      />
      {audit && (
        <table className="audit" data-testid="audit-log">
          <tbody>
            {audit.slice(0, 40).map((a) => (
              <tr key={a.id} className={a.ok ? "" : "fail"}>
                <td className="mono small">
                  {new Date(a.at).toLocaleString("en-US", {
                    month: "short",
                    day: "numeric",
                    hour: "numeric",
                    minute: "2-digit",
                  })}
                </td>
                <td>
                  {a.actorName ??
                    (a.actor?.startsWith("invite:") ? "Invitee" : "—")}
                </td>
                <td className="mono small">{a.action}</td>
                <td className="mono small muted">{a.ip ?? ""}</td>
                <td>{a.ok ? "" : "failed"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {prompt}
    </section>
  );
}

export function HistorySection() {
  const { source, profile, toast, bump } = useApp();
  const { run, prompt } = useAdminCall();
  const fileRef = useRef<HTMLInputElement>(null);
  const [prot, setProt] = useState<ProtectedTitleView[] | null>(null);
  return (
    <section
      className="settings-section history"
      id="history"
      data-testid="history-section"
    >
      <h2 className="row-title">Watch history</h2>
      <p className="muted">
        Where you are in every film and episode is kept by evsiu Media itself
        (by TMDB / TVDB id), so it survives a title being removed from the NAS
        and requested again — and it’s written back to Jellyfin for its own
        apps.
      </p>
      <FocusSection focusKey="HIST" className="settings-list">
        <Focusable
          className="setting"
          testId="history-export"
          onEnter={async () => {
            let exp: LedgerExportFile;
            try {
              exp = await source.exportProgress();
            } catch (e) {
              return toast(`Couldn’t export the watch history — ${(e as Error).message || "try again"}`, "err");
            }
            download(
              `evsiu-progress-${(profile?.name ?? "me").replace(/[^\w-]/g, "_")}.json`,
              exp,
            );
            toast(`Exported ${exp.rows.length} titles`, "ok");
          }}
        >
          <span>Export my watch history</span>
          <span className="setting-val">
            JSON <Icon name="download" size={16} />
          </span>
        </Focusable>
        <Focusable
          className="setting"
          testId="history-import"
          onEnter={() => fileRef.current?.click()}
        >
          <span>Import a watch history</span>
          <span className="setting-val">
            Merge <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
        {profile?.isAdmin && (
          <Focusable
            className="setting"
            testId="protected-open"
            onEnter={() =>
              void run(() => source.protectedTitles())
                .then(setProt)
                .catch((e: Error) =>
                  toast(`Couldn’t load the protected list — ${e.message || "try again"}`, "err"),
                )
            }
          >
            <span>Kept while someone is watching</span>
            <span className="setting-val">
              Maintainerr <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
      </FocusSection>
      <input
        ref={fileRef}
        type="file"
        accept="application/json"
        hidden
        data-testid="history-file"
        onChange={async (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          try {
            const r = await source.importProgress(JSON.parse(await f.text()));
            toast(`Merged ${r.applied} entries`, "ok");
            bump();
          } catch (err) {
            toast((err as Error).message, "err");
          }
          e.target.value = "";
        }}
      />
      {prot && (
        <ul className="protected-list" data-testid="protected-list">
          {prot.length === 0 && (
            <li className="muted">Nothing is protected right now.</li>
          )}
          {prot.map((p) => (
            <li key={p.title + p.kind}>
              <span className="pt-title">{p.title}</span>
              <span className="muted small">
                {p.viewers
                  .map(
                    (v) =>
                      `${v.name}: ${v.state}${v.place ? ` (${v.place})` : ""}`,
                  )
                  .join(" · ")}
                {p.keepEpisodes.length
                  ? ` · keeps ${p.keepEpisodes.map((e) => `S${e.season}E${e.episode}`).join(", ")}`
                  : ""}
              </span>
              <span className="mono small muted">
                until{" "}
                {new Date(p.protectedUntil).toLocaleDateString("en-US", {
                  month: "short",
                  day: "numeric",
                })}
              </span>
            </li>
          ))}
        </ul>
      )}
      {prompt}
    </section>
  );
}

// ---------- round 11: change your own picture (Settings → Profile → Change picture) ----------
/**
 * Every profile, for itself — no admin needed (PATCH /api/profiles/me, POST /api/profiles/:id/image). Pick an avatar or
 * upload / remove a photo, then Save: only what changed is sent, and the new picture shows at once in the sidebar, the
 * top bar and Who's watching (and on this profile's other devices within a minute).
 */
export function ChangePicturePage() {
  const { source, toast, profile: me, setProfile: setMe, bump } = useApp();
  const nav = useNavigate();
  const startAvatar = me ? resolveAvatarId(me.avatar, me.name) : "";
  const startImage = me?.image?.kind === "url" ? me.image.url : null;
  const [avatar, setAvatar] = useState(startAvatar);
  const [image, setImage] = useState<string | null>(startImage);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  useInitialFocus(me ? `CP-${startAvatar}` : null, [!!me]);
  useBackHandler(() => nav(-1));
  if (!me) return <Spinner />;
  const changed = avatar !== startAvatar || image !== startImage;
  const saveIt = async () => {
    setBusy(true);
    setErr("");
    try {
      const warnings: string[] = [];
      if (image && image !== startImage) {
        // a new photo (cropped data URL): one upload, the avatar id stays as it was
        await source.setProfileImage(me.id, image);
      } else if (avatar !== startAvatar) {
        // a new avatar: its tile replaces any photo (one Jellyfin upload, done by the BFF)
        const r = source.updateMyProfile
          ? await source.updateMyProfile({ avatar })
          : await source.updateProfile(me.id, { avatar });
        if (r.warning) warnings.push(r.warning);
        rememberAvatar(avatar);
      } else if (!image && startImage) {
        const r: Profile & { warning?: string } = await source.setProfileImage(me.id, null);
        if (r.warning) warnings.push(r.warning);
      }
      setMe(source.currentProfile());
      bump();
      toast("Picture updated", "ok");
      for (const w of warnings) toast(w, "err");
      nav(-1);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const preview = {
    name: me.name,
    avatar,
    image: image ? ({ kind: "url", url: image } as const) : undefined,
    avatarVersion: image === startImage ? me.avatarVersion : undefined,
  };
  return (
    <div className="page profile-editor change-picture" data-testid="change-picture-page">
      <aside className="pe-preview">
        <ProfileAvatar p={preview} className="pe-avatar" />
        <h1 className="pe-name">{me.name}</h1>
        <p className="muted">{image ? "Your photo" : (avatarEntry(avatar)?.label ?? "")}</p>
      </aside>
      <div className="pe-form">
        <section className="pe-section">
          <h2 className="row-title">Choose a picture</h2>
          <AvatarPicker value={avatar} onPick={setAvatar} image={image} onImage={setImage} focusPrefix="CP" />
        </section>
        {err && (
          <p className="warn" role="alert" data-testid="cp-error">
            {err}
          </p>
        )}
        <FocusSection focusKey="CP-ACT" className="pe-actions" row>
          <Focusable
            focusKey="CP-save"
            className="btn btn-pill btn-primary"
            onEnter={saveIt}
            disabled={busy || !changed}
            testId="cp-save"
          >
            {busy ? "Saving…" : "Save"}
          </Focusable>
          <Focusable className="btn btn-pill" onEnter={() => nav(-1)} testId="cp-cancel">
            Cancel
          </Focusable>
        </FocusSection>
      </div>
    </div>
  );
}

// zk-manage: the Manage storage panel is its own chunk, loaded when it opens
const ManageStorage = lazy(() => import("./ManageStorage"));

// ---------- ephemeral library: Storage on the NAS (admin) ----------
const fmtBytes = (n: number) =>
  n >= 1e12 ? `${(n / 1e12).toFixed(1)} TB` : n >= 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.max(0, Math.round(n / 1e6))} MB`;

/**
 * What streamed media is on the NAS right now, how big it is, and when each title leaves and why ("Finished by
 * everyone — leaves in 18 h"). "Clean up now" runs the janitor (GET /api/admin/janitor, POST …/run).
 */
export function StorageSection() {
  const { source, profile, toast, bump } = useApp();
  const { run, prompt } = useAdminCall();
  const [st, setSt] = useState<JanitorStatus | null>(null);
  const [err, setErr] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [drop, setDrop] = useState<{ titleId: string; title: string; sizeBytes: number } | null>(null);
  const [clr, setClr] = useState<ClearMediaView | null>(null);
  const [manage, setManage] = useState(false);
  if (!profile?.isAdmin || !source.janitor) return null;
  // "Clear all downloaded media": step 1 is a dry run (counts + a one-time token), step 2 the confirmed clear
  const previewClear = async () => {
    if (!source.clearAllMedia) return;
    setBusy(true);
    try {
      setClr(await run(() => source.clearAllMedia!({ dryRun: true })));
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  const doClear = async () => {
    if (!clr?.confirm || !source.clearAllMedia) return;
    setBusy(true);
    try {
      const r = await run(() => source.clearAllMedia!({ confirm: clr.confirm }));
      setClr(null);
      if (r.held) toast(r.held, "err");
      else toast(r.errors?.length ? r.errors[0]! : `Cleared ${r.done ?? 0} ${r.done === 1 ? "title" : "titles"} · freed ${fmtBytes(r.freedBytes ?? 0)}`, r.errors?.length ? "err" : "ok");
      bump();
      load();
    } catch (e) {
      toast((e as Error).message, "err");
      setClr(null);
    } finally {
      setBusy(false);
    }
  };
  const removeOne = async () => {
    if (!drop || !source.removeFromNas) return;
    setBusy(true);
    try {
      const r = await run(() => source.removeFromNas!(drop.titleId));
      setDrop(null);
      toast(r.errors.length ? r.errors[0]! : `Removed ${r.title} · freed ${fmtBytes(r.freedBytes)}`, r.errors.length ? "err" : "ok");
      bump();
      load();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  const load = () =>
    void run(() => source.janitor!())
      .then((x) => {
        setSt(x);
        setErr("");
      })
      .catch((e: Error) => setErr(`Couldn’t read the NAS storage — ${e.message || "try again"}`));
  const cleanUp = async () => {
    setBusy(true);
    try {
      const r = await run(() => source.runJanitor!());
      setConfirm(false);
      if (r.held) toast(r.held, "err");
      else if (r.mode === "dry") toast(`Dry run: ${r.actions.length} would be removed (JANITOR=dry)`, "ok");
      else toast(r.done ? `Removed ${r.done} · freed ${fmtBytes(r.freedBytes)}` : "Nothing to clean up right now", r.errors.length ? "err" : "ok");
      for (const e of r.errors.slice(0, 2)) toast(e, "err");
      bump();
      load();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  const now = Date.now();
  return (
    <section className="settings-section storage" id="storage" data-testid="storage-section">
      <h2 className="row-title">Storage on the NAS</h2>
      <p className="muted">
        Streamed films and shows don’t stay on the NAS: each one leaves once everyone who started it has finished it
        (after a day), when nobody starts it within a week, or after two weeks without anyone watching. The episode
        someone is on and the next two always stay. Where everyone was is kept, so a title requested again resumes.
      </p>
      <FocusSection focusKey="STORE" className="settings-list">
        <Focusable className="setting" testId="storage-open" onEnter={load}>
          <span>What’s on the NAS</span>
          <span className="setting-val">
            {st ? fmtBytes(st.totalBytes) : "Show"} <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
        {source.manageList && (
          <Focusable className="setting" testId="storage-manage" onEnter={() => setManage(true)}>
            <span>Manage storage</span>
            <span className="setting-val">
              See, sort and delete <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
        {st && (
          <Focusable className="setting" testId="storage-cleanup" onEnter={() => setConfirm(true)}>
            <span>Clean up now</span>
            <span className="setting-val">
              {st.plan.length ? `${st.plan.length} ready to go` : "Nothing due"} <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
        {st && source.clearAllMedia && (
          <Focusable className="setting" testId="storage-clearall" onEnter={() => void (busy ? undefined : previewClear())}>
            <span>Clear all downloaded media</span>
            <span className="setting-val">
              Count first <Icon name="chevronRight" size={16} />
            </span>
          </Focusable>
        )}
      </FocusSection>
      {err && <ErrorNote error={new Error(err)} retry={load} />}
      {st && (
        <>
          <p className="muted small" data-testid="storage-summary">
            {st.onNas.length} {st.onNas.length === 1 ? "title" : "titles"} · {fmtBytes(st.totalBytes)}
            {st.mode !== "on" ? ` · janitor ${st.mode === "dry" ? "in dry-run mode" : "off"}` : st.nextRunAt ? ` · next clean-up ${new Date(st.nextRunAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}` : ""}
            {!st.enabled ? " · Radarr / Sonarr not configured" : ""}
          </p>
          <ul className="protected-list" data-testid="storage-list">
            {st.onNas.length === 0 && <li className="muted">No streamed media on the NAS right now.</li>}
            {st.onNas.map((x) => (
              <li key={`${x.kind}:${x.titleId ?? x.title}`} data-testid="storage-item">
                <span className="pt-title">{x.title}</span>
                <span className="muted small">
                  {x.why} — {x.leavesAt ? `leaves ${leavesPhrase(Date.parse(x.leavesAt), now)}` : "stays for now"}
                </span>
                <span className="mono small muted">{fmtBytes(x.sizeBytes)}</span>
                {x.titleId && source.removeFromNas && (
                  <Focusable className="btn btn-pill btn-sm" label={`Remove ${x.title} from the NAS`} onEnter={() => setDrop({ titleId: x.titleId!, title: x.title, sizeBytes: x.sizeBytes })} testId="storage-remove">
                    Remove
                  </Focusable>
                )}
              </li>
            ))}
          </ul>
        </>
      )}
      {manage && (
        <Suspense fallback={null}>
          <ManageStorage
            onClose={() => setManage(false)}
            onClearAll={() => {
              setManage(false);
              void previewClear();
            }}
          />
        </Suspense>
      )}
      <Modal open={!!drop} onClose={() => setDrop(null)} title={`Remove ${drop?.title ?? ""} from the NAS?`} focusKey="REMOVE-ONE">
        <p className="muted">
          This deletes its files ({drop ? fmtBytes(drop.sizeBytes) : ""}) from the NAS and from Radarr / Sonarr, and it won’t be fetched again until someone requests it. Everyone’s place in it is kept.
        </p>
        <FocusSection focusKey="REMOVE-ONE-ACT" className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setDrop(null)}>
            Keep
          </Focusable>
          <Focusable className="btn btn-pill btn-danger" onEnter={() => void (busy ? undefined : removeOne())} testId="storage-remove-confirm">
            {busy ? "Removing…" : "Remove"}
          </Focusable>
        </FocusSection>
      </Modal>
      <Modal open={!!clr} onClose={() => setClr(null)} title="Clear all downloaded media?" focusKey="CLEAR-ALL">
        {clr && (
          <>
            <p className="muted" data-testid="clearall-summary">
              {clr.movies + clr.series === 0
                ? "Nothing downloaded is on the NAS right now."
                : `${clr.movies} ${clr.movies === 1 ? "film" : "films"} and ${clr.series} ${clr.series === 1 ? "show" : "shows"} (${clr.episodeFiles} episode ${clr.episodeFiles === 1 ? "file" : "files"}) · ${fmtBytes(clr.totalBytes)} will be deleted from the NAS and from Radarr / Sonarr. They stay requestable.`}
            </p>
            <p className="muted small" data-testid="clearall-kept">
              Not touched: {clr.kept.join(" · ")}.
            </p>
            {clr.skipped.length > 0 && (
              <p className="muted small" data-testid="clearall-skipped">
                Left alone: {clr.skipped.slice(0, 5).map((x) => `${x.title} (${x.why})`).join(", ")}
                {clr.skipped.length > 5 ? " …" : ""}
              </p>
            )}
            {!clr.gates.canDelete && (
              <p className="muted small" data-testid="clearall-gates">
                This is switched off on the server. To allow it, set {clr.gates.missing.join(" and ")} and restart.
              </p>
            )}
          </>
        )}
        <FocusSection focusKey="CLEAR-ALL-ACT" className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setClr(null)}>
            Keep
          </Focusable>
          <Focusable className="btn btn-pill btn-danger" onEnter={() => void (busy || !clr?.gates.canDelete || clr.movies + clr.series === 0 ? undefined : doClear())} testId="clearall-confirm">
            {busy ? "Clearing…" : "Clear all"}
          </Focusable>
        </FocusSection>
      </Modal>
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Clean up the NAS now?" focusKey="JANITOR">
        <p className="muted">
          {st?.plan.length
            ? `${st.plan.length} ${st.plan.length === 1 ? "item" : "items"} (${fmtBytes(st.plan.reduce((n, p) => n + p.sizeBytes, 0))}) will be deleted from the NAS: ${st.plan.slice(0, 4).map((p) => p.title).join(", ")}${st.plan.length > 4 ? " …" : ""}. They stay requestable, and everyone’s place is kept.`
            : "Nothing is due right now; this only checks again."}
        </p>
        <FocusSection focusKey="JANITOR-ACT" className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setConfirm(false)}>
            Keep
          </Focusable>
          <Focusable className="btn btn-pill btn-danger" onEnter={() => void (busy ? undefined : cleanUp())} testId="storage-cleanup-confirm">
            {busy ? "Cleaning up…" : "Clean up"}
          </Focusable>
        </FocusSection>
      </Modal>
      {prompt}
    </section>
  );
}

/**
 * "Clear Recently played": empties this profile's Recently played row (it also expires by itself after RECENT_PLAYED_DAYS, 30). Watched marks,
 * resume points and Up Next are not touched. POST /api/recent/clear.
 */
export function RecentlyPlayedSection() {
  const { source, toast, bump } = useApp();
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!source.clearRecentlyPlayed) return null;
  const clear = async () => {
    setBusy(true);
    try {
      await source.clearRecentlyPlayed!();
      setConfirm(false);
      toast("Recently played cleared", "ok");
      bump();
    } catch (e) {
      toast((e as Error).message, "err");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="settings-section" id="recently-played" data-testid="recent-section">
      <h2 className="row-title">Recently played</h2>
      <p className="muted">Titles drop off this row by themselves after 30 days without playing them. Clearing it empties the row now; what you have watched, where you stopped and Up Next are kept.</p>
      <FocusSection focusKey="RECENT" className="settings-list">
        <Focusable className="setting" testId="recent-clear" onEnter={() => setConfirm(true)}>
          <span>Clear Recently played</span>
          <span className="setting-val">
            <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
      </FocusSection>
      <Modal open={confirm} onClose={() => setConfirm(false)} title="Clear Recently played?" focusKey="RECENT-CONFIRM">
        <p className="muted">The row starts empty. Your watched marks, resume points and Up Next stay.</p>
        <FocusSection focusKey="RECENT-ACT" className="modal-actions" row>
          <Focusable className="btn btn-pill" onEnter={() => setConfirm(false)}>
            Keep
          </Focusable>
          <Focusable className="btn btn-pill btn-danger" onEnter={() => void (busy ? undefined : clear())} testId="recent-clear-confirm">
            {busy ? "Clearing…" : "Clear"}
          </Focusable>
        </FocusSection>
      </Modal>
    </section>
  );
}

// ---------- live TV ad-break detector: review of the spans it declared (admin) ----------
const breakWhen = (ms: number) => new Date(ms).toLocaleString("en-US", { weekday: "short", hour: "numeric", minute: "2-digit" });
const breakFeedName = (f: string) => (f === "usn" ? "CNN (USN)" : f === "fast" ? "CNN FAST" : f);

/**
 * Every span the picture-based break detector declared (server/src/breaklog.ts), with its start / middle / end picture and Good / False buttons.
 * Two false ones inside a day switch that feed off (shown here, with a button to switch it back on). Cheap: nothing loads until the admin opens it,
 * and only the pictures of the one span being looked at are fetched.
 */
export function BreakAuditSection() {
  const { source, profile, toast } = useApp();
  const { run, prompt } = useAdminCall();
  const [sum, setSum] = useState<BreakSummaryView | null>(null);
  const [spans, setSpans] = useState<BreakSpanView[] | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const [pics, setPics] = useState<Record<string, string>>({});
  const [err, setErr] = useState("");
  const only = useRef<"unlabelled" | "all">("unlabelled");
  const [mode, setMode] = useState<"unlabelled" | "all">("unlabelled");
  useEffect(() => () => Object.values(pics).forEach((u) => URL.revokeObjectURL(u)), [pics]);
  if (!profile?.isAdmin || !source.breakSummary || !source.breakSpans) return null;
  const load = (m: "unlabelled" | "all" = only.current) => {
    only.current = m;
    setMode(m);
    void run(() => Promise.all([source.breakSummary!(), source.breakSpans!({ label: m === "all" ? undefined : "unlabelled", limit: 30 })]))
      .then(([a, b]) => {
        setSum(a);
        setSpans(b);
        setErr("");
      })
      .catch((e: Error) => setErr(`Couldn’t read the break log — ${e.message || "try again"}`));
  };
  const show = (sp: BreakSpanView) => {
    setPics((old) => {
      Object.values(old).forEach((u) => URL.revokeObjectURL(u));
      return {};
    });
    setOpen(sp.id);
    for (const k of sp.shots)
      void source.breakShot?.(sp.id, k).then((u) => setPics((o) => ({ ...o, [`${sp.id}-${k}`]: u }))).catch(() => undefined);
  };
  const mark = async (sp: BreakSpanView, label: "good" | "fp" | null) => {
    try {
      const r = await run(() => source.breakLabel!(sp.id, label));
      setSum(r.summary);
      setSpans((l) => (l ? l.map((x) => (x.id === sp.id ? r.span : x)) : l));
      if (r.disabledNow) toast(`${breakFeedName(sp.feed)} detector switched off: ${r.summary.autoDisable.n} false positives in ${r.summary.autoDisable.windowH} h`, "err");
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };
  const feedSwitch = async (feed: string, enabled: boolean) => {
    try {
      setSum(await run(() => source.breakFeed!(feed, enabled)));
    } catch (e) {
      toast((e as Error).message, "err");
    }
  };
  const pct = (x: number | null) => (x === null ? "no labels yet" : `${Math.round(x * 100)} % false`);
  return (
    <section className="settings-section" id="breaks" data-testid="breaks-section">
      <h2 className="row-title">Live TV ad breaks (detector log)</h2>
      <p className="muted">
        CNN has no ad markers, so the server reads its breaks from the picture. Each span it declared is kept with three pictures: mark it Good if it
        covered a real break, False if it covered news. {sum ? `${sum.autoDisable.n} false ones in ${sum.autoDisable.windowH} h switch that feed off.` : ""}
      </p>
      <FocusSection focusKey="BREAKS" className="settings-list">
        <Focusable className="setting" testId="breaks-open" onEnter={() => load()}>
          <span>Review spans</span>
          <span className="setting-val">
            {sum ? `${sum.total.unlabelled} to review` : "Show"} <Icon name="chevronRight" size={16} />
          </span>
        </Focusable>
        {sum && (
          <Focusable className="setting" testId="breaks-mode" onEnter={() => load(mode === "all" ? "unlabelled" : "all")}>
            <span>Showing</span>
            <span className="setting-val">{mode === "all" ? "All spans" : "Not reviewed yet"}</span>
          </Focusable>
        )}
        {sum?.feeds.map((f) => (
          <Focusable key={f.feed} className="setting" testId={`breaks-feed-${f.feed}`} onEnter={() => void feedSwitch(f.feed, !!f.disabled)}>
            <span>{breakFeedName(f.feed)}</span>
            <span className="setting-val">{f.disabled ? `Off (${f.disabled.by}) · tap to re-enable` : "On · tap to switch off"}</span>
          </Focusable>
        ))}
      </FocusSection>
      {err && <ErrorNote error={new Error(err)} retry={() => load()} />}
      {sum && (
        <ul className="protected-list" data-testid="breaks-summary">
          {[...sum.feeds, sum.total].map((f) => (
            <li key={f.feed}>
              <span className="pt-title">{f.feed === "all" ? "All feeds" : breakFeedName(f.feed)}</span>
              <span className="muted small">
                {f.declared} spans · {Math.round(f.coveredSec / 60)} min covered · {f.good} good · {f.falsePositive} false ({pct(f.fpRate)})
                {f.disabled ? ` · OFF: ${f.disabled.why}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
      {spans && (
        <ul className="protected-list break-list" data-testid="breaks-list">
          {spans.length === 0 && <li className="muted">{mode === "all" ? "No spans declared yet." : "Nothing left to review."}</li>}
          {spans.map((sp) => (
            <li key={sp.id} className="break-item" data-testid="break-item">
              <Focusable className="break-head" label={`Look at the ${breakFeedName(sp.feed)} span from ${breakWhen(sp.startedAt)}`} onEnter={() => (open === sp.id ? setOpen(null) : show(sp))}>
                <span className="pt-title">{breakFeedName(sp.feed)} · {breakWhen(sp.startedAt)}</span>
                <span className="muted small">
                  {sp.dur !== undefined ? `${Math.round(sp.dur)} s` : "running"}
                  {sp.reason && sp.reason !== "programme" ? ` · ${sp.reason}` : ""}
                  {sp.label ? ` · marked ${sp.label === "good" ? "Good" : "False"}` : ""}
                </span>
              </Focusable>
              {open === sp.id && (
                <div className="break-detail">
                  <div className="break-shots">
                    {(["start", "mid", "end"] as const).map((k) => (
                      <figure key={k}>
                        {pics[`${sp.id}-${k}`] ? <img src={pics[`${sp.id}-${k}`]} alt={`${k} of the span`} width={320} height={180} /> : <div className="break-shot-empty">{sp.shots.includes(k) ? "…" : "no picture"}</div>}
                        <figcaption className="muted small">{k === "start" ? "Start" : k === "mid" ? "Middle" : "End"}</figcaption>
                      </figure>
                    ))}
                  </div>
                  <FocusSection focusKey={`BREAK-${sp.id}`} className="modal-actions" row>
                    <Focusable className="btn btn-pill" testId="break-good" onEnter={() => void mark(sp, sp.label === "good" ? null : "good")}>
                      {sp.label === "good" ? "Good (marked)" : "Good: a real break"}
                    </Focusable>
                    <Focusable className="btn btn-pill btn-danger" testId="break-fp" onEnter={() => void mark(sp, sp.label === "fp" ? null : "fp")}>
                      {sp.label === "fp" ? "False (marked)" : "False: this was news"}
                    </Focusable>
                  </FocusSection>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {prompt}
    </section>
  );
}
