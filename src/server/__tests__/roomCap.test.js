/**
 * @vitest-environment node
 */
// A game of 50 (Sterling, 2026-12-08: every timeline game's room holds 50, well above practical use) and kitten's
// ingest budget (kitten/README.md "Input"), on the real server over sockets: 50 bots in one game, a round dealt to all
// 50, the 51st refused with "gameFullError", and a burst past 120 messages dropped unhandled and counted. Every wait is
// on an event; vitest's timeout is the cap.
const http = require("http");
const { io } = require("socket.io-client");
const { createServer } = require("../server");
const { MAX_PLAYERS } = require("../socketHandlers");

const get = (u) =>
  new Promise((resolve, reject) => {
    http.get(u, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve(body));
    }).on("error", reject);
  });

let srv;
let url;
const bots = [];

beforeAll(async () => {
  srv = createServer({ BUILD_ID: "cap50", ALLOWED_ORIGINS: "" });
  await new Promise((r) => srv.server.listen(0, "127.0.0.1", r));
  url = `http://127.0.0.1:${srv.server.address().port}`;
});

afterAll(async () => {
  bots.forEach((s) => s.close());
  await srv.close();
});

const bot = () =>
  new Promise((resolve, reject) => {
    const s = io(url, { transports: ["websocket"], forceNew: true, reconnection: false });
    bots.push(s);
    s.on("connect", () => resolve(s));
    s.on("connect_error", reject);
  });
const next = (s, ev) => new Promise((r) => s.once(ev, r));

test("a game holds 50 players, deals a round to all of them, and refuses the 51st", async () => {
  expect(MAX_PLAYERS).toBe(50);
  const gameid = "cap50game";
  const players = await Promise.all(Array.from({ length: MAX_PLAYERS }, bot));
  // One at a time, so each subscription is in before the next (the count each page last heard is then 50 for all).
  for (const s of players) {
    const settings = next(s, "gameSettings");
    s.emit("subscribeToGame", { gameid });
    await settings;
  }
  const game = srv.gameManager.getById(gameid);
  expect(Object.keys(game.players)).toHaveLength(MAX_PLAYERS);

  // The 51st: refused, and not in the game.
  const late = await bot();
  const full = next(late, "gameFullError");
  late.emit("subscribeToGame", { gameid });
  expect(await full).toEqual({ max: MAX_PLAYERS });
  expect(Object.keys(game.players)).toHaveLength(MAX_PLAYERS);

  // A round for 50: every player gets its start, a phrase and its buttons.
  const starts = players.map((s) => Promise.all([next(s, "startGame"), next(s, "updatePhrase"), next(s, "updateButtons")]));
  let lateHeard = false;
  late.on("startGame", () => (lateHeard = true));
  players[0].emit("ready", { gameid });
  const dealt = await Promise.all(starts);
  for (const [, phrase, buttons] of dealt) {
    expect(typeof phrase.Phrase).toBe("string");
    expect(buttons.length).toBeGreaterThan(0);
  }
  expect(lateHeard).toBe(false);

  const m = await get(`${url}/metrics`);
  expect(m).toMatch(/^false_alarm_game_full_total 1$/m);
  expect(m).toMatch(/^kitten_players 50$/m);
  expect(m).toMatch(/^kitten_connections_open 51$/m);
}, 20000);

test("kitten's ingest budget: a burst past 120 is dropped unhandled and counted", async () => {
  const s = await bot();
  let answered = 0;
  s.on("serverError", () => ++answered); // each handled "ready" with no game answers "Invalid message."
  const N = 300;
  for (let i = 0; i < N; ++i) s.emit("ready", null);
  // The bucket refills at 60 a second: after 50 ms this marker is handled, and a socket's messages are handled in
  // order, so its answer means all 300 before it were handled or dropped.
  await new Promise((r) => setTimeout(r, 50)); // allow-fixed-wait: a rate limit (one token every 1/60 s)
  const marker = next(s, "gameCreated");
  s.emit("createGame");
  await marker;
  expect(answered).toBeGreaterThanOrEqual(120);
  expect(answered).toBeLessThanOrEqual(130);
  const m = await get(`${url}/metrics`);
  expect(m).toMatch(new RegExp(`^kitten_messages_dropped_total\\{reason="rate"\\} ${N - answered}$`, "m"));
  expect(m).toMatch(/^kitten_closes_total\{reason="flood"\} 0$/m);
});
