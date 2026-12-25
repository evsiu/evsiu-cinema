import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseEnv, loadEnv, setAndPersist, isSecretKey } from '../src/env.js';
import { subsetDiff, fieldsDiff, applyFields, isMasked, describeDiffs } from '../src/diff.js';
import { redact, registerSecret, clearSecretsForTest } from '../src/log.js';
import { rcloneObscure, rcloneReveal, qbitPasswordHash, qbitVerify, qbitConf, GENERATED, addAltmountOrigins } from '../src/seed.js';
import { altmountConfig, altmountDesiredSections, toYaml } from '../src/services/altmount.js';
import { deepMerge, DEFAULTS, loadDesired } from '../src/desired.js';
import { prewarmRules, onDemandRules, APP, ACT } from '../src/services/maintainerr.js';
import { ROLE_PERMISSIONS, P } from '../src/services/seerr.js';
import { libraryOptions, encodingOptions, hwAccel } from '../src/services/jellyfin.js';
import { parseArgs } from '../src/cli.js';

describe('.env', () => {
  it('parses quotes, export, inline comments and "KEY=   # comment" as empty', () => {
    const m = parseEnv('A=1\nexport B="two words"\nC=x # note\nD=   # generated\nE=\'q#1\'\n# c\nF=a#b');
    expect(Object.fromEntries(m)).toEqual({ A: '1', B: 'two words', C: 'x', D: '', E: 'q#1', F: 'a#b' });
  });
  it('writes back atomically, keeps other lines, mode 600', () => {
    const dir = mkdtempSync(join(tmpdir(), 'env-'));
    const p = join(dir, '.env');
    writeFileSync(p, '# head\nA=1\nRADARR_API_KEY=   # generated\n\nB=2\n');
    const env = loadEnv(p, {});
    setAndPersist(env, 'RADARR_API_KEY', 'abc123def456');
    setAndPersist(env, 'NEW_KEY', 'with space');
    const text = readFileSync(p, 'utf8');
    expect(text).toContain('# head\nA=1\nRADARR_API_KEY=abc123def456\n');
    expect(text).toContain("NEW_KEY='with space'");
    expect(statSync(p).mode & 0o777).toBe(0o600);
    expect(loadEnv(p, {}).values.get('NEW_KEY')).toBe('with space');
  });
  it('knows which names hold secrets', () => {
    for (const k of ['RADARR_API_KEY', 'apiKey', 'api_key', 'password', 'USENET_PASS', 'MULLVAD_WG_PRIVATE_KEY', 'RCLONE_NZBDAV_PASS_OBSCURED', 'jellyfin_api_key']) expect(isSecretKey(k), k).toBe(true);
    for (const k of ['ignorePrivate', 'KEEP_TAG', 'QBIT_USER', 'host', 'monitorNewItems', 'PREWARM_TAG_RADARR']) expect(isSecretKey(k), k).toBe(false);
  });
});

describe('diff', () => {
  it('compares only owned keys, recursing into objects', () => {
    expect(subsetDiff({ a: 1, b: { c: 2, d: 3 }, other: 9 }, { a: 1, b: { c: 5 } })).toEqual([{ path: 'b.c', from: 2, to: 5, secret: false }]);
  });
  it('treats masked secrets as equal unless forced', () => {
    expect(subsetDiff({ apiKey: '********' }, { apiKey: 'x' })).toEqual([]);
    expect(subsetDiff({ apiKey: '••••••••' }, { apiKey: 'x' })).toEqual([]);
    expect(subsetDiff({ apiKey: '********' }, { apiKey: 'x' }, { forceSecrets: true })).toHaveLength(1);
    expect(isMasked('ab12********')).toBe(true);
  });
  it('null / "" / undefined are all "unset"; numbers equal numeric strings', () => {
    expect(subsetDiff({ a: null, b: '8080' }, { a: '', b: 8080 })).toEqual([]);
  });
  it('arr fields: compare by name, apply into a template, describe secrets without values', () => {
    const cur = [{ name: 'host', value: 'localhost' }, { name: 'apiKey', value: '********', privacy: 'apiKey' }];
    const d = fieldsDiff(cur, { host: 'nzbdav', apiKey: 'k' });
    expect(d.map((x) => x.path)).toEqual(['fields.host']);
    expect(applyFields(cur, { host: 'nzbdav', extra: 1 })).toEqual([{ name: 'host', value: 'nzbdav' }, { name: 'apiKey', value: '********', privacy: 'apiKey' }, { name: 'extra', value: 1 }]);
    expect(describeDiffs([{ path: 'fields.password', from: '', to: 'hunter2', secret: true }])).toEqual(['fields.password: (unset) → ‹secret›']);
  });
});

describe('redaction', () => {
  it('removes registered secrets, bearer tokens, MediaBrowser tokens and apikey query params', () => {
    clearSecretsForTest();
    registerSecret('s3cr3t-value');
    expect(redact('x s3cr3t-value y')).toBe('x ‹redacted› y');
    expect(redact('Authorization: Bearer abcdefghijklmnop')).toBe('Authorization: Bearer ‹redacted›');
    expect(redact('MediaBrowser Client="a", Token="deadbeefcafe"')).toBe('MediaBrowser Client="a", Token="‹redacted›"');
    expect(redact('GET /x?apikey=123&y=2')).toBe('GET /x?apikey=‹redacted›&y=2');
  });
});

