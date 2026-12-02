// A restart, end to end (hornet-web kitten/README.md "Restarts"): the real server process, a real SIGTERM, then a
// second process on the same port and DATA_DIR. Two players are mid-round; after the restart they subscribe again with
// their player ids, as the page does when it reconnects, and find the same game, phrases, buttons and score, and the
// round's timer re-armed with the time it had left at the save. No sleeps: every wait is on an event, a log line or the
// process's exit, and each has a cap that fails naming what was still pending.
//
//   node --test src/server/__tests__/restart.test.mjs          (npm run test:restart; npm test runs it after jest)
//   FALSE_ALARM_SERVER=.tmp/server/main.cjs node --test ...    (the bundle the deploy ships: npm run build:server)
//
// A .mjs file, so CRA's jest (src/**/*.test.js) leaves it to node:test.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { io } from "socket.io-client";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const SERVER = resolve(ROOT, process.env.FALSE_ALARM_SERVER || "src/server/server.js");
const CAP_MS = 10_000;

/** Waits for `pred` over a growing list, or fails after CAP_MS naming `what`. */
function waiter(list, describe) {
  const pending = new Set();
  const check = () => { for (const w of [...pending]) w(); };
  const until = (pred, what) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(w); reject(new Error(`no ${what} within ${CAP_MS} ms; ${describe()}`)); }, CAP_MS);
    const w = () => {
      const i = list.findIndex(pred);
      if (i < 0) return;
      pending.delete(w);
      clearTimeout(timer);
      resolve(list[i]);
    };
    pending.add(w);
    w();
  });
  return { check, until };
}

/** The server as the deploy runs it: its own process, its log lines kept. */
function startServer(env) {
  const childEnv = { ...process.env, HOST: "127.0.0.1", ALLOWED_ORIGINS: "", ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const child = spawn(process.execPath, [SERVER], { env: childEnv, stdio: ["ignore", "pipe", "pipe"] });
  const lines = [];
  const w = waiter(lines, () => `the server said:\n${lines.join("\n")}`);
  for (const stream of [child.stdout, child.stderr]) {
    let rest = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      const parts = (rest + chunk).split("\n");
      rest = parts.pop();
      lines.push(...parts);
      w.check();
    });
  }
  let exit = null;
  const exits = [];
  const ew = waiter(exits, () => `the server said:\n${lines.join("\n")}`);
  child.on("exit", (code, signal) => { exit = { code, signal }; exits.push(exit); ew.check(); });
  return {
    child, lines,
    line: async (re, what) => (await w.until((l) => re.test(l), what)).match(re),
    exited: (what) => ew.until(() => true, what),
    kill: () => { if (!exit) child.kill("SIGKILL"); },
  };
}

/** A page's socket, every event it hears kept in order (reconnection off: the test reconnects by hand). */
function page(url, name) {
  const s = io(url, { transports: ["websocket"], forceNew: true, reconnection: false });
  const seen = [];
  const w = waiter(seen, () => `${name} heard: ${seen.map((e) => e.ev).join(", ")}`);
  const push = (ev, arg) => { seen.push({ ev, arg }); w.check(); };
  s.onAny(push);
  for (const ev of ["connect", "disconnect", "connect_error"]) s.on(ev, (arg) => push(ev, arg));
  return {
    s, seen,
    /** The next `ev` heard at or after index `from` (satisfying `ok`). */
    next: (ev, what, ok = () => true, from = 0) => w.until((e) => seen.indexOf(e) >= from && e.ev === ev && ok(e.arg), `${name}: ${what}`),
    last: (ev) => [...seen].reverse().find((e) => e.ev === ev)?.arg,
  };
}

async function scrape(port) {
  const text = await (await fetch(`http://127.0.0.1:${port}/metrics`)).text();
  const samples = {};
  for (const line of text.split("\n")) {
    const m = /^([a-z_]+(?:\{[^}]*\})?) (\S+)$/.exec(line);
    if (m) samples[m[1]] = Number(m[2]);
  }
  return samples;
}

