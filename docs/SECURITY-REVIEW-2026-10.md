# evsiu Cinema security review, October 2026

What was reviewed: the BFF (`server/src`), the SPA's service worker and session handling, and how the app is deployed
(LAN `http://192.168.12.90:8473`, NPM in front of `cinema.evsiu.com`, Tailscale, a planned Cloudflare Tunnel). The
review covered the full path a guest account takes: invite, profile, sign-in, browse, request, play, stream, and
deletion. Every finding listed as **fixed** has a contract test (Fastify `inject` against `buildApp` with the fakes in
`tests/contract`). Each of those tests failed on the code before the fix and passes after it. A multi-user simulation
covers the whole set.

- Fix tests: `tests/contract/security-review.test.ts`. 21 tests. Before the fixes: **19 failed and 2 passed** (the 2
  are unit tests of the new helpers). After: 21 passed.
- Simulation: `tests/contract/securitysim.ts`, run by `tests/contract/security-sim.test.ts` and by
  `npx tsx scripts/securitysim.ts`. 54 steps, all passing (table at the end).
- New hardening code: `server/src/hardening.ts`. The other changes are small and marked `security review 2026-10` in
  `app.ts`, `catalog.ts`, `routes5.ts`, `profiles.ts`, `security.ts` and `sessions.ts`.

## Findings

Line numbers are those of the code before the fix (commit e283896).

