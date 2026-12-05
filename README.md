# False Alarm

A party game for three or more people in one room, live at https://falsealarm.io. Each player gets a phrase to
shout and buttons for everyone else's phrases; when you hear one, you tap it. The timer shortens as the score rises,
and a wrong tap costs double.

- **The page** (`src/client`, entry `index.html` and `src/index.jsx`): React 18, built by Vite (`vite.config.mjs`)
  into `build/`. kitten's QR code is imported straight from the submodule (`kitten/web/qr/qr.ts`).
- **The server** (`src/server`): socket.io 4 on plain `node:http`, all state in memory, handed to the next process
  on a restart (`src/server/handoff.js`). `ARCHITECTURE.md` has the rest.
- **kitten** is a git submodule at `kitten/` (`git submodule update --init`): the deploy, the restart handoff,
  metrics and the QR encoder.

## Running it

```sh
pnpm install
pnpm devbackend      # the server on 3001, restarted on save
pnpm devfrontend     # the page on http://localhost:7104, hot reloading, talking to 3001
```

## Settings at build time

Vite reads these from the environment (only `VITE_*` names reach the page):

| name | what |
| --- | --- |
| `VITE_SOCKET_URL` | the realtime server's origin; unset, the page's own origin |
| `VITE_BUILD_ID` | this page's build, checked against the server's: a page of another build reloads at its next break (`src/client/api.js`); default `dev` |

The deploy sets both (`deploy/game.conf`, `CLIENT_BUILD`). Until 2026-12-05 the page was built by Create React App,
and these were `REACT_APP_SOCKET_URL` and `REACT_APP_BUILD_ID`.

## Tests

```sh
pnpm test:jsdom      # Vitest: the page's components and api.js in jsdom, and the server's logic
pnpm test:restart    # node:test: a real restart hands the games over
pnpm test            # both
pnpm test:round      # scripted rounds against a real server
```

The browser check (`tests/game.spec.js`, Playwright) needs a build first:
`VITE_SOCKET_URL=http://127.0.0.1:7989 pnpm build`, then `pnpm test:playwright` (see `playwright.config.js`).

## Deploying

`deploy/deploy.sh plan` (kitten's game deploy): the page to Cloudflare Pages at falsealarm.io, the server to
realtime-1 on port 7102. See the comments in `deploy/game.conf`.
