// Settings > Setup "Usenet provider": the providers AltMount streams from, and "Add another" (a second backbone or a block
// account finds pieces the first one lost). AltMount keeps them; nothing is stored here. Its own /api needs a login, so the
// evsiu AltMount build (v0.4.0-evsiu.13+) adds three API-key routes: GET /api/evsiu/providers (no user name, no password),
// POST /api/evsiu/providers/test and POST /api/evsiu/providers (AltMount's own test and create handlers).
// An older AltMount answers 404 (or 401 from its login gate): the row then shows what it did before and no Add.
// Our answers are plain words, never the upstream body.

export interface AltMount { url: string; key: string }
export interface ProviderLine { host: string; port: number; connections: number; enabled: boolean; backup: boolean; name?: string }
export interface ProviderAdd { host: string; port: number; user: string; pass: string; connections: number; backup: boolean }

const base = (a: AltMount) => `${a.url.replace(/\/+$/, '')}/api/evsiu/providers`;
const head = (a: AltMount) => ({ 'X-Api-Key': a.key, 'content-type': 'application/json' });

/** the providers in AltMount's order, or undefined when AltMount can't say (unreachable, or a build without the route) */
export async function altmountProviders(f: typeof fetch, a: AltMount): Promise<ProviderLine[] | undefined> {
  try {
    const r = await f(base(a), { headers: head(a), redirect: 'manual', signal: AbortSignal.timeout(5_000) });
    if (!r.ok) {
      await r.body?.cancel().catch(() => undefined);
      return undefined;
    }
    const j = (await r.json().catch(() => null)) as { data?: unknown } | null;
    if (!j || !Array.isArray(j.data)) return undefined;
    return j.data.filter((x): x is Record<string, unknown> => !!x && typeof x === 'object' && typeof (x as { host?: unknown }).host === 'string').map((x) => ({
      host: String(x.host).slice(0, 100),
      port: Number(x.port) || 0,
      connections: Number(x.max_connections) || 0,
      enabled: x.enabled !== false,
      backup: x.is_backup_provider === true,
      ...(typeof x.name === 'string' && x.name ? { name: x.name.slice(0, 40) } : {}),
    }));
  } catch {
    return undefined;
  }
}

/** one line for the row: "news.newshosting.com, news.eweka.nl (backup)" */
export function providerSummary(list: ProviderLine[]): string {
  const on = list.filter((p) => p.enabled);
  if (!on.length) return 'None in AltMount yet';
  const names = on.slice(0, 3).map((p) => `${p.host}${p.backup ? ' (backup)' : ''}`);
  return `${names.join(', ')}${on.length > 3 ? ` and ${on.length - 3} more` : ''} in AltMount`;
}

const HOST = /^(?=.{1,253}$)[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)+$/i;

/** what the owner typed, checked; throws a plain sentence */
export function cleanProviderAdd(raw: Record<string, unknown> | undefined): ProviderAdd {
  const s = (k: string) => (typeof raw?.[k] === 'string' ? (raw[k] as string).trim() : typeof raw?.[k] === 'number' ? String(raw[k]) : '');
  const host = s('host').toLowerCase().replace(/^nntps?:\/\//, '').replace(/\/+$/, '');
  if (!HOST.test(host)) throw new Error('Type the server address from the welcome email (e.g. news.eweka.nl)');
  const port = s('port') ? Number(s('port')) : 563;
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('The port is a number, usually 563');
  const user = s('user');
  if (!user || user.length > 200 || /[\x00-\x1f]/.test(user)) throw new Error('Type the user name from the welcome email');
  const pass = typeof raw?.pass === 'string' ? raw.pass : '';
  if (!pass || pass.length > 200 || /[\x00-\x1f]/.test(pass)) throw new Error('Type the password from the welcome email');
  const connections = s('connections') ? Number(s('connections')) : 10;
  if (!Number.isInteger(connections) || connections < 1 || connections > 100) throw new Error('Connections is a number from 1 to 100, never more than your plan allows');
  return { host, port, user, pass, connections, backup: raw?.backup !== false };
}

// AltMount's TLS default: the usual encrypted ports
const tls = (port: number) => port === 563 || port === 443 || port === 993;

/** AltMount tests the login itself (from where it streams), then adds it; nothing is added when the test fails */
export async function addProvider(f: typeof fetch, a: AltMount, p: ProviderAdd, have: ProviderLine[]): Promise<{ ok: boolean; detail: string }> {
  if (have.some((x) => x.host === p.host && x.enabled)) return { ok: false, detail: `${p.host} is already in AltMount` };
  const login = { host: p.host, port: p.port, username: p.user, password: p.pass, tls: tls(p.port) };
  let r: Response;
  try {
    r = await f(`${base(a)}/test`, { method: 'POST', headers: head(a), body: JSON.stringify(login), redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  } catch {
    return { ok: false, detail: "AltMount can't be reached right now: try again in a minute" };
  }
  if (r.status === 404 || r.status === 401) {
    await r.body?.cancel().catch(() => undefined);
    return { ok: false, detail: 'This AltMount is too old to add providers here: update first' };
  }
  const t = (await r.json().catch(() => null)) as { data?: { success?: unknown; error_message?: unknown } } | null;
  if (!r.ok || !t?.data) return { ok: false, detail: `AltMount answered ${r.status}: try again in a minute` };
  if (t.data.success !== true) {
    const why = String(t.data.error_message ?? '').toLowerCase();
    if (/auth|481|482|password|credential|login/.test(why)) return { ok: false, detail: 'The provider refused that user name or password' };
    if (/timeout|refused|no such host|lookup|unreachable|dial/.test(why)) return { ok: false, detail: "That server address and port can't be reached" };
    if (/tls|certificate|handshake/.test(why)) return { ok: false, detail: 'Secure connection failed: check the port (563 is the usual one)' };
    return { ok: false, detail: 'The provider refused the test login' };
  }
  try {
    r = await f(base(a), {
      method: 'POST',
      headers: head(a),
      body: JSON.stringify({ ...login, name: p.host, max_connections: p.connections, enabled: true, is_backup_provider: p.backup }),
      redirect: 'manual',
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return { ok: false, detail: "AltMount can't be reached right now: try again in a minute" };
  }
  await r.body?.cancel().catch(() => undefined);
  if (!r.ok) return { ok: false, detail: r.status === 400 ? 'AltMount refused these settings: check the connections number' : `AltMount answered ${r.status}: try again in a minute` };
  return { ok: true, detail: `${p.host} added${p.backup ? ' as a backup' : ''}: AltMount streams from it now` };
}