| # | Sev | Issue | Where | Fix | Test |
|---|---|---|---|---|---|
| F1 | **High** | **Stream-proxy path traversal.** The check `rest.includes('..')` ran on the path *after* Fastify had decoded it once. `%252e%252e` decodes to `%2e%2e`, and fetch's WHATWG URL parser then normalises that to `..`. So `/api/stream/<tok>/Videos/<item>/%252e%252e/%252e%252e/Users` became a GET to `/Users` on Jellyfin, sent with the viewer's Jellyfin token. Anyone holding a stream link (any signed-in profile, including guests and kids, or anyone the link was passed to) could reach any Jellyfin GET endpoint their Jellyfin user may call. That bypasses the BFF's kids filter and its limits. | `app.ts:513-517` | `streamUpstreamUrl()` (`hardening.ts`) accepts only plain path characters and no dot segments, and requires the normalised URL to stay under `/Videos/<the token's item>/`. The `Range` header is passed on only if it is well-formed. | F1 ×2 |
| F2 | **High** | **Requests ran as the admin.** Seerr writes (`createRequest`, watchlist add/remove, film pre-warm) sent `X-Api-User: s.seerrUserId`. That field is unset whenever the Seerr lookup timed out at sign-in (`LOGIN_SEERR_MS`, 500 ms) or the Seerr import of a new profile failed. Without it, Seerr treats the API key as its owner, the admin. The result: no quota, the 4K permission, auto-approval, and the request lands on the admin's watchlist. | `catalog.ts:985-986, 1025, 1455` | `seerrActor()` looks the link up again. If there is still no Seerr user, it answers 403 `seerr_user_missing`, except for the admin. Seerr's own 403 (quota, 4K) becomes a clear 403 `request_budget` without Seerr's raw text. | F2 ×2 |
| F3 | Medium | **Unlimited single-episode Gets.** "Get" for one episode drives Sonarr with the server's key, so Seerr's quotas never apply. Any profile, including guests and kids, could queue any number of episodes, and on the 4K Sonarr too. | `catalog.ts:1718-1736` | Kids can only get titles within their rating ceiling. The 4K lane is admin-only (`EPISODE_GET_4K=all` opens it). `EPISODE_GET_DAILY` caps Gets per profile per day (default 20; the admin is unlimited). The slot is reserved before the Sonarr call and given back if the call fails. Sonarr's raw error text is no longer passed to the client. | F3 |
| F4 | Medium | **Kids rules were enforced only by Jellyfin.** `play`, the trailer `extra`, `handoff`, `hint`, the typeahead index, Jellyfin "similar" and collections had no certification check of their own. Jellyfin's `MaxParentalRating` lets *unrated* items through, and these routes listed or played anything Jellyfin returned. Kids could also request or Get any title (including R and TV-MA) and cancel DVR timers. | `catalog.ts:1095-1118, 846, 1505, 1511, 1534`, `routes5.ts:104` | `assertKidsPlayable()`: the title's certification must be known and within the ceiling, and a channel must be in the kids line-up. It is checked before the trailer branch. Kids get filtered index, similar and collection lists, can request only within the ceiling, and get a 403 on timer cancel. | F4 ×3 |
| F5 | Medium | **Sessions kept the old profile after a kids change.** Sessions store the profile as it was at sign-in. Making a profile a kids profile left its existing sessions browsing as an adult for up to `SESSION_IDLE_DAYS` (30). | `routes5.ts:125` | A `kidsMax` change revokes that profile's sessions, as a PIN change already did. | F4 "making a profile a kids profile…" |
| F6 | Medium | **PIN lockout race.** `lockedFor()` was checked before the password check awaited, and failures were counted afterwards. Parallel guesses therefore all passed the check. With N source addresses an attacker got about 10·N guesses per lockout instead of 5 (a 4-digit PIN has 10⁴ values). | `app.ts:245, 268` | `LoginGuard.attempt()` reserves the attempt synchronously, so attempts in flight count against the 5. | F5 (20 parallel guesses from 20 addresses: at most 5 reach Jellyfin) |
| F7 | Medium | **The Cloudflare Access gate trusted a header the client can send.** The gate only checked that `Cf-Access-Authenticated-User-Email` was present. If a tunnel hostname isn't actually behind an Access application (a misconfiguration, a second hostname, a policy change), anyone could send that header and reach the profile picker, sign-in and invites. | `app.ts:222-225` | `AccessVerifier` checks the signed `Cf-Access-Jwt-Assertion`: RS256 against the team's certs, `iss`, `aud`, `exp`/`nbf`, with keys cached and refetched at most every 30 s. This needs `CF_ACCESS_TEAM_DOMAIN` + `CF_ACCESS_AUD`. Without them the old header check remains and a warning is logged at startup. | F6 (spoofed header, forged key, wrong aud, expired: 403; valid: 200) |
| F8 | Medium | **DNS rebinding.** There was no Host check. A web page on an attacker's domain can re-point that domain at the NAS. It can then read same-origin API answers (the profile list, invite lookups) and sign in to **profiles without a PIN** (Kids), which gives it a session and stream links. | `app.ts` (no Host check) | The API answers only for IP literals, `localhost`, the `PUBLIC_URL` host, `TUNNEL_HOSTS`, CORS origins, `*.ts.net` and `ALLOWED_HOSTS` (`*` turns the check off). Anything else gets 421. | F7–F9 "DNS rebinding" |
| F9 | Low | **No Origin check on writes.** The API authenticates with a header and no cookie, so CSRF can't carry credentials. Login and invite redemption still accepted cross-site POSTs, including `text/plain` bodies. | `app.ts` | API writes are refused when they come from a foreign `Origin` or carry `Sec-Fetch-Site: cross-site`. `Origin: null` is allowed for the packaged TV apps. | F7–F9 "cross-site write" |
| F10 | Low | **No security headers on the app shell.** There was no CSP and no `frame-ancestors`, so the admin UI could be framed (clickjacking invite creation or profile deletion), and nothing limited the damage of an XSS. The session id lives in `localStorage`. | `app.ts` (SPA) | The SPA gets a CSP (`frame-ancestors 'none'`, `object-src 'none'`, scripts from self plus YouTube and gstatic only; `CSP=off` or `CSP=<policy>` overrides it) and `X-Frame-Options: DENY`. Every response gets `nosniff`, `Referrer-Policy: no-referrer`, COOP and `Permissions-Policy`, plus HSTS when served over HTTPS behind a trusted proxy. | F7–F9 "app shell…" |
| F11 | Low | **Bearer material in the request log.** Fastify's default request log records `req.url`, which includes stream play tokens (valid for 8 h, sliding), invite codes (`/api/invite/<code>`) and SSE tokens. | `app.ts:70` | `loggerOptions()` writes a redacted URL and drops the session, authorization, cookie and Access headers from logs. | F7–F9 "request logs…" |
| F12 | Low | **Screen limit bypass.** A stream counted as a screen only while its player sent progress reports. A client that never reported (or stopped reporting) could run any number of screens. | `catalog.ts:1285, 1946` | Bytes moving through the stream proxy keep the play counted, at most one update every 30 s. A trailing range request right after `stop` doesn't count. | F10 |
| F13 | Low | **Stream links survived deletion until the response ended.** Deleting a profile or logging out revoked the tokens, but a direct play is often one long range request, and that request kept flowing. | `sessions.ts:276` | `PlayTokenStore.onRevokeSession` lets the proxy end that session's flowing responses at once. | Simulation: "deleting the guest cuts a stream that is flowing" (before the fix the whole film was delivered; after it, about 0.3 MB and the response closed within about 180 ms) |
| F14 | Low | **Remote control of any session id.** `remote/:id/command` and `handoff` passed any session id to Jellyfin, so only Jellyfin's own check stood in the way. | `catalog.ts:1530-1540` | Only sessions Jellyfin lists as controllable by the profile (`controllableByUserId`) are accepted. | F11–F12 "remote commands…" |
| F15 | Low | **Watch Together groups are server-wide.** Jellyfin lets every user list and join every group, so an invited guest saw and could join the household's group (names and what was playing). | `catalog.ts:1543-1552` | A profile sees and joins only its own circle's groups: the household, or the people from the same invite. The admin sees all. `WATCH_TOGETHER_SCOPE=all` restores the old behaviour. | F11–F12 "Watch Together…" |
| F16 | Low | **Half-created profiles.** If writing the Jellyfin policy failed after the user was created, the user stayed with Jellyfin's default policy (no rating limit, no stream limit). The invite also gave its use back. | `profiles.ts:125` | The Jellyfin user is deleted again and the attempt is audited as `rolledBack`. | F13–F14 "a Jellyfin user whose limits…" |
| F17 | Low | **Internal errors reached the browser.** An unexpected 5xx sent `err.message` to the client, which could include upstream URLs or internals. | `app.ts:227-232` | Non-`HttpError` 5xx responses are logged and answered with a generic message. | F13–F14 "an unexpected 5xx…" |
| F18 | Info | A malformed sign-in body (no body, or a numeric PIN) caused a 500. | `app.ts:264-270` | It now gets a 400. | F13–F14 "malformed sign-in body" |

One existing test changed. `r10-sessions.test.ts` "logged-out session stays revoked" had the Kids profile play a
PG-13 film. That is now (correctly) refused, so the test uses the adult profile.

The fakes changed in two ways (`tests/contract/fakes.ts`). Seerr's `/user` lists imported users, as real Seerr
does. `POST /request` enforces the acting user's movie quota and 4K permission, as real Seerr does. That made F2
observable.

## Checked and found sound (no change)

- **Invites.** Codes are 12 characters from a 32-letter alphabet, `randomBytes`, unbiased, so 60 bits. They are
  stored only as SHA-256 hashes, and the admin list never shows a code. Expiry is 1 h to 30 d; uses are 1 to 20.
  Redemption is an atomic `UPDATE … WHERE uses < max_uses` (in the simulation, three people redeemed the last use at
  once and exactly one succeeded). A replayed code gets 410. Refused codes are audited. Lookups and redemptions are
  rate-limited to 5/min per IP and gated on the tunnel. Only the admin, with 2FA, can create invites. A redeemed
  account gets `IsAdministrator: false`, no content deletion, and the invite's limits. Extra fields in the redeem body
  (`isAdmin`, `limits`, `kidsMax`) are ignored. Taking an existing name in any case gets 409.
- **Sign-in.** The IP bucket allows 10/min. A profile locks after 5 wrong PINs for 15 minutes, doubling each time.
  The app PIN is a scrypt hash, compared with `timingSafeEqual`, and the Jellyfin password is sealed with AES-GCM
  (AAD = profile). Each sign-in gets a new 192-bit session id, so there is no fixation. Profile names are public by
  design (the Netflix-style picker), and on the tunnel only behind Access.
- **Sessions.** The session id travels in the `x-evsiu-session` header, never in a cookie or a URL. That means no
  CSRF credential and no `Secure`/`SameSite` to configure. In the database only a SHA-256 of the id is stored. The
  Jellyfin token is sealed with AES-256-GCM under an HKDF key from the install secret, with AAD = session id. There is
  an idle expiry, and logout, profile deletion and PIN change revoke sessions everywhere, across restarts.
- **Admin routes.** All of them go through `adminSession()`: admin profile, `admin` rate limit, and 2FA within 12 h
  once enrolled (`REQUIRE_ADMIN_2FA=true` in `deploy/compose.yml`). TOTP codes work once (`useTotpStep`) and secrets
  are sealed at rest. The routes: GET/POST `/api/admin/profiles`, PATCH/DELETE `/api/admin/profiles/:id`, GET/POST
  `/api/admin/invites`, DELETE `/api/admin/invites/:id`, GET `/api/admin/protected`, POST
  `/api/admin/protected/sync`, GET `/api/admin/audit`, GET `/api/admin/headstore`, POST `/api/admin/backup`, and POST
  `/api/profiles/:id/image` for another profile's picture. `/api/2fa/setup` is admin-only. The simulation calls all 14
  as a guest and gets 403 for each.
- **IDOR.** Every per-profile route (progress, ratings, My List, Continue, notifications, push subscriptions, the
  ledger export and import, Live TV favourites and recordings) reads `session.userId` and the user's own Jellyfin
  token. None takes a profile id from the client, except the admin routes and `profiles/:id/{image,app-pin}`.
  `app-pin` needs that profile's Jellyfin password, and `image` needs to be self or admin. `/api/playback/report`
  ignores play sessions the profile doesn't own (`ProgressService.report` checks the owner; `warmOwners` checks the
  session).
- **Image proxy.** Only `tmdb:` (fixed sizes and a file name), `jf:<id>:<type>:<tag>:<w>` and `jfu:<id>:<tag>` match,
  with strict regular expressions, so no other URL can be fetched (no SSRF). Signed URLs are required, widths come from
  a whitelist, and responses carry `CSP: sandbox` and `nosniff`. Web Push endpoints are restricted to the browser
  vendors' push services over HTTPS.
- **The client address.** Forwarding headers are believed only from `TRUSTED_PROXIES`. Otherwise the rightmost
  untrusted X-Forwarded-For entry counts. In the simulation, a Tailscale client forging `X-Forwarded-For: <LAN IP>` is
  still capped at 8 Mbps, and so is a forged entry to the left of the real address via NPM.
- **The tunnel.** `TUNNEL_STREAMING=block` refuses `/api/play` and `/api/stream` when `cf-ray` or `cf-connecting-ip` is
  present. A client can add these headers but not remove them, so forging them only adds restrictions.
- **Service worker.** `/api/*` and media are never cached. Only the app shell and hashed assets are, so a shared device
  keeps no other profile's data in Cache Storage. API answers are `Cache-Control: private, no-cache`.
- **CORS.** Off unless `CORS_ORIGINS` is set. It allows only the listed origins, never with credentials. Cast receiver
  origins are allowed for `/api/stream/*` GETs only.

## Remote access recommendation

1. **Video and full use from outside the home: Tailscale, not the tunnel.** Share only the NAS node with guests
   (admin console → Machines → Share). Add an ACL so that shared users reach **only NPM's 443**
   (`192.168.12.90:443`), not Jellyfin `:8096`, the arr UIs, TrueNAS or Proxmox:
   ```jsonc
   // tailnet policy file
   "grants": [{ "src": ["autogroup:shared"], "dst": ["192.168.12.90/32"], "ip": ["tcp:443"] }]
   ```
   Guests know their Jellyfin user name and PIN, which is their Jellyfin password. If Jellyfin `:8096` is reachable,
   they can bypass every BFF rule (request budgets, the kids certification check, the screen limit) and use
   Jellyfin's own API directly.
2. **The Cloudflare Tunnel (`cinema.evsiu.com` without Tailscale): Cloudflare Access in front, always.** Use one
   Access application for `cinema.evsiu.com` with email OTP (or an IdP), a session of 24 h or less, and a policy listing
   the household's and guests' emails. Then set `CF_ACCESS_TEAM_DOMAIN` and `CF_ACCESS_AUD` on the BFF so it verifies
   the JWT itself (F7). **Don't add a Bypass policy.** The TV apps don't need the tunnel: they're on the LAN or on
   Tailscale. If a bypass ever becomes unavoidable, scope it to a path that has no PIN-less profiles behind it, and keep
   `REQUIRE_ACCESS_ON_TUNNEL=true` so the profile picker and sign-in stay refused on that path.
3. **Keep `TUNNEL_STREAMING=block`** (the default). Video through the tunnel breaks Cloudflare's terms and rides the
   18 Mbps upload.
4. **Don't publish `jellyfin.evsiu.com`** (`JELLYFIN_PUBLIC_URL`) through the tunnel. If it exists for Swiftfin or
   Infuse, keep it LAN/Tailscale-only in NPM, with an access list allowing `192.168.12.0/24` and `100.64.0.0/10`.
5. **Trusted proxies: exactly NPM.** `deploy/compose.yml` already uses `${NPM_IP}/32,127.0.0.0/8`.
   `deploy/truenas/compose.yml` and `install.sh` also list `172.16.0.0/12`, which trusts **every container** on every
   Docker bridge: a compromised container could forge `X-Forwarded-For` / `CF-Connecting-IP` and pick its client
   address. Narrow it to NPM's address (and cloudflared's fixed address, if cloudflared talks to the BFF directly,
   which it shouldn't: tunnel → NPM only).
6. **NPM real_ip** (SECURITY.md §"NPM real_ip fix"). The `server_proxy.conf` step, which overwrites `X-Forwarded-For`,
   `X-Real-IP` and `CF-Connecting-IP` with `$remote_addr`, is **required**, not optional. Without it a LAN or Tailscale
   client can send `CF-Connecting-IP: <anything>` through NPM. The BFF believes it, which only marks the request as
   tunnel (more restricted), but it lets the client rotate the address the sign-in and invite rate limits see.
7. **2FA and secrets.** Keep `REQUIRE_ADMIN_2FA=true`. Back up `/cache/.url-secret` (or set `URL_SIGNING_SECRET`)
   separately from the state database, because it unlocks the sealed tokens, PINs and TOTP secrets.

## To configure on the NAS

| Where | What |
|---|---|
| evsiu-cinema env (`.env`) | `CF_ACCESS_TEAM_DOMAIN=<team>` and `CF_ACCESS_AUD=<AUD tag>` (Zero Trust → Access → Applications → cinema.evsiu.com → Overview). `ALLOWED_HOSTS=` only if you open the app under a name other than `cinema.evsiu.com`, an IP or `*.ts.net` (e.g. `nas.local`). Optional: `EPISODE_GET_DAILY` (default 20), `EPISODE_GET_4K=all`, `WATCH_TOGETHER_SCOPE=all`, `CSP` (`off` / a custom policy). |
| evsiu-cinema env (TrueNAS app) | `TRUSTED_PROXIES=192.168.12.90/32,127.0.0.0/8` (drop `172.16.0.0/12`) |
| NPM | `/data/nginx/custom/http_top.conf` (`set_real_ip_from <cloudflared>/32; real_ip_header CF-Connecting-IP;`) and `/data/nginx/custom/server_proxy.conf` (overwrite `X-Forwarded-For` / `X-Real-IP` / `CF-Connecting-IP` with `$remote_addr`), as in SECURITY.md. The cinema proxy host forwards `X-Forwarded-Proto` (the default), so HSTS turns on. |
| Cloudflare Zero Trust | An Access application for `cinema.evsiu.com` (email OTP, session ≤ 24 h, no Bypass). Tunnel public hostnames point to NPM only. |
| Tailscale | A grant for shared users to `192.168.12.90:443` only. Subnet-router SNAT check (RUNBOOK §8.5.3): if Tailscale clients show as a `192.168.12.x` address, keep that address out of `LAN_CIDRS`. |
| Jellyfin dashboard | Don't publish `:8096` beyond the Docker network, LAN and Tailscale. Users → each guest → "Maximum failed login attempts" = 5 (Jellyfin's own lockout for direct logins). |

## Residual risks

- **Stream links are bearer URLs.** A link is bound to one item and one session, slides for 8 h, and dies with its
  session. Anyone the URL is passed to can play that item meanwhile. Google Cast needs it that way.
- **The session id is in `localStorage`.** That is the cost of header-based auth: any XSS steals it. The CSP makes XSS
  much harder. There is idle expiry only (`SESSION_IDLE_DAYS=30`), no absolute session lifetime, and no "sign out my
  other devices" button for non-admins (the admin's PIN change does it).
- **The admin role is a snapshot** taken at sign-in. Demoting an admin in Jellyfin's dashboard takes effect at that
  profile's next sign-in.
- **Guests can choose "no PIN"** in the invite flow (the UI offers it). Anyone at the picker can then open that profile
  (LAN, Tailscale, or Access-authenticated tunnel users). Consider asking guests to set a PIN.
- **4-digit PINs are the Jellyfin password.** The BFF's lockout protects the BFF path only. Direct Jellyfin access is
  why Jellyfin must stay unreachable for guests (recommendation 1).
- **`Origin: null` writes are allowed** for the file:// TV apps. A sandboxed iframe can produce the same origin, but it
  has no session header to send.
- **Watch Together circles are coarse.** Household vs. per-invite: a guest can't join the admin's group unless
  `WATCH_TOGETHER_SCOPE=all`. Jellyfin's SyncPlay itself still lets any user who logs in to Jellyfin directly see all
  groups.
- **DVR timers are household-wide** (Jellyfin's model). Adult profiles, guests included, can cancel each other's
  recordings. Kids can't.
- **Profile names can use look-alike characters** (Unicode letters are allowed). Exact names are unique in any case,
  but "Edisоn" with a Cyrillic "о" is a different name.
- **Without `CF_ACCESS_TEAM_DOMAIN` / `CF_ACCESS_AUD`, the tunnel gate is still header presence only.** It is only as
  strong as the Access policy covering every tunnel hostname.
- **A deleted profile's Web Push subscriptions and "notify me" watches** stay until the push service drops them.
  Pushes contain only titles that profile asked about.

## Simulation (`npx tsx scripts/securitysim.ts`)

The real BFF runs with `TRUSTED_PROXIES=192.168.12.90/32`, `LAN_CIDRS=192.168.12.0/24`, `REQUIRE_ADMIN_2FA=true` and
`EPISODE_GET_DAILY=1`, against the contract fakes (Jellyfin, Seerr with quotas, a small Sonarr). The 16 MB film is paced
at 16 Mbps so a stream can be cut while it flows.

```
     area      │ step                                                         │ expected                           │ actual
PASS admin 2FA │ admin signs in with the PIN                                  │ 200                                │ 200
PASS admin 2FA │ admin action before enrolling (REQUIRE_ADMIN_2FA=true)       │ 403 mfa_enrol                      │ 403 mfa_enrol
PASS admin 2FA │ enrol with the authenticator code                            │ 200, verified                      │ 200 verified=true
PASS admin 2FA │ a second admin session without the code                      │ 401 mfa_required                   │ 401 mfa_required
PASS admin 2FA │ the same TOTP code used twice                                │ 400 (each code works once)         │ 400
PASS invite    │ admin creates a one-time invite                              │ 201, XXXX-XXXX-XXXX (60 bits)      │ 201 XXXX-XXXX-XXXX
PASS invite    │ the invite list never shows the code (stored as SHA-256)     │ code absent                        │ absent
PASS invite    │ a guessed code                                               │ valid=false                        │ valid=false
PASS invite    │ redeem picking the admin’s name (any case)                   │ 409                                │ 409
PASS invite    │ guest redeems with a name and PIN                            │ 201, not admin, not kids           │ 201 admin=false kids=false
PASS invite    │ replay the used invite                                       │ 410                                │ 410
PASS invite    │ three people redeem the last use at once                     │ exactly one 201                    │ 1 × 201, others 410/410
PASS invite    │ redeem body asking for admin / more screens                  │ ignored: IsAdministrator=false     │ 201 admin=false screens=2
PASS guest     │ signs in with the PIN                                        │ 200 + session                      │ 200
PASS guest     │ browses Home / a title / search                              │ 200 ×3                             │ 200,200,200
PASS requests  │ guest requests a film within the budget (1)                  │ 200, as its Seerr user             │ 200 seerrUser=102
PASS requests  │ guest’s second film (over the quota)                         │ 403 request_budget                 │ 403 request_budget
PASS requests  │ guest asks for the 4K lane                                   │ 403 (Seerr 4K permission)          │ 403
PASS requests  │ single-episode Gets beyond EPISODE_GET_DAILY=1               │ 200 then 429                       │ 200 then 429
PASS requests  │ automatic pre-warm on title open                             │ 400 (never fetches by itself)      │ 400
PASS stream    │ guest plays a Ready title                                    │ 200 + /api/stream/<opaque token>/… │ 200 /api/stream/<tok>/Videos/aaaa…
PASS stream    │ the stream URL carries no session id / Jellyfin token / API… │ none                               │ none
PASS stream    │ proxy with the guest’s own token                             │ 206, upstream with the guest’s Je… │ 206 guest token
PASS stream    │ the guest’s token for another item                           │ 400                                │ 400
PASS stream    │ path traversal out of /Videos/<item>/ (double-encoded ..)    │ 400                                │ 400
PASS stream    │ a made-up token                                              │ 401                                │ 401
PASS stream    │ the session id used as a stream token                        │ 401                                │ 401
PASS limits    │ a second screen at once (limit 1)                            │ 429 stream_limit                   │ 429 stream_limit
PASS authz     │ guest calls every admin route (14)                           │ 403 ×14                            │ 403 ×14
PASS authz     │ set an app PIN on the kids profile without its password      │ 401                                │ 401
PASS authz     │ progress export holds only the guest’s rows                  │ profile=dddd0000…                  │ own only
PASS authz     │ Watch Together: list / join the household’s group            │ [] and 404                         │ 0 groups, join 404
PASS authz     │ remote-control a session not listed for the guest            │ 404                                │ 404
PASS kids      │ R-rated title page                                           │ 403                                │ 403
PASS kids      │ play a PG-13 film by id                                      │ 403                                │ 403
PASS kids      │ trailer of an R-rated film                                   │ trailer: null                      │ {"trailer":null}
PASS kids      │ request an R-rated film                                      │ 403                                │ 403
PASS kids      │ play a PG film                                               │ 200                                │ 200
PASS sign-in   │ wrong PINs from rotating LAN addresses, then the right one   │ 401 ×5, then 429 (locked 15 min)   │ 401,401,401,401,401,429 → 429
PASS sign-in   │ 12 sign-ins at once from one address                         │ some 429 (10/min per IP)           │ 2
PASS browser   │ cross-origin POST (CSRF-style)                               │ 403 cross_site                     │ 403 cross_site
PASS browser   │ DNS rebinding (foreign Host name)                            │ 421                                │ 421
PASS browser   │ CORS preflight from a foreign origin                         │ no Access-Control-Allow-Origin     │ none
PASS LAN trust │ home LAN client                                              │ no remote cap                      │ 200000000
PASS LAN trust │ Tailscale client (not a proxy) forging X-Forwarded-For: <LA… │ remote cap 8 Mbps                  │ 8000000
PASS LAN trust │ through NPM: forged entry left of the real Tailscale address │ remote cap 8 Mbps                  │ 8000000
PASS tunnel    │ via the Cloudflare tunnel without Access                     │ profiles 403, video off            │ 403, streaming=false
PASS tunnel    │ a signed-in guest plays / streams through the tunnel         │ 403 / 403                          │ 403 / 403
PASS sessions  │ logout ends that session                                     │ 200, then 401                      │ 200, then 401
PASS sessions  │ a session idle for 31 days (SESSION_IDLE_DAYS=30)            │ 401                                │ 401
PASS sessions  │ deleting the guest cuts a stream that is flowing             │ < 16 MB delivered, cut in < 5 s    │ 0.3 MB, closed after 176 ms
PASS sessions  │ admin deletes the guest: API session and stream link         │ 200; then 401 / 401                │ 200; 401 / 401
PASS sessions  │ the deleted guest signs in again                             │ 404                                │ 404
PASS audit     │ the activity log has every security event                    │ 2fa.enrol, invite.create, invite.… │ all present
54/54 passed
```

The Jellyfin and Seerr fakes don't enforce Jellyfin's own parental ratings, Jellyfin's `MaxActiveSessions` or Seerr's
approval workflow. The simulation therefore shows what the BFF enforces by itself. The real services add their own
checks on top.
