// Validates deploy/compose.yml three ways:
//  1. the YAML (merge keys + compose's !reset tag) interpolated with .env.example (+ placeholders for the secrets
//     `seed` generates) against the official compose-spec JSON schema (compose-spec/compose-spec@de284328
//     schema/compose-spec.json, draft 2020-12);
//  2. `docker compose config` for each profile set (when the docker CLI with the compose plugin is available);
//  3. house rules: pinned tags from .env, mem_limit + mem_reservation, healthchecks (or an image HEALTHCHECK),
//     log rotation, restart policy, depends_on rclone healthy for every mount consumer.
// Usage: node scripts/validate-compose.mjs [--json]
import { readFileSync, writeFileSync, mkdtempSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import Ajv2020 from 'ajv/dist/2020.js';
import addFormats from 'ajv-formats';

const here = dirname(fileURLToPath(import.meta.url));
const deploy = resolve(here, '../..');
const RESET = Symbol('reset');
const customTags = [
  { tag: '!reset', resolve: () => RESET, collection: 'seq' },
  { tag: '!reset', resolve: () => RESET },
  { tag: '!override', resolve: (v) => v, collection: 'seq' },
];

export function parseEnvFile(text) {
  const out = {};
  for (const raw of text.split('\n')) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (!m) continue;
    let v = m[2].trim();
    if (v.startsWith('#')) v = '';
    else {
      const h = v.search(/\s#/);
      if (h >= 0) v = v.slice(0, h).trim();
    }
    out[m[1]] = v.replace(/^"|"$/g, '');
  }
  return out;
}

export function testEnv() {
  const env = parseEnvFile(readFileSync(join(deploy, '.env.example'), 'utf8'));
  const placeholders = ['MULLVAD_WG_PRIVATE_KEY', 'MULLVAD_WG_ADDRESSES', 'RADARR_API_KEY', 'RADARR_4K_API_KEY', 'SONARR_API_KEY', 'SONARR_4K_API_KEY', 'PROWLARR_API_KEY', 'NZBDAV_BACKEND_API_KEY', 'USENET_DAV_PASS_OBSCURED', 'NZBDAV_WEBDAV_USER', 'ALTMOUNT_JWT_SECRET'];
  for (const k of placeholders) if (!env[k]) env[k] = `placeholder-${k.toLowerCase()}`;
  return env;
}

// compose interpolation: ${VAR}, ${VAR:-default}, ${VAR-default}, ${VAR:?err}, ${VAR?err}, $$
export function interpolate(value, env, errors, where = '') {
  if (typeof value === 'string') {
    return value.replace(/\$\$|\$\{([A-Za-z_][A-Za-z0-9_]*)(?:(:?[-?])([^}]*))?\}/g, (m, name, op, arg) => {
      if (m === '$$') return '$';
      const v = env[name];
      const unsetOrEmpty = v === undefined || v === '';
      if (op === ':-') return unsetOrEmpty ? arg : v;
      if (op === '-') return v === undefined ? arg : v;
      if (op === ':?') {
        if (unsetOrEmpty) errors.push(`${where}: required variable ${name} missing (${arg})`);
        return v ?? '';
      }
      if (op === '?') {
        if (v === undefined) errors.push(`${where}: required variable ${name} missing (${arg})`);
        return v ?? '';
      }
      return v ?? '';
    });
  }
  if (Array.isArray(value)) return value.map((x, i) => interpolate(x, env, errors, `${where}[${i}]`));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, interpolate(v, env, errors, where ? `${where}.${k}` : k)]));
  return value;
}

function dropResets(v) {
  if (Array.isArray(v)) return v.map(dropResets);
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).filter(([, x]) => x !== RESET).map(([k, x]) => [k, dropResets(x)]));
  return v;
}

export function loadCompose(env) {
  const text = readFileSync(join(deploy, 'compose.yml'), 'utf8');
  const doc = YAML.parse(text, { merge: true, customTags, maxAliasCount: -1 });
  const errors = [];
  const model = interpolate(dropResets(doc), env, errors);
  return { model, errors };
}

