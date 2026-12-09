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
plan includes. Deploy from this folder with `npx wrangler deploy`, add a custom domain (for example
`party.evsiu.com`), then set `PARTY_RELAY_URL=wss://party.evsiu.com` in each home's `app.env` and restart the app.
The server only lets pages reach the relay named there (Content-Security-Policy `connect-src`).

## Node (self-hosting, tests)

`node --import tsx relay/node.ts` starts the same relay on `PARTY_RELAY_PORT` (default 8790). The browser tests in
`e2e/party-two-homes.spec.ts` use it with two home servers.
