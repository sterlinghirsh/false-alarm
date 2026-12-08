// The False Alarm realtime server: socket.io 4 on plain node:http.
// The page is static (falsealarm.io, on Cloudflare Pages), so this serves only
// GET /health, socket.io's path, and kitten's metrics at GET /metrics for
// direct loopback requests (kitten, the submodule at kitten/: server-node/metrics.mjs,
// its README's "Metrics"). A restart
// (a deploy, a reboot) hands the games to the next process, so the players
// carry on where they were (kitten/server-node/restart.mjs, its README's
// "Restarts"; handoff.js). Settings
// from the environment, as kitten's deploy unit sets them:
//   PORT, HOST          where to listen (default 3001 on 0.0.0.0 for local dev;
//                       PORT=0 takes a free port, which the log line names)
//   ALLOWED_ORIGINS     comma-separated page origins allowed to open a socket;
//                       empty allows any (local dev). No Origin (curl) passes.
//   BUILD_ID            reported by /health as "ok <BUILD_ID>", and to each page
//                       as "kitten:build" (a page of another build reloads at
//                       its next break)
//   DATA_DIR            where a restart leaves its handoff (handoff.json); none,
//                       no handoff
const http = require("http");
const crypto = require("crypto");
const { Server } = require("socket.io");
const PlayerManager = require("./PlayerManager");
const GameManager = require("./GameManager");
const handoff = require("./handoff");
const { attach: attachHandlers } = require("./socketHandlers");
const { createMetrics, attachSocketIo } = require("../../kitten/server-node/metrics.mjs");
const { loadHandoff, onShutdown } = require("../../kitten/server-node/restart.mjs");
const { createIngest } = require("../../kitten/server-node/ingest.mjs");

// The page's version check: not a kitten standard yet (kitten's own pages learn
// the server's version from its wire); the page compares it with its own build.
const BUILD_EVENT = "kitten:build";

const SOCKET_PATH = "/socket.io/";