describe('seed helpers', () => {
  it('rclone obscure matches rclone\'s own test vectors (fs/config/obscure/obscure_test.go)', () => {
    expect(rcloneObscure('', Buffer.from('aaaaaaaaaaaaaaaa'))).toBe('YWFhYWFhYWFhYWFhYWFhYQ');
    expect(rcloneObscure('potato', Buffer.from('aaaaaaaaaaaaaaaa'))).toBe('YWFhYWFhYWFhYWFhYWFhYXMaGgIlEQ');
    expect(rcloneObscure('potato', Buffer.from('bbbbbbbbbbbbbbbb'))).toBe('YmJiYmJiYmJiYmJiYmJiYp3gcEWbAw');
    expect(rcloneReveal('YmJiYmJiYmJiYmJiYmJiYp3gcEWbAw')).toBe('potato');
  });
  it('qBittorrent PBKDF2 hash round-trips and is written in the @ByteArray form', () => {
    const h = qbitPasswordHash('correct horse');
    expect(h).toMatch(/^[A-Za-z0-9+/=]{24}:[A-Za-z0-9+/=]{88}$/);
    expect(qbitVerify('correct horse', h)).toBe(true);
    expect(qbitVerify('wrong', h)).toBe(false);
    const conf = qbitConf('evsiu', h, '/mnt/media/downloads/torrents', 'tun0');
    expect(conf).toContain(`WebUI\\Password_PBKDF2="@ByteArray(${h})"`);
    expect(conf).toContain('Session\\Interface=tun0');
  });
  it('generates every secret the stack needs', () => {
    expect(Object.keys(GENERATED).sort()).toEqual(['ALTMOUNT_ADMIN_PASSWORD', 'ALTMOUNT_API_KEY', 'ALTMOUNT_JWT_SECRET', 'ALTMOUNT_WEBDAV_PASSWORD', 'CLEANUPARR_PASSWORD', 'JELLYFIN_ADMIN_PASSWORD', 'NZBDAV_ADMIN_PASSWORD', 'NZBDAV_API_KEY', 'NZBDAV_BACKEND_API_KEY', 'NZBDAV_WEBDAV_PASSWORD', 'PROWLARR_API_KEY', 'QBIT_PASSWORD', 'RADARR_4K_API_KEY', 'RADARR_API_KEY', 'SONARR_4K_API_KEY', 'SONARR_API_KEY']);
    for (const g of Object.values(GENERATED)) expect(g().length).toBeGreaterThanOrEqual(24);
  });
});

describe('altmount config: CORS origins (AltMount panics at start without them)', () => {
  it('first-run config sets api.allowed_origins', () => {
    const yaml = toYaml(altmountConfig(DEFAULTS, { path: null, values: parseEnv('ALTMOUNT_API_KEY=k\n'), lines: [] }));
    expect(yaml).toMatch(/^api:\n(  .*\n)*  allowed_origins:\n    - "http:\/\/localhost:3000"/m);
  });
  it('adds them to an older config, keeping its indentation, once', () => {
    const old = 'webdav:\n    port: 8080\napi:\n    prefix: /api\n    key_override: x\nauth:\n    login_required: true\n';
    const fixed = addAltmountOrigins(old);
    expect(fixed).toBe('webdav:\n    port: 8080\napi:\n    allowed_origins:\n      - "http://localhost:3000"\n    prefix: /api\n    key_override: x\nauth:\n    login_required: true\n');
    expect(addAltmountOrigins(fixed)).toBe(fixed);
    expect(addAltmountOrigins('log:\n  level: info\n')).toBe('log:\n  level: info\n');
  });
});

describe('altmount config: the storage plan (segment cache, pins, queue poll)', () => {
  const env = (s: string) => ({ path: null, values: parseEnv(s), lines: [] });
  it('no plan in .env: the segment cache is left alone; the queue is polled every second', () => {
    const sec = altmountDesiredSections(DEFAULTS, env('ALTMOUNT_API_KEY=k\n'));
    expect(sec.segment_cache).toBeUndefined();
    expect((sec.import!.import as Record<string, unknown>).queue_processing_interval_seconds).toBe(1);
  });
  it('upstream AltMount: the recent-pieces cache only (no pin keys it would not know)', () => {
    const seg = altmountDesiredSections(DEFAULTS, env('ALTMOUNT_SEGCACHE_GB=50\nALTMOUNT_PIN_GB=0\nALTMOUNT_TAG=v0.3.2\n')).segment_cache!.segment_cache;
    expect(seg).toEqual({ enabled: true, cache_path: '/config/cache', max_size_gb: 50, expiry_hours: 48 });
  });
  it('an evsiu AltMount build: pins inside the cache, kept for the plan days', () => {
    const seg = altmountDesiredSections(DEFAULTS, env('ALTMOUNT_SEGCACHE_GB=90\nALTMOUNT_PIN_GB=40\nSTORAGE_KEEP_DAYS=30\nALTMOUNT_TAG=v0.4.0-evsiu.11\n')).segment_cache!.segment_cache;
    expect(seg).toMatchObject({ max_size_gb: 90, pin_gb: 40, pin_expiry_hours: 720 });
    expect(toYaml(altmountConfig(DEFAULTS, env('ALTMOUNT_API_KEY=k\nALTMOUNT_SEGCACHE_GB=90\nALTMOUNT_PIN_GB=40\nALTMOUNT_TAG=v0.4.0-evsiu.11\n')))).toMatch(/^segment_cache:\n(  .*\n)*  pin_gb: 40/m);
  });
});