export function schemaValidate(model) {
  const schema = JSON.parse(readFileSync(resolve(here, '../specs/compose-spec.json'), 'utf8'));
  const ajv = new Ajv2020({ strict: false, allErrors: true });
  addFormats(ajv);
  ajv.addFormat('duration', /^((\d+(\.\d+)?)(us|ms|s|m|h))+$/);
  const validate = ajv.compile(schema);
  const ok = validate(model);
  return ok ? [] : validate.errors.map((e) => `${e.instancePath} ${e.message}${e.params?.additionalProperty ? ` (${e.params.additionalProperty})` : ''}`);
}

// images with a HEALTHCHECK in their Dockerfile (checked in the upstream repos at the pinned tags)
const IMAGE_HEALTHCHECK = new Set(['gluetun', 'gluetun-usenet', 'sportarr', 'maintainerr']);
const NEEDS_MOUNT = ['jellyfin', 'radarr', 'radarr-4k', 'sonarr', 'sonarr-4k', 'sportarr', 'bazarr', 'evsiu-cinema'];

export function houseRules(model, env) {
  const problems = [];
  for (const [name, s] of Object.entries(model.services)) {
    if (name === 'setup') continue;
    if (!s.image) problems.push(`${name}: no image`);
    if (name !== 'evsiu-cinema' && !/:[A-Za-z0-9._-]+$/.test(s.image ?? '')) problems.push(`${name}: image not pinned`);
    if (/:latest$/.test(s.image ?? '')) problems.push(`${name}: uses :latest`);
    if (!s.mem_limit || !s.mem_reservation) problems.push(`${name}: mem_limit/mem_reservation missing`);
    if (!s.healthcheck && !IMAGE_HEALTHCHECK.has(name) && name !== 'recyclarr') problems.push(`${name}: no healthcheck`);
    if (s.logging?.driver !== 'local' || !s.logging?.options?.['max-size']) problems.push(`${name}: no log rotation`);
    if (s.restart !== 'unless-stopped') problems.push(`${name}: restart policy ${s.restart}`);
    if (s.network_mode && s.networks) problems.push(`${name}: network_mode and networks both set`);
    if (!s.network_mode && !(s.networks ?? []).includes('media')) problems.push(`${name}: not on the media network`);
    if (NEEDS_MOUNT.includes(name) && s.depends_on?.rclone?.condition !== 'service_healthy') problems.push(`${name}: does not wait for the rclone mount`);
  }
  const tagVars = [...readFileSync(join(deploy, 'compose.yml'), 'utf8').matchAll(/\$\{([A-Z0-9_]+_TAG)(?=[:}])/g)].map((m) => m[1]);
  for (const v of new Set(tagVars)) if (!env[v]) problems.push(`.env.example: ${v} not pinned`);
  if (model.services.qbittorrent.network_mode !== 'service:gluetun') problems.push('qbittorrent must use network_mode service:gluetun');
  return problems;
}

