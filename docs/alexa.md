# Alexa and voice control

Status: built, **off by default**, not yet tested against real Amazon accounts or a real Fire TV (this was written without access to either).

## In three lines

1. **Not possible for this app:** showing up as a source in Fire TV search, or "Alexa, play Severance" with no skill name, resolving to our app. Both need Amazon's Video Skills Kit and catalog programs. Amazon says new partners are not being onboarded, and catalog integration is for select partners only.
2. **Possible and built:** "Alexa, ask *home cinema* to play Severance season 2 episode 3" (a private custom skill in your own developer account, hosted by our server), from an Echo or the Fire TV voice remote. Plus pause / resume / rewind / fast-forward / next / previous / restart on the Fire TV remote while a video plays (media session + the Amazon permission).
3. **You do:** one Cloudflare rule, five env vars, one skill in the Alexa developer console, one link in the Alexa app. No AWS account, no cost.

## 1. What Amazon allows (research, 2026-11-03)

| Question | Finding | Source |
|---|---|---|
| Can a private app join the Video Skills Kit (search/play by voice, "open <app>")? | The app-only integration page says "No new partners will be onboarded to Video Skills Kit (VSK)". Explicit app targeting needs catalog integration and Live App Testing or production status. App-name aliases are set by an Amazon representative. Native Android only (our player is native, the UI is a WebView). | [Known limitations, app-only](https://developer.amazon.com/docs/video-skills-fire-tv-apps/known-limitations-app-only.html) |
| The older cloud-side VSK (Lambda + catalog)? | Marked deprecated: "no longer supported for new integrations". Needs the catalog (XML in S3), Amazon Device Messaging and the Alexa Client Library. | [Cloudside overview](https://developer.amazon.com/docs/video-skills-fire-tv-apps/integration-overview-cloudside.html) |
| Fire TV universal search / catalog? | "Catalog integration is available to select partners only." EMBER XML catalog in an S3 bucket, Amazon runs matching and approves before production. No self-serve path. | [Catalog integration overview](https://developer.amazon.com/docs/catalog/ember-catalog-integration-overview.html) |
| Options to voice-enable a Fire TV app | VSK (launch, search, play, transport), **Media Session** (play/pause/rewind etc., "doesn't support app launch or search"), In-App Voice Scrolling and Selection (enabled by Amazon manually). | [Voice-enable your app](https://developer.amazon.com/docs/fire-tv/voice-enable-your-app-and-content.html) |
| In-app transport by voice | Supported commands: play (also "resume"), pause (also "stop"), fast-forward, rewind (10 s default), next, previous, restart. Needs the manifest permission `com.amazon.permission.media.session.voicecommandcontrol` (not needed on Fire OS 14+) and a MediaSession callback implementing `onPlay/onPause/onSkipToNext/onSkipToPrevious/onSeekTo`; relative seeks arrive as an absolute `onSeekTo`, restart as a seek to 0. The page does not say whether sideloaded apps are covered. | [MediaSession on Fire TV](https://developer.amazon.com/docs/fire-tv/mediasession-api-integration.html), [app-only MediaSession step](https://developer.amazon.com/docs/video-skills-fire-tv-apps/integrate-with-mediasession-app-only.html) |
| Do custom skills work on Fire TV? | The Fire TV Cube post says most skills work there as is, and that if a Fire TV app has a name like your skill's, the app wins ("Alexa, open CNN Skill"). **Nothing found for the Fire TV Stick specifically.** | [Fire TV Cube post](https://developer.amazon.com/blogs/alexa/post/59ea560d-a66e-4845-88ee-d803b061cc40/enhance-your-skills-for-fire-tv-cube-a-new-amazon-device-where-your-skil) |
| "Alexa, open <sideloaded app>" | A Kodi forum thread reports it works for Netflix/Prime/iPlayer but not for Kodi, guessing the app must be "voice aware". One unanswered post, not proof. | [Kodi forum](https://forum.kodi.tv/showthread.php?tid=380050) |
| Hosting a custom skill on our own HTTPS server | Port 443, a certificate from a trusted CA whose SAN has the domain; verify `SignatureCertChainUrl` (https, `s3.amazonaws.com`, path `/echo.api/`, port 443), the chain (unexpired, SAN `echo-api.amazon.com`), `Signature-256` over the raw body, and reject a `request.timestamp` more than 150 s off. | [Host a custom skill as a web service](https://developer.amazon.com/docs/alexa/custom-skills/host-a-custom-skill-as-a-web-service.html) |
| Account linking | Authorization code grant: the Alexa app opens our authorization URI with `state, client_id, response_type, scope, redirect_uri`; Alexa POSTs `grant_type=authorization_code, code, client_id, client_secret, redirect_uri` (form-encoded) to our token URI; refresh tokens recommended. | [Standard account linking](https://developer.amazon.com/es-MX/docs/alexa/account-linking/standard-account-linking.html) |

**Not verified (I could not fetch these pages from here):** that a skill in the *Development* stage works on the Echo and Fire TV registered to your own Amazon account without certification (this is how Alexa skill development normally works, but check it in step 3 below), the exact list of Alexa Redirect URLs (the console shows them; the server accepts the three documented hosts, or an exact list in `ALEXA_REDIRECT_URIS`), and whether the Fire TV Stick 4K (2018) routes "ask <skill> to ..." from the voice remote to custom skills.

## 2. Feasible vs not, bluntly

| You said | Verdict |
|---|---|
| "Alexa, play Severance" and it opens evsiu Media | **No.** Without the skill name Alexa uses its own catalog (Prime, Netflix, partners). No self-serve way to register a private app. |
| Our app listed as a source in Fire TV search | **No.** Catalog program, select partners only. |
| "Alexa, open evsiu Media" | **Maybe.** The app is a normal Leanback app so the launcher lists it; whether the voice remote launches a sideloaded app by name is unconfirmed (see the Kodi report). Try it. Nothing here can make it work. |
| "Alexa, ask home cinema to play Dune" (Echo or Fire TV remote) | **Yes, built.** Echo: expected to work. Fire TV Stick remote: expected, untested. |
| Pause / resume / rewind / fast-forward / next / previous / restart by voice while watching | **Yes, built** (media session + Amazon permission). Whether Fire OS honours it for a sideloaded app is not stated by Amazon; test with "Alexa, pause". |
| Echo starts it on the TV | **Partly.** The skill queues the command and the TV app picks it up within 4 s **if evsiu Media is open on the TV** (home screen or paused). It cannot wake the TV or launch the app. |
| Android TV / Google TV voice search ("play Dune" to Google Assistant) | **Plumbing only.** `SEARCH` / `MEDIA_PLAY_FROM_SEARCH` intent filters route to the same resolver. No global-search content provider (Fire OS ignores it, and you have no Google TV device yet). |

## 3. How it works

```
Echo / Fire TV remote
   "ask home cinema to play Severance season 2 episode 3"
        |  Alexa cloud (speech -> intent PlayTitleIntent{query})
        v
POST https://media.evsiu.com/alexa/skill      <- Cloudflare Access bypass for /alexa/* only
   verify cert URL + chain + signature + timestamp + skill id + replay + rate limit
   access token -> profile (OAuth account linking)
   parseSpoken -> search as that profile -> rankTitles/pickTitle -> check season/episode exists
   queue {play, titleId, episodeId}  and answer "Playing Severance season 2 episode 3."
        |
        v   (TV app, WebView, every 4 s: GET /api/voice/pending with the profile's own session)
VoiceBridge -> /play/<id>?episode=<id> -> native Media3 player (media session: Alexa transport)
```

Ambiguity: an exact title with one match plays. Two different exact matches ("Dune" 1984 and 2021) play at once only if you said the kind ("the movie") or year, or one is at least 2.5 times as popular; otherwise Alexa asks "Which one? 1, Dune, the 1984 movie. 2, ..." and you answer "the first one" / "2021" / "the series". A fuzzy match (misheard title) is asked about, not played. "Season 9" of a two-season show is answered, not played.

Files: `shared/voice-match.ts` (parser + ranker), `server/src/voice/alexa.ts` (skill, linking, queue), `server/src/voice/alexa-verify.ts` (Amazon's request checks), `web/src/voice/*` (poller, `/voice` route, Settings row), `clients/android-tv/core/.../VoiceLink.kt` (intents, media session actions), `docs/alexa-interaction-model.json`.

## 4. What you do (about 30 minutes)

### a. Let Alexa reach one path (Cloudflare)
`media.evsiu.com` is behind Cloudflare Access, which Alexa cannot pass. In Zero Trust > Access > Applications, add a second application for `media.evsiu.com` with path `alexa/*` and a **Bypass** policy (Everyone). Nothing else changes: the rest of the site stays behind Access. The `/alexa/*` endpoints stay inert until step b.

### b. Server settings (compose env, then restart the container)
```
PUBLIC_URL: https://media.evsiu.com
ALEXA_ENABLED: "1"
ALEXA_SKILL_ID: amzn1.ask.skill.<from step c>
ALEXA_CLIENT_ID: evsiu-alexa
ALEXA_CLIENT_SECRET: <openssl rand -base64 24>
ALEXA_LINK_PASSPHRASE: <something only you know>
```
Until all four secrets are set the endpoints do not exist (404). Settings > Voice (Alexa) in the app, or `GET /api/alexa/status`, says what is missing.

### c. Create the skill (developer.amazon.com/alexa/console/ask, free account = your Amazon login)
1. Create skill > name "Home Cinema" > Custom > **Provision your own** > Start from scratch.
2. Build > Interaction Model > JSON Editor: paste `docs/alexa-interaction-model.json` > Save, Build. (Invocation name "home cinema"; pick another if you like, two words, and avoid names of Fire TV apps.)
3. Build > Endpoint: **HTTPS**, Default region `https://media.evsiu.com/alexa/skill`, certificate type "My development endpoint has a certificate from a trusted certificate authority". Copy the Skill ID into `ALEXA_SKILL_ID` (step b).
4. Build > Account Linking: Auth Code Grant. Authorization URI `https://media.evsiu.com/alexa/link`, Access Token URI `https://media.evsiu.com/alexa/token`, Client ID and Secret from step b, scheme "HTTP Basic" or "credentials in the request body" (both work), scope `media`. Save.

### d. Link and try
1. Alexa app on your phone > More > Skills & Games > Your Skills > Dev > Home Cinema > Enable to use. It opens our page: enter the passphrase, the profile name (and PIN if it has one). Kids profiles cannot be linked unless `ALEXA_ALLOW_KIDS=1`.
2. Leave evsiu Media open on the TV. Say "Alexa, ask home cinema to play Low Tide" (any title in your library). Also try "Alexa, open home cinema" on the Fire TV remote to learn whether the Stick routes custom skills.
3. If the Echo or Fire TV is on a different Amazon account than the developer account, a Development-stage skill will not be available to it. Use the same account.

### e. Check the Fire TV transport
Play something, then hold the remote's Alexa button: "pause", "resume", "rewind 30 seconds", "next episode", "start over". `adb shell dumpsys media_session` should list `evsiu-player` with the actions.

### f. Try the deep links (no Alexa needed)
`adb shell am start -a android.intent.action.VIEW -d "evsiu://play?q=dune" com.evsiu.cinema.tv` (also `evsiu://resume`, `evsiu://next`, `evsiu://search?q=dune`, `evsiu://play?title=Dune&type=movie&year=2021`). Any app on the TV can send these; they only open a page inside the web app.

## 5. Security and privacy

- Endpoints exist only when configured. `POST /alexa/skill` refuses (400, no detail) anything failing Amazon's signature, certificate, 150 s timestamp, skill-id or replay (request id) checks, and is rate-limited (120/min). Request bodies are capped at 64 KB.
- Linking needs the passphrase **and** the profile name (the page never lists profiles), the PIN when the profile has one, 6 attempts/min/IP, every attempt in the audit log (`alexa.link`). Redirect URIs must match Alexa's hosts (or your exact list). Authorization codes live 5 minutes and work once; only SHA-256 hashes of access (1 h) and refresh (1 year) tokens are stored.
- The skill sees only what that profile sees (search runs as the profile; kids profiles keep their certification filter). Spoken answers contain only the title the speaker asked for, never lists of the library. Alexa's cloud does receive what you say and the answers; the skill ID and tokens are the only secrets involved.
- Unlink: Settings > Voice (Alexa) > Unlink, or disable the skill in the Alexa app (tokens then expire unused).
- Exposure: one extra public path on `media.evsiu.com`. Any `evsiu://` link only opens a page in the web app (ids are charset-checked), but any app on the TV may send one.

## 6. Costs and risks

- Cost: free. No AWS (the endpoint is our own HTTPS server), no Lambda, no Amazon fee for a skill that stays in Development.
- A Development-stage skill is not published and cannot be shared outside your account; certification would need a store listing, privacy policy and an invocation name that passes review. Not needed for personal use.
- The TV must have evsiu Media open to receive the command (a Fire TV Stick may kill the app in the background). Commands expire after 2 minutes. While a video is playing, new voice requests wait (the poller pauses on `/play`); ask after exiting.
- Untested on real Amazon accounts and devices. Highest uncertainty: Fire TV Stick routing to custom skills, and sideloaded apps getting media-session voice control.
- Amazon can change or retire any of this; the VSK pages already say it is closed to new partners.

## 7. Not built, on purpose

Video Skill API (closed to new partners), Fire TV catalog / universal search (select partners), In-App Voice Scrolling (Amazon enables it by hand), Android TV global-search content provider (no device to test, ignored by Fire OS), `com.amazon.voice.supports_background_media_session` (would oblige us to honour commands without audio focus), transport intents in the skill (the media session already covers the Fire TV remote; an Echo cannot pause our player without a second push channel).
