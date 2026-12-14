// The page's link (src/client/net.js) against the real server binary (crates/fa-server, built by `pnpm test` first):
// making a game, joining it, a round dealt and a right tap reaching every phone, the codes nobody made, the 50-phone cap,
// and a restart that brings the phones back to their seats with their hands. Each server gets its own port (0) and data
// folder; every wait is on a message or an exit, never on time.
import test from "node:test";
import assert from "node:assert";
import { spawn, execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GameLink, NO_GAME, FULL, REPLACED } from "../net.js";

const BIN = join(execFileSync("node", ["scripts/cargo.mjs", "--print-target-dir"], { encoding: "utf8" }).trim(), "release", "fa-server");

/** A server on `bind` with its handoff in `dir`: resolves with its origin once it listens. */
function start(dir, bind = "127.0.0.1:0") {
  const proc = spawn(BIN, ["--bind", bind], { env: { ...process.env, DATA_DIR: dir, BUILD_ID: "test" }, stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise((r) => proc.on("exit", (code) => r(code)));
  return new Promise((resolve, reject) => {
    let err = "";
    proc.stderr.on("data", (d) => {
      err += d;
      const m = /on ws:\/\/([\d.:]+) /.exec(err); // the whole address: a chunk can end mid-port
      if (m) { resolve({ proc, exited, origin: `http://${m[1]}`, bind: m[1] }); }
    });
    proc.on("exit", (code) => reject(new Error(`fa-server exited ${code}: ${err}`)));
  });
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); } };
}

/** A phone: its link, and a queue of what the server told it. */
function phone(origin, storage = memoryStorage()) {
  const heard = [];
  let wake = null;
  const note = (x) => { heard.push(x); if (wake) { const w = wake; wake = null; w(); } };
  const link = new GameLink({
    server: origin, storage, timing: { firstRetryMs: 20, jitterMs: 0, maxRetryMs: 50 },
    on: {
      state: (s, how) => note({ state: s, ...how }),
      hand: (h) => note({ hand: h }),
      closed: (why) => note({ closed: why }),
      restarting: () => note({ restarting: true }),
      waiting: () => note({ waiting: true }),
    },
  });
  /** The next thing heard that `pick` accepts. */
  async function next(pick = () => true) {
    for (;;) {
      const i = heard.findIndex(pick);
      if (i >= 0) { return heard.splice(i, 1)[0]; }
      await new Promise((r) => { wake = r; });
    }
  }
  return { link, next, storage };
}

const welcomed = (x) => x.state && x.welcome;

test("a phone makes a game, another joins by its code, a round is dealt and a right tap reaches both", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fa-net-"));
  const s = await start(dir);
  t.after(() => { s.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });
  const a = phone(s.origin), b = phone(s.origin);
  a.link.open("");
  const wa = await a.next(welcomed);
  assert.match(a.link.code, /^[a-z2-9]{4}$/);
  assert.equal(wa.state.players, 1);
  b.link.open(a.link.code.toUpperCase());
  assert.equal((await b.next(welcomed)).state.players, 2);
  assert.equal((await a.next((x) => x.state)).state.players, 2, "A hears B came");

  a.link.ready();
  const ha = (await a.next((x) => x.hand)).hand, hb = (await b.next((x) => x.hand)).hand;
  assert.equal((await b.next((x) => x.state?.started)).state.timer.max, 10000);
  // With two phones each taps the other's phrases: A's buttons hold B's live phrase.
  assert.ok(ha.buttons.includes(hb.phrase), `${hb.phrase} in ${ha.buttons}`);
  a.link.tap(hb.phrase);
  const sb = await b.next((x) => x.state && x.state.numCorrect === 1);
  assert.equal(sb.state.timer.max, 9550);
  assert.notEqual((await b.next((x) => x.hand)).hand.phrase, hb.phrase, "B shouts its next phrase");
  assert.equal((await a.next((x) => x.state && x.state.numCorrect === 1)).state.numIncorrect, 0);
  a.link.close();
  b.link.close();
});

test("a code nobody made is no game, and the 51st phone is full", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fa-net-"));
  const s = await start(dir);
  t.after(() => { s.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });
  const x = phone(s.origin);
  x.link.open("zzzz");
  assert.equal((await x.next((m) => m.closed)).closed, NO_GAME);
  const host = phone(s.origin);
  host.link.open("");
  await host.next(welcomed);
  const phones = [host];
  for (let i = 1; i < 50; i++) {
    const p = phone(s.origin);
    p.link.open(host.link.code);
    phones.push(p);
  }
  await Promise.all(phones.slice(1).map((p) => p.next(welcomed)));
  const late = phone(s.origin);
  late.link.open(host.link.code);
  assert.equal((await late.next((m) => m.closed)).closed, FULL);
  for (const p of phones) { p.link.close(); }
});

test("a phone that arrives mid-round waits in its seat, and a duplicated tab takes its seat from the original", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fa-net-"));
  const s = await start(dir);
  t.after(() => { s.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });
  const a = phone(s.origin), b = phone(s.origin);
  a.link.open("");
  await a.next(welcomed);
  b.link.open(a.link.code);
  await b.next(welcomed);
  a.link.ready();
  await a.next((x) => x.hand);
  const late = phone(s.origin);
  late.link.open(a.link.code);
  const w = await late.next(welcomed);
  assert.equal(w.state.started, true);
  assert.equal(w.state.players, 3);
  await late.next((x) => x.waiting);
  // B's tab is duplicated (sessionStorage copied, so the same token): the copy takes the seat, the original is told.
  const copy = phone(s.origin, b.storage);
  copy.link.open(a.link.code);
  await copy.next(welcomed);
  assert.equal(copy.link.slot, b.link.slot);
  assert.equal((await b.next((x) => x.closed)).closed, REPLACED);
  for (const p of [a, copy, late]) { p.link.close(); }
});

test("a restart: both phones back in their seats with their hands and the round; a tap made meanwhile goes after", async (t) => {
  const dir = mkdtempSync(join(tmpdir(), "fa-net-"));
  let s = await start(dir);
  t.after(() => { s.proc.kill("SIGKILL"); rmSync(dir, { recursive: true, force: true }); });
  const a = phone(s.origin), b = phone(s.origin);
  a.link.open("");
  await a.next(welcomed);
  b.link.open(a.link.code);
  await b.next(welcomed);
  a.link.ready();
  const ha = (await a.next((x) => x.hand)).hand;
  const hb = (await b.next((x) => x.hand)).hand;
  const slot = b.link.slot;

  s.proc.kill("SIGTERM");
  await b.next((x) => x.restarting);
  assert.equal(await s.exited, 0, "a stop hands over and exits 0");
  // B hears A's phrase while the server is away: the tap waits for the link.
  assert.equal(b.link.tap(ha.phrase), true);
  s = await start(dir, s.bind);
  const back = await b.next(welcomed);
  assert.equal(back.first, false, "the same game, resumed");
  assert.equal(b.link.slot, slot, "B's seat, by its token");
  assert.equal(back.state.started, true);
  assert.deepEqual((await b.next((x) => x.hand)).hand, hb, "its phrase and buttons as they were");
  await a.next(welcomed);
  assert.equal((await a.next((x) => x.state && x.state.numCorrect === 1)).state.numIncorrect, 0, "B's tap from the outage counted");
  a.link.close();
  b.link.close();
});