test("a restart: both players back in the same game, with their phrases, buttons, score and the round's time left", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "false-alarm-restart-"));
  const pages = [];
  const servers = [];
  t.after(() => {
    for (const p of pages) p.s.close();
    for (const s of servers) s.kill();
    rmSync(dir, { recursive: true, force: true });
  });

  // The first process, two players in one round.
  const first = startServer({ PORT: "0", DATA_DIR: dir, BUILD_ID: "restart-a" });
  servers.push(first);
  const [, port] = await first.line(/listening on 127\.0\.0\.1:(\d+)/, "the first server listening");
  const url = `http://127.0.0.1:${port}`;
  const a = page(url, "A"), b = page(url, "B");
  pages.push(a, b);
  await Promise.all([a.next("connect", "connect"), b.next("connect", "connect")]);
  assert.equal((await a.next("kitten:build", "the server's build")).arg, "restart-a");

  a.s.emit("createGame");
  const gameid = (await a.next("gameCreated", "its game")).arg;
  a.s.emit("subscribeToGame", { gameid });
  b.s.emit("subscribeToGame", { gameid });
  const ida = (await a.next("setPlayerid", "its player id")).arg;
  const idb = (await b.next("setPlayerid", "its player id")).arg;
  await a.next("updatePlayerCount", "two players", (n) => n === 2);
  a.s.emit("ready", { gameid });
  await Promise.all([a.next("startGame", "the round"), b.next("startGame", "the round")]);

  // A taps B's phrase (right), then a phrase nobody has (wrong): the score is 1 and 1.
  a.s.emit("clickPhrase", { gameid, playerid: ida, phrase: b.last("updatePhrase").Phrase });
  await a.next("updateScore", "the right tap", (s) => s.numCorrect === 1);
  a.s.emit("clickPhrase", { gameid, playerid: ida, phrase: "nobody's phrase" });
  const score = { numCorrect: 1, numIncorrect: 1 };
  await Promise.all([a, b].map((p) => p.next("updateScore", "the wrong tap", (s) => s.numIncorrect === 1)));
  const before = Object.fromEntries([["a", a], ["b", b]].map(([k, p]) => [k, { phrase: p.last("updatePhrase"), buttons: p.last("updateButtons") }]));
  assert.ok(before.a.phrase && before.b.phrase && before.a.buttons.length && before.b.buttons.length);

  // SIGTERM: each page hears "kitten:restarting", then its socket closes; the process saves the game and exits 0.
  const marks = [a.seen.length, b.seen.length];
  first.child.kill("SIGTERM");
  for (const [i, p] of [a, b].entries()) {
    const restarting = await p.next("kitten:restarting", "the restarting event", undefined, marks[i]);
    const closed = await p.next("disconnect", "the close", undefined, marks[i]);
    assert.ok(p.seen.indexOf(restarting) < p.seen.indexOf(closed), "the restarting event comes before the close");
    assert.equal(closed.arg, "transport close", "closed by the server's engine, so a page's socket.io reconnects");
  }
  assert.deepEqual(await first.exited("the first server's exit"), { code: 0, signal: null });
  assert.ok(first.lines.some((l) => /stopped for a restart in \d+ ms: a handoff of 1 room\(s\)/.test(l)), first.lines.join("\n"));
  const saved = JSON.parse(readFileSync(join(dir, "handoff.json"), "utf8"));
  assert.deepEqual([saved.kitten, saved.game, saved.wire, saved.build, saved.rooms.length, saved.rooms[0].id], [1, "false-alarm", "1", "restart-a", 1, gameid]);
  const maxAtScore = 1000 + Math.round(9000 * 0.95 ** 3); // Game.getMaxTime() at 1 right and 1 wrong
  const leftAtSave = saved.rooms[0].state.timerLeft;
  assert.ok(leftAtSave > 0 && leftAtSave <= maxAtScore, `time left at the save: ${leftAtSave}`);

  // The next process, another build on the same wire, the same port and DATA_DIR: it restores the game.
  const t0 = Date.now();
  const second = startServer({ PORT: String(port), DATA_DIR: dir, BUILD_ID: "restart-b" });
  servers.push(second);
  await second.line(/restored 1 game\(s\) and 2 player\(s\)/, "the restore");
  await second.line(/listening on 127\.0\.0\.1:(\d+)/, "the second server listening");
  assert.ok(!existsSync(join(dir, "handoff.json")) && existsSync(join(dir, "handoff.json.old")), "the handoff is read once and retired");

  // The pages come back: new sockets that subscribe again with their player ids.
  const a2 = page(url, "A again"), b2 = page(url, "B again");
  pages.push(a2, b2);
  await Promise.all([a2.next("connect", "connect"), b2.next("connect", "connect")]);
  assert.equal((await a2.next("kitten:build", "the new build")).arg, "restart-b");
  a2.s.emit("subscribeToGame", { gameid, playerid: ida });
  b2.s.emit("subscribeToGame", { gameid, playerid: idb });
  const timers = await Promise.all([a2, b2].map((p) => p.next("timer", "the round's timer")));
  const sinceStart = Date.now() - t0;
  for (const [k, p] of [["a", a2], ["b", b2]]) {
    assert.equal(p.last("setPlayerid"), undefined, `${k}: the same player, not a new one`);
    assert.ok(p.seen.some((e) => e.ev === "startGame"), `${k}: back in the round`);
    assert.deepEqual(p.last("updatePhrase"), before[k].phrase, `${k}: the same phrase`);
    assert.deepEqual(p.last("updateButtons"), before[k].buttons, `${k}: the same buttons`);
    assert.deepEqual(p.last("updateScore"), score, `${k}: the same score`);
  }
  await a2.next("updatePlayerCount", "both players", (n) => n === 2);
  for (const { arg: timer } of timers) {
    assert.equal(timer.max, maxAtScore, "the round's time at a score of 1 and 1");
    assert.ok(timer.left <= leftAtSave, `the round was paused, not wound back: ${timer.left} > ${leftAtSave}`);
    assert.ok(timer.left >= leftAtSave - sinceStart, `it lost only the time since the new process started (${sinceStart} ms): ${timer.left} of ${leftAtSave}`);
  }
  const m = await scrape(port);
  assert.equal(m.kitten_rooms_restored_total, 1);
  assert.equal(m.kitten_players_resumed_total, 2);
  assert.ok(m.kitten_handoff_bytes > 0 && m.kitten_handoff_age_seconds > 0, JSON.stringify(m));
  assert.equal(m.kitten_players, 2);

  // The round carries on: B taps A's phrase.
  b2.s.emit("clickPhrase", { gameid, playerid: idb, phrase: before.a.phrase.Phrase });
  await a2.next("updateScore", "the next right tap", (s) => s.numCorrect === 2 && s.numIncorrect === 1);

  // And the second process stops the same way.
  second.child.kill("SIGTERM");
  assert.deepEqual(await second.exited("the second server's exit"), { code: 0, signal: null });
});
