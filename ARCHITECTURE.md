# Architecture

Two pieces, deployed apart (`deploy/game.conf`):

- **The page**, static, at https://falsealarm.io (Cloudflare Pages). Vite builds it into `build/` with relative asset
  paths (`base: "./"`), so it works at any path. It opens one WebSocket to the server named by `VITE_SOCKET_URL`, baked
  in at build time; unset, it talks to its own origin.
- **The server**, `crates/fa-server`: Rust on kitten's room host (kitten-net, `kitten_net::rooms`), at
  `wss://false-alarm.<RT_DOMAIN>/ws` on realtime-1 (port 7102), a static musl binary cross-built on the Mac. It serves
  the socket, `GET /health` and kitten's `/metrics` (loopback only); `ALLOWED_ORIGINS` limits which pages may connect.

## Development

| port | what | command |
| --- | --- | --- |
| 7104 | Vite's dev server, the page with hot reloading | `pnpm devfrontend` |
| 3001 | the server (release build; restart it after a server change) | `pnpm devbackend` |
| 7198 | the server under the bots, `bots sockets` | `pnpm bots sockets --server <target>/release/fa-server --port 7198` |
| 7199 | the server for the browser checks (Playwright, `scripts/check-page.mjs`, the screenshot scripts) | |

`pnpm devfrontend` sets `VITE_SOCKET_URL=http://127.0.0.1:3001`, so the page connects to the dev server across origins;
with `ALLOWED_ORIGINS` unset the server accepts any origin. Port 7104 is the frontend's, not 5000, which macOS's AirPlay
Receiver holds. Cargo runs through `node scripts/cargo.mjs` (`pnpm cargo -- …`), which keeps the target folder outside
the checkout.

## The wire

`wire.schema.json` is the protocol (kitten-wire); `pnpm wire` generates `src/client/wire.ts` and
`crates/fa-server/src/wire.rs` from it, and a test fails when they are stale. One binary message per WebSocket frame:

- **Hello** names the game (`''` makes one with a fresh four-character code) and carries the tab's resume token.
  **Welcome** gives the phone its seat, its token, the code, the server's time and build, and the state every phone
  shares (JSON: lobby settings, score, the round's timer in server ms, how many are in) at a version. **Patch** is each
  change to that state, a JSON merge patch from the version before (kitten-wire's `detail::diff`; `src/client/patch.js`
  applies it), sent once to every phone.
- **Hand** (the phrase this phone shouts and its four buttons) and **Tally** (its result when a round ends) go to one
  phone only.
- Up: **Ready**, **Tap**, **Categories**, **AddList**, **UpdateList**, **RemoveList**, **Ping**. **Refused** answers a
  request the server won't take with the reason the page shows. **NoGame**, **Full** and **BadVersion** turn a Hello
  away; **Waiting** follows the Welcome of a phone in a round it wasn't dealt into (it plays the next); **Replaced** tells
  a connection a newer one with its token (a duplicated tab) took its seat; **Restarting** comes before a restart's close.

## The page

`src/index.jsx` mounts `src/client/App.jsx`. `api.js` turns the link's messages into App's state. `net.js` is the link:
kitten's `ResumeLink` (`kitten/web/reconnect.ts`) keeps the socket through drops and restarts with its resume token
(sessionStorage, per tab), shows kitten's notice (`LinkNotice.jsx`), gives up after two minutes with a Retry, pings every
15 s (kitten-net closes a quiet socket after 30 s, and the Pongs give the clock skew for the round's bar), and sends what
the page asked for while it was down after the next Welcome. A server of another build reloads the page at its next
break (`link.js`). The service worker (`public/service-worker.js`) is network-first for HTML (each fresh page prunes the cached
scripts and styles it no longer names), answers an uncached asset offline with a network error, and never touches the
server's origin.

## The server

A game is a room (`crates/fa-server/src/lib.rs`, `Game`); the rules apart from the room are `game.rs` (the phrases from
`src/phrases.json`, categories, list checks, the deal, the round's time). Rooms are event-driven: nothing ticks. A
message is handled when it arrives; a running round's only timer is its end (`Schedule::At`), which a right tap moves
and a wrong one brings closer, and the room wakes once when it comes. Between rounds a game costs nothing, and with no
round running anywhere the server parks until a message.

The host keeps the seats: a phone that drops keeps its seat (and its hand in a round) for ten minutes and comes back with
its token (even while the server still holds its old, dead socket: the newest connection takes the seat, and the old
one hears Replaced, and the page says the game is open in another tab); a seat that lapses leaves the round, and its lists belong to nobody. A tap counts only on a phrase the
phone holds: a stale one (the second of a double tap) is ignored. A room with no seats left closes (a
running round keeps it until its end). On SIGTERM (a deploy, a reboot) the server tells every page it is restarting,
hands every game with its seats to the next process through `$DATA_DIR/handoff.bin` and exits 0; the next process
restores them and moves each running round's end on by the time it was away (`Room::restored`), so the outage isn't
the players'.

Limits, each counted (`/metrics`):
- **A game holds 50 phones** (Sterling, 2026-12-08: every timeline game's room holds 50, well above practical use). The
  51st gets Full and the page says the game is full (`kitten_room_full_total`). `crates/fa-server/tests/room.rs` deals a
  round to 50; `src/client/__tests__/net.test.mjs` puts 50 real links in one game and refuses the 51st.
- **1,000 games** at once (`max_rooms`; past it a new game is Full).
- **A new phone during a round** gets a seat and Waiting (`false_alarm_waiting_total`), as does one back with its token that
  was away at the deal: the page says it is in the next round, and the next Ready deals it in. One dealt in gets its hand.
- **Lists:** five a game, 100 phrases of 40 characters, names of 24 (`game.rs`; refusals in `false_alarm_refused_total`,
  with the reason to the page). The page's `savedLists.js` checks the same limits first.
- **kitten-net's input budget** per connection, its per-address connection cap (`--max-conns-per-ip 64`) and its frame
  size cap.
