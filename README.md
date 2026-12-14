# False Alarm

A party game for three or more people in one room, live at https://falsealarm.io. Each player gets a phrase to
shout and buttons for everyone else's phrases; when you hear one, you tap it. The timer shortens as the score rises,
and a wrong tap costs double.

- **The page** (`src/client`, entry `index.html` and `src/index.jsx`): React 18, built by Vite (`vite.config.mjs`)
  into `build/`. kitten's QR code is imported straight from the submodule (`kitten/web/qr/qr.ts`), and so is its
  reconnecting link (`kitten/web/reconnect.ts`).
- **The server** (`crates/fa-server`): Rust on kitten's room host, event-driven, all state in memory, handed to the next
  process on a restart. `ARCHITECTURE.md` has the rest, the wire included.
- **kitten** is a git submodule at `kitten/` (`git submodule update --init`): the room host, the wire, the deploy,
  metrics and the QR encoder.

## Running it

Needs Node 24, pnpm and Rust.

```sh
pnpm install
pnpm devbackend      # the server on 127.0.0.1:3001 (release build; restart it after a server change)
pnpm devfrontend     # the page on http://localhost:7104, hot reloading, talking to 3001
```

## Settings at build time

Vite reads these from the environment (only `VITE_*` names reach the page):

| name | what |
| --- | --- |
| `VITE_SOCKET_URL` | the realtime server's origin; unset, the page's own origin |
| `VITE_BUILD_ID` | this page's build, checked against the server's: a page of another build reloads at its next break (`src/client/link.js`); default `dev` |

The deploy sets both (`deploy/game.conf`, `CLIENT_BUILD`). The server reads `ALLOWED_ORIGINS`, `BUILD_ID` and
`DATA_DIR` from its environment (`crates/fa-server/src/main.rs`).

## Tests

```sh
pnpm test            # the server's Rust tests, its release build, Vitest (the page in jsdom), and node:test (the
                     # page's link against the real binary, the wire code's freshness)
pnpm test:jsdom      # Vitest only
pnpm test:net        # node:test only (needs the release build)
```

The browser checks run headless in a broker lease. Playwright builds and serves the page on port 7104 and starts the
real server on port 7199.

```sh
node kitten/devtools/broker.ts run --need gpu-browser@local --expect 30 -- node scripts/check-page.mjs
node ~/Projects/kitten/devtools/broker.ts run --need gpu-browser@local --expect 120 -- npx playwright test
```

`scripts/check-page.mjs` is two phones through a round and a server restart (about 2 s); with
`CHECK_URL=https://falsealarm.io` it plays the same round against the live site, without the restart.
`tests/game.spec.cjs` covers three players, the categories panel, and custom lists. Set `LIVE_URL` to run
`tests/live.spec.cjs` against a deployed page. Outside the broker, run `npx playwright install chromium` once to use
Playwright's bundled Chromium.

Capacity: `pnpm bots stepped` (in-process, held clock) or `pnpm bots sockets --server <target>/release/fa-server --port
7198`: 50 phones in one game, one right tap a second (`--every-ms`). The numbers are in kitten's
`docs/server-scorecard.md`.

## Deploying

`deploy/deploy.sh plan` (kitten's game deploy): the page to Cloudflare Pages at falsealarm.io, the server to realtime-1
on port 7102 as a native binary (`RUNTIME=native`). See the comments in `deploy/game.conf`.
