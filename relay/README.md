# Watch-party relay

Homes in a watch party (`web/src/party`) never connect to each other. Each one keeps a WebSocket to this relay, which
passes sealed frames between the members of a room. It cannot read them: every frame is AES-256-GCM sealed with the
room key, and that key only travels in the part of the party link after `#`, which browsers never send to a server.

What the relay does (`room.ts`, shared by both versions below):

- one room per random 128-bit room id, at most 12 people;
- frames of at most 4 KB, at most 8 a second per person (bursts of 24); repeated abuse closes the connection;
- every frame gets the relay's order number and clock, so all homes apply moves in the same order;
- connections end after 12 hours.

It stores nothing about a party except, in the Cloudflare version, a frame counter per room.

## Cloudflare (free plan)

`worker.ts` + `wrangler.toml`: a Worker and a SQLite-backed Durable Object with WebSocket hibernation, which the free
plan includes. Deploy from this folder with `npx wrangler deploy` (the first deploy on an account needs one visit to the
dashboard's Workers & Pages page). It answers at `https://evsiu-party-relay.<account>.workers.dev`; set
`PARTY_RELAY_URL=wss://evsiu-party-relay.<account>.workers.dev` in each home's `app.env` and restart the app. A custom
domain works too, but not one behind Cloudflare Access or a LAN DNS rewrite: guests in other homes must reach it directly.
The server only lets pages reach the relay named there (Content-Security-Policy `connect-src`).

GIFs in the party chat (optional): set `KLIPY_API_KEY=<key>` in `app.env` too (a free key from klipy.com/developers).
Searches and the GIF files go through the home's own server (`/api/party/gif` only fetches KLIPY files, into RAM), so
members' devices never contact KLIPY and the CSP stays as it is. Without a key the chat keeps text, reactions and stickers.

## Node (self-hosting, tests)

`node --import tsx relay/node.ts` starts the same relay on `PARTY_RELAY_PORT` (default 8790). The browser tests in
`e2e/party-two-homes.spec.ts` use it with two home servers.