describe('desired state', () => {
  it('deep-merges desired.json over defaults; arrays replace; comments ignored', () => {
    const m = deepMerge(DEFAULTS, { '//': 'comment', jellyfin: { remoteBitrateMbps: 12, libraries: [] } });
    expect(m.jellyfin.remoteBitrateMbps).toBe(12);
    expect(m.jellyfin.libraries).toEqual([]);
    expect(m.jellyfin.serverName).toBe('evsiu');
    expect(loadDesired(null)).toEqual(DEFAULTS);
  });
  it('the shipped config/desired.json is valid and keeps the four arr lanes', () => {
    const d = loadDesired(join(__dirname, '../config/desired.json'));
    expect(d.arr.map((a) => a.key)).toEqual(['radarr', 'radarr-4k', 'sonarr', 'sonarr-4k']);
  });
});

describe('policy encodings', () => {
  it('Maintainerr rules: pre-warm (tag + 0 views + 2 days) and on-demand (no evsiu-keep, idle 30 days)', () => {
    const p = prewarmRules(APP.RADARR, 2, 2);
    expect(p[0]).toMatchObject({ operator: null, action: ACT.CONTAINS, firstVal: [APP.RADARR, 2], customVal: { value: 'prewarm' } });
    expect(p[2]!.customVal!.value).toBe(String(2 * 86400));
    const o = onDemandRules(APP.SONARR, 2, 30);
    expect(o.filter((r) => r.action === ACT.NOT_CONTAINS)).toHaveLength(2);
    expect(o[3]).toMatchObject({ section: 1, operator: 1 });
  });
  it('Seerr roles: family auto-approves both lanes, kids cannot request 4K or auto-approve', () => {
    expect(ROLE_PERMISSIONS.family & P.AUTO_APPROVE_4K).toBeTruthy();
    expect(ROLE_PERMISSIONS.family & P.REQUEST_4K).toBeTruthy();
    expect(ROLE_PERMISSIONS.kids & (P.REQUEST_4K | P.AUTO_APPROVE | P.AUTO_APPROVE_4K)).toBe(0);
  });
  it('converts video with the graphics the computer has; none on a computer without Intel or AMD ones', () => {
    const dir = mkdtempSync(join(tmpdir(), 'gpu-'));
    const card = (v: string) => { const p = join(dir, v); writeFileSync(p, `${v}\n`); return p; };
    expect(hwAccel('compose.yml:gpu.yml', 'auto', card('0x8086'))).toBe('qsv');
    expect(hwAccel('compose.yml:gpu.yml', 'auto', card('0x1002'))).toBe('vaapi');
    expect(hwAccel('compose.yml:gpu.yml', 'auto', card('0x10de'))).toBe('none');
    expect(hwAccel('compose.yml:gpu.yml', 'auto', join(dir, 'nothing'))).toBe('none');
    expect(hwAccel('compose.yml', 'auto', card('0x8086'))).toBe('none');
    expect(hwAccel('', undefined, join(dir, 'nothing'))).toBe('qsv');
    expect(encodingOptions('none')).toMatchObject({ HardwareAccelerationType: 'none', EnableHardwareEncoding: false, EnableIntelLowPowerH264HwEncoder: false });
  });
  it('Jellyfin: on-demand libraries never read whole files; QSV low-power + VPP tone mapping', () => {
    const ctx = { desired: DEFAULTS } as never;
    const od = libraryOptions(ctx, 'ondemand');
    expect(od).toMatchObject({ EnableTrickplayImageExtraction: false, EnableChapterImageExtraction: false, EnableLUFSScan: false, EnableRealtimeMonitor: false });
    expect(libraryOptions(ctx, 'keep')).toMatchObject({ EnableTrickplayImageExtraction: true });
    expect(encodingOptions()).toMatchObject({ HardwareAccelerationType: 'qsv', EnableIntelLowPowerH264HwEncoder: true, AllowAv1Encoding: false, EnableDecodingColorDepth12HevcRext: false });
  });
});

describe('cli args', () => {
  it('parses options', () => {
    const a = parseArgs(['plan', '--only', 'jellyfin,seerr', '--force-secrets', '--detailed-exitcode']);
    expect(a).toMatchObject({ cmd: 'plan', only: ['jellyfin', 'seerr'], forceSecrets: true, detailedExitcode: true });
    expect(() => parseArgs(['plan', '--nope'])).toThrow();
  });
});
