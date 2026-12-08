# Architecture

Two pieces, deployed apart (`deploy/game.conf`):

- **The page**, static, at https://falsealarm.io (Cloudflare Pages). Vite builds it into `build/` with relative asset
  paths (`base: "./"`), so it works at any path. It opens a socket.io connection to the server named by
  `VITE_SOCKET_URL`, baked in at build time; unset, it talks to its own origin.
- **The server**, `src/server/server.js`: socket.io 4 on `node:http`, at `https://false-alarm.<RT_DOMAIN>/socket.io/`
  on realtime-1 (port 7102), bundled by esbuild into one CommonJS file (`scripts/bundle-server.mjs`). It serves only
  socket.io, `GET /health` and kitten's metrics; `ALLOWED_ORIGINS` limits which pages may connect.

## Development

| port | what | command |
| --- | --- | --- |
| 7104 | Vite's dev server, the page with hot reloading | `pnpm devfrontend` |
| 3001 | the server, restarted on save | `pnpm devbackend` |

`pnpm devfrontend` sets `VITE_SOCKET_URL=http://localhost:3001`, so the page connects to the dev server across
origins; with `ALLOWED_ORIGINS` unset the server accepts any origin. Port 7104 is the frontend's, not 5000, which
macOS's AirPlay Receiver holds. Replit's webview still gets it on external port 5000 (`.replit` `[[ports]]`).

## The page

`src/index.jsx` mounts `src/client/App.jsx`. `api.js` owns the socket: socket.io's own reconnection with kitten's
backoff, kitten's connection notice (`link.js`, `LinkNotice.jsx`), a round held while the server restarts, and a
reload into a new build at the next break (`VITE_BUILD_ID` against the server's `kitten:build`). The service worker
(`public/service-worker.js`) is network-first for HTML and never touches the server's origin.

## The server

`GameManager`, `PlayerManager`, `Game` and `Player` hold all state in memory; idle games and players are swept. On
SIGTERM (a deploy, a reboot) the server writes its games to `$DATA_DIR/handoff.json` and the next process picks them
up (`handoff.js`, kitten's `server-node/restart.mjs`), so players carry on where they were.

Limits:
- **A game holds 50 players** (`socketHandlers.js` `MAX_PLAYERS`; Sterling, 2026-12-08: every timeline game's room holds
  50, well above practical use). The 51st page gets `gameFullError` and says the game is full; the server counts it in
  `false_alarm_game_full_total`. `src/server/__tests__/roomCap.test.js` runs 50 bots through a round.
- **kitten's ingest budget** (`kitten/server-node/ingest.mjs`, kitten's README "Input"): 60 messages a second per
  connection, a burst of 120. Past it a message is dropped unhandled (`kitten_messages_dropped_total{reason="rate"}`);
  a sustained flood is disconnected (`kitten_closes_total{reason="flood"}`).
- socket.io drops a message over 24 KB before parsing it (`maxHttpBufferSize`).