export function dockerComposeConfig(env, profiles) {
  const dir = mkdtempSync(join(tmpdir(), 'compose-validate-'));
  const envFile = join(dir, '.env');
  writeFileSync(envFile, Object.entries({ ...env, COMPOSE_PROFILES: profiles }).map(([k, v]) => `${k}=${v}`).join('\n'));
  try {
    const out = execFileSync('docker', ['compose', '--project-directory', deploy, '-f', join(deploy, 'compose.yml'), '--env-file', envFile, 'config', '--format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    return { ok: true, model: JSON.parse(out) };
  } catch (e) {
    const msg = String(e.stderr || e.message);
    if (/is not a docker command|unknown command|ENOENT/.test(msg)) return { ok: null, error: 'docker compose CLI not available' };
    return { ok: false, error: msg.trim() };
  }
}

// the raw .env.example (comments and all) through docker compose's own dotenv parser: inline comments, spaces
export function rawEnvCheck() {
  const dir = mkdtempSync(join(tmpdir(), 'compose-rawenv-'));
  const required = ['MULLVAD_WG_PRIVATE_KEY', 'MULLVAD_WG_ADDRESSES', 'RADARR_API_KEY', 'RADARR_4K_API_KEY', 'SONARR_API_KEY', 'SONARR_4K_API_KEY', 'PROWLARR_API_KEY', 'NZBDAV_BACKEND_API_KEY', 'USENET_DAV_PASS_OBSCURED', 'ALTMOUNT_JWT_SECRET'];
  let text = readFileSync(join(deploy, '.env.example'), 'utf8');
  for (const k of required) text = text.replace(new RegExp(`^${k}=.*$`, 'm'), `${k}=placeholder`);
  const envFile = join(dir, '.env');
  writeFileSync(envFile, text);
  try {
    const out = execFileSync('docker', ['compose', '--project-directory', deploy, '-f', join(deploy, 'compose.yml'), '--env-file', envFile, 'config', '--format', 'json'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
    const m = JSON.parse(out);
    const want = testEnv();
    const problems = [];
    if (m.services.gluetun.environment.SERVER_CITIES !== want.MULLVAD_CITIES) problems.push(`SERVER_CITIES parsed as ${m.services.gluetun.environment.SERVER_CITIES}`);
    if (m.services.jellyfin.image !== `jellyfin/jellyfin:${want.JELLYFIN_TAG}`) problems.push(`jellyfin image ${m.services.jellyfin.image}`);
    if (m.services['evsiu-cinema'].environment.JELLYFIN_API_KEY !== '') problems.push('an empty "KEY=" line did not parse as empty');
    // docker compose's dotenv reads "KEY=   # text" as the value "# text": no empty key may carry an inline comment
    for (const line of text.split('\n')) if (/^[A-Z0-9_]+=\s+#/.test(line)) problems.push(`.env.example: "${line.slice(0, 40)}…" — compose would read the comment as the value`);
    for (const [svc, s] of Object.entries(m.services)) for (const [k, v] of Object.entries(s.environment ?? {})) if (typeof v === 'string' && v.startsWith('# ')) problems.push(`${svc}.${k} = "${v.slice(0, 30)}…" (a comment parsed as a value)`);
    return { ok: problems.length === 0, problems, services: Object.keys(m.services).length };
  } catch (e) {
    const msg = String(e.stderr || e.message);
    if (/is not a docker command|unknown command|ENOENT/.test(msg)) return { ok: null, problems: ['docker compose CLI not available'] };
    return { ok: false, problems: [msg.trim()] };
  }
}

export function run() {
  const env = testEnv();
  const { model, errors } = loadCompose(env);
  const schemaErrors = schemaValidate(model);
  const rules = houseRules(model, env);
  const profileSets = ['usenet-direct,fast', 'usenet-vpn', 'usenet-direct,fast,setup', 'altmount,fast'];
  const cli = profileSets.map((p) => ({ profiles: p, ...dockerComposeConfig(env, p) }));
  return { services: Object.keys(model.services).length, interpolationErrors: errors, schemaErrors, rules, cli, rawEnv: rawEnvCheck() };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  const r = run();
  if (process.argv.includes('--json')) console.log(JSON.stringify(r, (k, v) => (k === 'model' ? undefined : v), 2));
  else {
    console.log(`compose.yml: ${r.services} services`);
    console.log(`  compose-spec schema: ${r.schemaErrors.length ? r.schemaErrors.join('; ') : 'valid'}`);
    console.log(`  interpolation: ${r.interpolationErrors.length ? r.interpolationErrors.join('; ') : 'ok'}`);
    console.log(`  house rules: ${r.rules.length ? r.rules.join('; ') : 'ok'}`);
    console.log(`  raw .env.example via docker compose: ${r.rawEnv.ok === true ? `ok (${r.rawEnv.services} services, inline comments parsed)` : r.rawEnv.problems.join('; ')}`);
    for (const c of r.cli) console.log(`  docker compose config [${c.profiles}]: ${c.ok === true ? `ok (${Object.keys(c.model.services).length} services)` : c.ok === null ? c.error : `FAILED: ${c.error}`}`);
  }
  const bad = r.schemaErrors.length || r.interpolationErrors.length || r.rules.length || r.cli.some((c) => c.ok === false) || r.rawEnv.ok === false;
  process.exit(bad ? 1 : 0);
}
