// api.js's connection through a drop and a server restart, on fake timers with a
// stand-in socket: socket.io's own reconnection does the retrying (its options are
// checked); the page keeps its game, shows kitten's notice, subscribes again as
// the same player when it is back, holds the round's bar while the server
// restarts, gives up after two minutes with a Retry, and reloads into a new
// build at a break.
jest.mock("socket.io-client", () => ({ io: jest.fn() }));

const RECONNECTING = { text: "Reconnecting…", retry: false };

function fakeSocket() {
  const handlers = {};
  const s = {
    connected: false,
    sent: [],
    connects: 0,
    disconnects: 0,
    on(ev, fn) {
      (handlers[ev] = handlers[ev] || []).push(fn);
      return s;
    },
    emit(ev, payload) {
      s.sent.push([ev, payload]);
      return s;
    },
    connect() {
      s.connects++;
      return s;
    },
    disconnect() {
      s.disconnects++;
      return s;
    },
    // An event from the server (or socket.io's own: connect, disconnect, connect_error).
    fire(ev, ...args) {
      for (const fn of handlers[ev] || []) fn(...args);
    },
  };
  return s;
}

let api, io, socket, state;
function load(build) {
  jest.resetModules();
  if (build) process.env.REACT_APP_BUILD_ID = build;
  else delete process.env.REACT_APP_BUILD_ID;
  io = require("socket.io-client").io;
  socket = fakeSocket();
  io.mockImplementation(() => socket);
  api = require("../api").default;
  state = {};
  api.setup((err, s) => Object.assign(state, s));
}
const subscribes = () => socket.sent.filter(([ev]) => ev === "subscribeToGame").map(([, p]) => p);

beforeEach(() => {
  jest.useFakeTimers();
  jest.spyOn(console, "log").mockImplementation(() => {});
  sessionStorage.clear();
  load();
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

test("socket.io reconnects on kitten's backoff: 0.5 s growing to 4 s, with jitter", () => {
  expect(io).toHaveBeenCalledWith(undefined, expect.objectContaining({
    path: "/socket.io/", reconnectionDelay: 500, reconnectionDelayMax: 4000, randomizationFactor: 0.5,
  }));
});

test("a drop keeps the game on screen, says Reconnecting… after a second, and back, it is the same player", () => {
  socket.fire("connect");
  api.subscribeToGame("abcd", (err, s) => Object.assign(state, s));
  socket.fire("setPlayerid", "P1");
  expect([state.connected, state.everConnected]).toEqual([true, true]);

  socket.fire("disconnect", "transport close");
  expect([state.connected, state.everConnected, state.link]).toEqual([false, true, null]);
  jest.advanceTimersByTime(999);
  expect(state.link).toBeNull();
  jest.advanceTimersByTime(1);
  expect(state.link).toEqual(RECONNECTING);
  expect(state.serverError).toBeNull(); // no banner: the notice says it

  socket.fire("connect");
  expect(state.link).toBeNull();
  expect(subscribes()).toEqual([{ gameid: "abcd", playerid: null }, { gameid: "abcd", playerid: "P1" }]);
});

test("a restart: the bar holds, the notice says the server is updating, and the server's timer takes over", () => {
  socket.fire("connect");
  api.subscribeToGame("abcd", (err, s) => Object.assign(state, s));
  socket.fire("startGame");
  socket.fire("startTimer", { left: 8716, max: 8716 });
  expect([state.started, state.serverMaxTime, state.timerFrozenAt]).toEqual([true, 8716, null]);

  socket.fire("kitten:restarting");
  expect(state.timerFrozenAt.getTime()).toBe(Date.now());
  socket.fire("disconnect", "transport close");
  jest.advanceTimersByTime(1000);
  expect(state.link).toEqual({ text: "Server updating, back in a moment", retry: false });

  socket.fire("connect");
  socket.fire("startGame");
  socket.fire("timer", { left: 6000, max: 8716 });
  expect([state.link, state.timerFrozenAt, state.serverMaxTime]).toEqual([null, null, 8716]);
  expect(Date.now() - state.timerStartDate.getTime()).toBe(8716 - 6000);
});

test("an old server's startTimer, without a timer, times the bar on the page as before", () => {
  api.subscribeToGame("abcd", (err, s) => Object.assign(state, s));
  socket.fire("startTimer");
  expect(state.serverMaxTime).toBeNull();
  expect(state.timerStartDate.getTime()).toBe(Date.now());
});

test("two minutes away: it stops retrying and offers Retry, which tries again at once", () => {
  socket.fire("connect");
  socket.fire("disconnect", "transport close");
  socket.fire("connect_error", new Error("refused"));
  expect(state.serverError).toBeNull();
  jest.advanceTimersByTime(119999);
  expect(socket.disconnects).toBe(0);
  jest.advanceTimersByTime(1);
  expect(socket.disconnects).toBe(1);
  expect(state.link).toEqual({ text: "Lost the connection to the server.", retry: true });

  api.retry();
  expect(socket.connects).toBe(1);
  expect(state.link).toEqual(RECONNECTING);
  jest.advanceTimersByTime(120000);
  expect(socket.disconnects).toBe(2);
});

test("a close the server asked for is retried too", () => {
  socket.fire("connect");
  socket.fire("disconnect", "io server disconnect");
  expect(socket.connects).toBe(1);
});

test("a first connect that fails shows the banner, as before, and no notice", () => {
  socket.fire("connect_error", new Error("refused"));
  expect(state.serverError).toBe("Can't reach the game server. Retrying...");
  socket.fire("disconnect", "transport close");
  jest.advanceTimersByTime(120000);
  expect([state.link, socket.disconnects]).toEqual([undefined, 0]);
  socket.fire("connect");
  expect(state.serverError).toBeNull();
});

test("a subscribe made while offline is not sent twice when the page is back", () => {
  socket.fire("connect");
  api.subscribeToGame("abcd", (err, s) => Object.assign(state, s));
  socket.fire("disconnect", "transport close");
  api.subscribeToGame("efgh", (err, s) => Object.assign(state, s)); // socket.io sends it on reconnect
  socket.fire("connect");
  expect(subscribes().map((p) => p.gameid)).toEqual(["abcd", "efgh"]);
});

describe("another build on the server", () => {
  const location = window.location;
  beforeEach(() => {
    Object.defineProperty(window, "location", { value: { hash: "", reload: jest.fn() }, writable: true });
    load("b1");
    sessionStorage.setItem("playerid", "P1");
  });
  afterEach(() => {
    Object.defineProperty(window, "location", { value: location, writable: true });
  });

  test("reloads at the next break, once, keeping the player id", () => {
    socket.fire("connect");
    socket.fire("kitten:build", "b1");
    expect(state.link).toBeNull();
    socket.fire("kitten:build", "b2");
    expect(state.link).toEqual({ text: "A new version is out: reloading…", retry: false });
    api.poll({ atBreak: false });
    expect(window.location.reload).not.toHaveBeenCalled();
    api.poll({ atBreak: true });
    expect(window.location.reload).toHaveBeenCalledTimes(1);
    expect(sessionStorage.getItem("playerid")).toBe("P1");
    load("b1"); // the page after the reload, served the old build again: no loop
    socket.fire("kitten:build", "b2");
    expect(state.link).toBeUndefined();
  });
});