function parseOrigins(value) {
  return (value || "")
    .split(",")
    .map((s) => s.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

// True when a request's Origin header may open a socket.
function originAllowed(origin, allowed) {
  if (!origin) return true;
  if (allowed.length === 0) return true;
  return allowed.includes(origin);
}

function createServer(env = process.env) {
  const allowed = parseOrigins(env.ALLOWED_ORIGINS);
  const buildId = env.BUILD_ID || "dev";
  const metrics = createMetrics({ name: "false-alarm", build: buildId });

  const server = http.createServer((req, res) => {
    const path = (req.url || "/").split("?")[0];
    if (path === "/health" && (req.method === "GET" || req.method === "HEAD")) {
      const headers = {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
      };
      const origin = req.headers.origin;
      if (origin && originAllowed(origin, allowed)) {
        headers["Access-Control-Allow-Origin"] = origin;
        headers["Vary"] = "Origin";
      }
      res.writeHead(200, headers);
      res.end(req.method === "HEAD" ? undefined : `ok ${buildId}\n`);
      return;
    }
    // socket.io answers its own path before this listener runs.
    res.writeHead(404, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("not found\n");
  });

  const io = new Server(server, {
    path: SOCKET_PATH,
    serveClient: false,
    // A full custom list (100 phrases of 40 characters, up to 4 bytes each, as
    // JSON) fits in 24 KB; anything bigger is dropped before it is parsed.
    maxHttpBufferSize: 24 * 1024,
    cors: { origin: (origin, cb) => cb(null, originAllowed(origin, allowed)) },
    allowRequest: (req, cb) => cb(null, originAllowed(req.headers.origin, allowed)),
  });
  // socket.io's connections, refusals (allowRequest is the Origin check),
  // messages and bytes; /metrics is answered ahead of the handler above.
  attachSocketIo(io, metrics, { forbiddenReason: "origin" });

  // kitten's ingest budget (its README's "Input"): 60 messages a second per
  // connection, a burst of 120. Past it a message is dropped unhandled
  // (kitten_messages_dropped_total{reason="rate"}); a sustained flood is
  // disconnected (kitten_closes_total{reason="flood"}). The game has no tick;
  // tickHz 1 gives kitten's floor of 60 a second.
  const ingest = createIngest({ tickHz: 1, metrics });
  io.on("connection", (socket) => {
    const budget = ingest.connection();
    socket.use((packet, next) => {
      const a = budget.admit();
      if (a === "yes") return next();
      if (a === "flood") socket.disconnect(true);
    });
  });

  // The deploy's check (kitten game-deploy.sh ws_status) sends a bare WebSocket
  // upgrade to <WS_PATHS>?probe=1 with no engine.io parameters: answer 101 to an
  // allowed origin and close at once, 403 otherwise. Everything else goes to
  // engine.io's own upgrade handler.
  const engineUpgrade = server.listeners("upgrade");
  server.removeAllListeners("upgrade");
  server.on("upgrade", (req, socket, head) => {
    const [path, query = ""] = (req.url || "").split("?");
    const params = new URLSearchParams(query);
    if (path.startsWith(SOCKET_PATH) && params.get("probe") === "1" && !params.has("EIO")) {
      const key = req.headers["sec-websocket-key"];
      if (!originAllowed(req.headers.origin, allowed) || !key) {
        metrics.refused(key ? "origin" : "bad_request");
        socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\nContent-Length: 0\r\n\r\n");
        return;
      }
      const accept = crypto
        .createHash("sha1")
        .update(key + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11")
        .digest("base64");
      socket.write(
        "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n" +
          `Sec-WebSocket-Accept: ${accept}\r\n\r\n`,
      );
      socket.end(Buffer.from([0x88, 0x02, 0x03, 0xe8])); // close frame, 1000
      return;
    }
    for (const l of engineUpgrade) l.call(server, req, socket, head);
  });

  // A socket.io client connecting with ?probe=1 is accepted, then closed.
  io.use((socket, next) => {
    if (socket.handshake.query?.probe === "1") {
      setTimeout(() => socket.disconnect(true), 0);
    }
    next();
  });

  const playerManager = new PlayerManager();
  const gameManager = new GameManager();
  // Pages refused because their game held 50 players (the escape hatch's signal).
  const gameFull = metrics.counter("false_alarm_game_full_total");
  attachHandlers(io, gameManager, playerManager, {
    onResume: () => metrics.playerResumed(),
    onFull: () => gameFull.inc(),
  });
  io.on("connection", (socket) => socket.emit(BUILD_EVENT, buildId));
  // The restart lines (kitten_rooms_restored_total and the rest) from the first scrape.
  metrics.restarts();
  // A player is one in a game (a player leaves its game when its socket goes);
  // a room is a game the server holds, until the sweep drops it.
  metrics.players(() => gameManager.activePlayerIds().size);
  metrics.roomsOpen(() => Object.keys(gameManager.games).length);

  // Drop idle games and players so memory does not grow without bound.
  const sweep = setInterval(() => {
    const now = Date.now();
    gameManager.sweep(now);
    playerManager.sweep(now, gameManager.activePlayerIds());
  }, 60 * 1000);
  sweep.unref();

  const close = () =>
    new Promise((resolve) => {
      clearInterval(sweep);
      io.close(() => resolve());
    });

  return { server, io, gameManager, playerManager, close, allowed, buildId, metrics };
}

module.exports = { createServer, originAllowed, parseOrigins, SOCKET_PATH };

if (require.main === module) {
  // Last resort: log and keep serving rather than exit on a stray error.
  process.on("uncaughtException", (err) => console.error("uncaughtException:", err));
  process.on("unhandledRejection", (err) => console.error("unhandledRejection:", err));

  const envPort = Number(process.env.PORT);
  const port = process.env.PORT && Number.isInteger(envPort) && envPort >= 0 ? envPort : 3001;
  const host = process.env.HOST || "0.0.0.0";
  const { server, io, allowed, buildId, metrics, gameManager, playerManager } = createServer();

  // The previous process's games, before anything connects (kitten's handoff:
  // at most 5 minutes old, from this wire version; read once either way).
  const h = loadHandoff({ game: "false-alarm", wire: handoff.WIRE, metrics });
  if (h) {
    const n = handoff.restore(h, gameManager, playerManager);
    metrics.roomsRestored(n);
    console.log(`restored ${n} game(s) and ${Object.keys(playerManager.playersByPlayerid).length} player(s)`);
    if (n > 0) {
      setTimeout(() => {
        const gone = handoff.dropAbsent(gameManager);
        if (gone) console.log(`${gone} restored player(s) did not come back; they left their games`);
      }, handoff.RESUME_GRACE_MS).unref();
    }
  }

  // A port that can't be bound is fatal: exit so systemd sees it (the catch-all
  // handlers above would otherwise leave a process that serves nothing).
  server.on("error", (err) => {
    console.error("server error:", err);
    process.exit(1);
  });
  server.listen(port, host, () => {
    console.log(
      `false-alarm ${buildId} listening on ${host}:${server.address().port}; origins: ${allowed.join(", ") || "any"}`,
    );
  });

  // SIGTERM (a deploy, a reboot) or SIGINT: stop accepting, tell every page
  // "kitten:restarting", save the games (pausing their rounds) to
  // $DATA_DIR/handoff.json, close the sockets so the pages reconnect, exit 0.
  onShutdown(
    () => {
      const body = handoff.save(gameManager, playerManager);
      handoff.pause(gameManager);
      return body;
    },
    { game: "false-alarm", wire: handoff.WIRE, build: buildId, io, server },
  );
}
