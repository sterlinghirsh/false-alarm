/**
 * @jest-environment node
 */
// The restart handoff (handoff.js; hornet-web kitten/README.md "Restarts"): a game mid-round through save, JSON and
// restore, its round paused at the save and resumed at the restore with the time it had left; the players a restart
// cut off; the resume through socketHandlers. Fake timers step the clock (Date too), so nothing waits on time.
// restart.test.mjs runs the same through two real server processes.
const { EventEmitter } = require("events");
const GameManager = require("../GameManager");
const PlayerManager = require("../PlayerManager");
const handoff = require("../handoff");
const { attach } = require("../socketHandlers");

const T0 = Date.UTC(2026, 11, 1, 12);
const fakeClient = (id) => {
  const handlers = {};
  const emitted = [];
  return { id, handlers, emitted, on: (n, f) => (handlers[n] = f), emit: (n, v) => emitted.push([n, v]) };
};
// Game.getMaxTime() at a score of right and wrong taps.
const maxAt = (right, wrong) => 1000 + Math.round(9000 * 0.95 ** (right + wrong * 2));
const names = (c) => c.emitted.map(([n]) => n);
const last = (c, name) => [...c.emitted].reverse().find(([n]) => n === name)?.[1];

beforeEach(() => {
  jest.useFakeTimers();
  jest.setSystemTime(T0);
  jest.spyOn(console, "log").mockImplementation(() => {});
});
afterEach(() => {
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// Two players mid-round in game "abcd" with a custom list, a right tap and a wrong one.
function midRound() {
  const gameManager = new GameManager();
  const playerManager = new PlayerManager();
  const game = gameManager.createGame("abcd");
  const p1 = playerManager.addPlayer(fakeClient("s1"));
  const p2 = playerManager.addPlayer(fakeClient("s2"));
  game.addPlayer(p1);
  game.addPlayer(p2);
  game.addCustomList(p1.id, { name: "Fish", phrases: ["One fish", "Two fish"] }, "local1");
  game.generateRound();
  jest.advanceTimersByTime(1000);
  game.handleClickPhrase(p2.phrases[0].Phrase, p1.id); // right
  jest.advanceTimersByTime(700);
  game.handleClickPhrase("Nobody's phrase", p2.id); // wrong
  jest.advanceTimersByTime(300);
  return { gameManager, playerManager, game, p1, p2 };
}

test("a game mid-round through save, JSON and restore: its players, phrases, buttons, score, lists and time left", () => {
  const { gameManager, playerManager, game, p1, p2 } = midRound();
  expect([game.numCorrect, game.numIncorrect]).toEqual([1, 1]);
  const left = game.timerPayload().left;
  expect(left).toBe(game.getMaxTime() - 1000); // a second since the right tap restarted the timer

  const body = JSON.parse(JSON.stringify(handoff.save(gameManager, playerManager)));
  expect(body.rooms.map((r) => r.id)).toEqual(["abcd"]);
  expect(body.rooms[0].state.timerLeft).toBe(left);

  // The save pauses the round: nothing ends in the old process while its sockets close.
  handoff.pause(gameManager);
  jest.advanceTimersByTime(60_000);
  expect(game.started).toBe(true);
  expect(gameManager.stopping).toBe(true);

  // The next process, 3 s later.
  const gm2 = new GameManager();
  const pm2 = new PlayerManager();
  expect(handoff.restore(body, gm2, pm2)).toBe(1);
  const g2 = gm2.getById("abcd");
  expect(Object.keys(g2.players)).toEqual([p1.id, p2.id]);
  for (const p of [p1, p2]) {
    const q = pm2.playersByPlayerid[p.id];
    expect(g2.players[p.id]).toBe(q);
    expect(q.clients).toEqual([]);
    expect(q.lastSeen).toBe(Date.now()); // cut off by the restart: seen at the restore
    expect([q.phrases, q.buttons, q.correctClicks, q.incorrectClicks, q.othersClicked])
      .toEqual([p.phrases, p.buttons, p.correctClicks, p.incorrectClicks, p.othersClicked]);
  }
  expect([g2.started, g2.gameOver, g2.numCorrect, g2.numIncorrect, g2.nextListNumber]).toEqual([true, false, 1, 1, 2]);
  expect([...g2.enabledCategories]).toEqual([...game.enabledCategories]);
  expect([...g2.customLists.values()]).toEqual([...game.customLists.values()]);
  expect([...g2.dealt]).toEqual([...game.dealt]);
  expect(g2.lastActivity).toBe(game.lastActivity);

  // Resumed with the time it had left: it ends that long after the restore, not before.
  expect(g2.timerPayload()).toEqual({ left, max: game.getMaxTime() });
  jest.advanceTimersByTime(left - 1);
  expect(g2.started).toBe(true);
  jest.advanceTimersByTime(1);
  expect([g2.started, g2.gameOver]).toEqual([false, true]);
});

test("a wrong tap after the restore shortens the resumed round from where it was", () => {
  const { gameManager, playerManager, p1 } = midRound();
  const body = JSON.parse(JSON.stringify(handoff.save(gameManager, playerManager)));
  const gm2 = new GameManager();
  handoff.restore(body, gm2, new PlayerManager());
  const g2 = gm2.getById("abcd");
  const before = g2.timerPayload();
  expect(before.max).toBe(maxAt(1, 1));
  g2.handleClickPhrase("Another wrong one", p1.id);
  expect(g2.timerPayload()).toEqual({ max: maxAt(1, 2), left: before.left - (maxAt(1, 1) - maxAt(1, 2)) });
});

test("a game between rounds, and a damaged handoff entry, restore without a timer or a crash", () => {
  const gameManager = new GameManager();
  const playerManager = new PlayerManager();
  const game = gameManager.createGame("wxyz");
  const p = playerManager.addPlayer(fakeClient("s1"));
  game.addPlayer(p);
  game.updateEnabledCategories(["General"]);
  const body = JSON.parse(JSON.stringify(handoff.save(gameManager, playerManager)));
  body.rooms.push({ id: "bad id!", state: {} }, { id: "efgh" }, null);
  body.players.push({ id: 7 }, null);
  const gm2 = new GameManager();
  const pm2 = new PlayerManager();
  expect(handoff.restore(body, gm2, pm2)).toBe(1);
  const g2 = gm2.getById("wxyz");
  expect([g2.started, g2.timeout, [...g2.enabledCategories]]).toEqual([false, null, ["General"]]);
  expect(Object.keys(pm2.playersByPlayerid)).toEqual([p.id]);
});

test("restored players who don't come back leave their games; those who did stay", () => {
  const { gameManager, playerManager, p1, p2 } = midRound();
  const body = JSON.parse(JSON.stringify(handoff.save(gameManager, playerManager)));
  const gm2 = new GameManager();
  const pm2 = new PlayerManager();
  handoff.restore(body, gm2, pm2);
  const back = fakeClient("s3");
  pm2.addClientToPlayer(back, p1.id);
  expect(handoff.dropAbsent(gm2)).toBe(1);
  expect(Object.keys(gm2.getById("abcd").players)).toEqual([p1.id]);
  expect(last(back, "updatePlayerCount")).toBe(1);
  expect(pm2.playersByPlayerid[p2.id]).toBeDefined(); // it can still come back with its id
});

describe("socket handlers: a page back as its player", () => {
  function setup() {
    const io = new EventEmitter();
    const gameManager = new GameManager();
    const playerManager = new PlayerManager();
    const onResume = jest.fn();
    attach(io, gameManager, playerManager, { onResume });
    const connect = () => {
      const c = fakeClient(Math.random().toString(36).slice(2));
      io.emit("connection", c);
      return c;
    };
    return { gameManager, playerManager, onResume, connect };
  }

  test("a known player with no socket left is resumed; a new one, or a second subscribe, is not", () => {
    const { onResume, connect } = setup();
    const a = connect();
    a.handlers.subscribeToGame({ gameid: "abcd" });
    const id = last(a, "setPlayerid");
    expect(onResume).not.toHaveBeenCalled();
    a.handlers.disconnect();
    const a2 = connect();
    a2.handlers.subscribeToGame({ gameid: "abcd", playerid: id });
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(names(a2)).not.toContain("setPlayerid");
    a2.handlers.unsubscribeFromGame();
    a2.handlers.subscribeToGame({ gameid: "abcd", playerid: id });
    expect(onResume).toHaveBeenCalledTimes(1); // the same socket moving between games
  });

  test("back in a round: its phrase, buttons, the round, the score and the time left", () => {
    const { gameManager, connect } = setup();
    const a = connect(), b = connect();
    a.handlers.subscribeToGame({ gameid: "abcd" });
    b.handlers.subscribeToGame({ gameid: "abcd" });
    a.handlers.ready({ gameid: "abcd" });
    jest.advanceTimersByTime(2500);
    const id = last(a, "setPlayerid");
    a.handlers.disconnect();
    const a2 = connect();
    a2.handlers.subscribeToGame({ gameid: "abcd", playerid: id });
    expect(names(a2)).toEqual(expect.arrayContaining(["updatePhrase", "updateButtons", "startGame", "updateScore", "timer"]));
    expect(last(a2, "timer")).toEqual({ left: 10000 - 2500, max: 10000 });
    expect(last(a2, "updateScore")).toEqual({ numCorrect: 0, numIncorrect: 0 });
    expect(gameManager.getById("abcd").players[id]).toBeDefined();
  });

  test("back after its round ended: the result; a newcomer to the finished game gets none", () => {
    const { gameManager, connect } = setup();
    const a = connect(), b = connect();
    a.handlers.subscribeToGame({ gameid: "abcd" });
    b.handlers.subscribeToGame({ gameid: "abcd" });
    a.handlers.ready({ gameid: "abcd" });
    const id = last(a, "setPlayerid");
    a.handlers.disconnect();
    jest.advanceTimersByTime(10000); // the round runs out while a is away
    expect(gameManager.getById("abcd").gameOver).toBe(true);
    const a2 = connect();
    a2.handlers.subscribeToGame({ gameid: "abcd", playerid: id });
    expect(last(a2, "gameOver")).toEqual({ correctClicks: 0, incorrectClicks: 0, othersClicked: 0 });
    const c = connect();
    c.handlers.subscribeToGame({ gameid: "abcd" });
    expect(names(c)).not.toContain("gameOver");
  });

  test("once the server is stopping for a restart, the handlers change nothing", () => {
    const { gameManager, connect } = setup();
    const a = connect();
    handoff.pause(gameManager);
    a.handlers.createGame();
    a.handlers.subscribeToGame({ gameid: "abcd" });
    expect(a.emitted).toEqual([]);
    expect(gameManager.games).toEqual({});
  });
});
