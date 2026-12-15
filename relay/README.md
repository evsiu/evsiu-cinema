# Watch-party relay

Homes in a watch party (`web/src/party`) never connect to each other. Each one keeps a WebSocket to this relay, which
passes sealed frames between the members of a room. It cannot read them: every frame is AES-256-GCM sealed with the
room key, and that key only travels in the part of the party link after `#`, which browsers never send to a server.

What the relay does (`room.ts`, shared by both versions below):

- one room per random 128-bit room id, at most 12 people;
- frames of at most 4 KB, at most 8 a second per person (bursts of 24); repeated abuse closes the connection;
- every frame gets the relay's order number and clock, so all homes apply moves in the same order;
- connections end after 12 hours.

It stores nothing about a party except, in the Cloudflare version, a frame counter per room, and the sealed invites behind
short links until they expire (below).

## Cloudflare (free plan)

`worker.ts` + `wrangler.toml`: a Worker and a SQLite-backed Durable Object with WebSocket hibernation, which the free
plan includes. Deploy from this folder with `npx wrangler deploy` (the first deploy on an account needs one visit to the
dashboard's Workers & Pages page). It answers at `https://evsiu-party-relay.<account>.workers.dev`; set
`PARTY_RELAY_URL=wss://evsiu-party-relay.<account>.workers.dev` in each home's `app.env` and restart the app. A custom
domain works too, but not one behind Cloudflare Access or a LAN DNS rewrite: guests in other homes must reach it directly.
The server only lets pages reach the relay named there (Content-Security-Policy `connect-src`).

## Short party links

A party invite is long (relay, room id, room key, title), so the inviting screen seals it on the relay under a 12-character
code and shares `https://<relay>/<code>` instead (`shared/partyLink.ts`, `relay/links.ts`). The relay keeps only the
sealed text, under an id derived from the code, and deletes it when the invite expires (12 hours); it can't open it,
because the key also comes from the code. The link opens the relay's own landing page (`relay/landing.ts`): no sign-in,
no account. It shows whose party and which title, asks once for the friend's own evsiu Media address (remembered in that
browser) and sends them to its join page. A short code also works pasted into Settings > Join with a link.

The relay's address must stay public (not behind Cloudflare Access), or friends get a sign-in page instead of the party.
`PARTY_LINK_URL=https://party.example.com` in `app.env` makes links start with a shorter custom domain that points at
the same Worker (it needs the same rule: no Access in front of it, no LAN DNS rewrite). Without it, links use the relay's
own `https://…workers.dev` address.

GIFs in the party chat (optional): set `KLIPY_API_KEY=<key>` in `app.env` too (a free key from klipy.com/developers).
Searches and the GIF files go through the home's own server (`/api/party/gif` only fetches KLIPY files, into RAM), so
members' devices never contact KLIPY and the CSP stays as it is. Without a key the chat keeps text, reactions and stickers.

## Node (self-hosting, tests)

`node --import tsx relay/node.ts` starts the same relay on `PARTY_RELAY_PORT` (default 8790). The browser tests in
`e2e/party-two-homes.spec.ts` use it with two home servers.
