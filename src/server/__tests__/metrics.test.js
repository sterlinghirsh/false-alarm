/**
 * @jest-environment node
 */
// kitten's metrics on the real server (src/server/kitten-metrics.mjs; hornet-web
// kitten/README.md "Metrics"): GET /metrics on the server's own port, for
// direct loopback requests only, counting socket.io's connections, refusals,
// messages and bytes, with the players in games and the games. Waits are on
// the server's state or the socket's events, never on time.
const http = require("http");
const { io } = require("socket.io-client");
const { createServer } = require("../server");

const PAGE = "https://sterlinghirsh.com";

// Jest 27's node environment has no global fetch.
const get = (url, headers = {}) =>
  new Promise((resolve, reject) => {
    http.get(url, { headers }, (res) => {
      let text = "";
      res.on("data", (c) => (text += c));
      res.on("end", () => {
        const samples = {};
        for (const line of text.split("\n")) {
          const m = /^([a-z_]+(?:\{[^}]*\})?) (\S+)$/.exec(line);
          if (m) samples[m[1]] = Number(m[2]);
        }
        resolve({ status: res.statusCode, type: res.headers["content-type"], text, samples });
      });
    }).on("error", reject);
  });

let srv;
let url;

beforeAll(async () => {
  srv = createServer({ BUILD_ID: "metrics1", ALLOWED_ORIGINS: PAGE });
  await new Promise((r) => srv.server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${srv.server.address().port}`;
});

afterAll(() => srv.close());

const client = (origin) =>
  io(url, { transports: ["websocket"], forceNew: true, reconnection: false, extraHeaders: { Origin: origin } });

// Scrapes until pred holds: the server sees a socket close on its own schedule.
// A cap that fires fails the test.
async function until(pred, what) {
  for (let i = 0; i < 500; i++) {
    const m = await get(`${url}/metrics`);
    if (pred(m.samples)) return m;
  }
  throw new Error(`/metrics never showed ${what}`);
}

test("GET /metrics: loopback only; connections, refusals, messages, bytes, players and games", async () => {
  let m = await get(`${url}/metrics`);
  expect(m.status).toBe(200);
  expect(m.type).toMatch(/^text\/plain; version=0\.0\.4/);
  expect(m.text).toMatch(/^kitten_build_info\{name="false-alarm",build="metrics1"\} 1$/m);
  expect([m.samples.kitten_connections_open, m.samples.kitten_players, m.samples.kitten_rooms_open]).toEqual([0, 0, 0]);

  // Through Caddy (which always sets X-Forwarded-For): refused, even from loopback.
  const proxied = await get(`${url}/metrics`, { "X-Forwarded-For": "203.0.113.9" });
  expect(proxied.status).toBe(403);
  expect(proxied.text).not.toMatch(/kitten_/);

  // Another site's page: refused by socket.io's Origin check.
  const evil = client("https://evil.example");
  await new Promise((r) => evil.on("connect_error", r));
  evil.close();

  // A player creates a game and joins it.
  const s = client(PAGE);
  await new Promise((r) => s.on("connect", r));
  const gameid = await new Promise((r) => {
    s.once("gameCreated", r);
    s.emit("createGame");
  });
  await new Promise((r) => {
    s.once("setPlayerid", r);
    s.emit("subscribeToGame", { gameid });
  });
  m = await get(`${url}/metrics`);
  expect(m.samples.kitten_connections_open).toBe(1);
  expect(m.samples.kitten_connections_accepted_total).toBe(1);
  expect(m.samples['kitten_connections_refused_total{reason="origin"}']).toBe(1);
  expect(m.samples.kitten_players).toBe(1);
  expect(m.samples.kitten_rooms_open).toBe(1);
  expect(m.samples.kitten_messages_in_total).toBeGreaterThanOrEqual(2);
  expect(m.samples.kitten_messages_out_total).toBeGreaterThanOrEqual(2);
  expect(m.samples.kitten_bytes_in_total).toBeGreaterThan(0);
  expect(m.samples.kitten_bytes_out_total).toBeGreaterThan(0);

  // The player leaves: its socket closes and it leaves the game, which stays until the sweep.
  s.close();
  m = await until((x) => x.kitten_connections_open === 0, "the connection closed");
  expect(m.samples.kitten_players).toBe(0);
  expect(m.samples.kitten_rooms_open).toBe(1);
});
