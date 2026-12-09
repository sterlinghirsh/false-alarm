// The page against the real server in headless Chrome (run in a broker gpu-browser lease, which gives
// KITTEN_QA_BROWSER_PORT; without one kitten's qa-browser starts its own):
//   node kitten/devtools/broker.ts run --need gpu-browser@local --expect 30 -- node scripts/check-page.mjs
// Builds the page pointed at 127.0.0.1:7199 (projman's registry: false-alarm e2e), starts fa-server there with its own
// data folder, serves build/, and drives two phones: A makes a game, B joins by its code, A starts a round, A taps B's
// phrase and both see the score; then the server restarts, both are back in the round, and B taps A's phrase.
// CHECK_URL=https://falsealarm.io runs the same phones against a live site instead: no build, no local server and no
// restart (never restart a live server from a test; it leaves one finished game there). The page makes no sound;
// Web Audio is taken away anyway. Every wait is on state.
import { spawn, execFileSync } from "node:child_process";
import { createServer } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { extname, join, normalize } from "node:path";
import { launchQaBrowser } from "../kitten/devtools/lib/qa-browser.mjs";

const LIVE = process.env.CHECK_URL ? process.env.CHECK_URL.replace(/\/+$/, "") : null;
const SERVER = "127.0.0.1:7199";
const BIN = LIVE ? null : join(execFileSync("node", ["scripts/cargo.mjs", "--print-target-dir"], { encoding: "utf8" }).trim(), "release", "fa-server");
if (!LIVE) {
  execFileSync("node", ["scripts/cargo.mjs", "build", "--release", "-q", "-p", "fa-server", "--bin", "fa-server"], { stdio: "inherit" });
  execFileSync("pnpm", ["run", "-s", "build"], { stdio: ["ignore", "ignore", "inherit"], env: { ...process.env, VITE_SOCKET_URL: `http://${SERVER}`, VITE_BUILD_ID: "check" } });
}
const dir = LIVE ? null : mkdtempSync(join(tmpdir(), "fa-check-"));

function startServer() {
  const proc = spawn(BIN, ["--bind", SERVER], { env: { ...process.env, DATA_DIR: dir, BUILD_ID: "check" }, stdio: ["ignore", "ignore", "pipe"] });
  const exited = new Promise((r) => proc.on("exit", r));
  return new Promise((resolve, reject) => {
    let err = "";
    proc.stderr.on("data", (d) => { err += d; if (/ on ws:\/\//.test(err)) { resolve({ proc, exited }); } });
    proc.on("exit", (c) => reject(new Error(`fa-server exited ${c}: ${err}`)));
  });
}

let server = LIVE ? null : await startServer();
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".ico": "image/x-icon", ".svg": "image/svg+xml" };
const http = createServer(async (req, res) => {
  const path = normalize(decodeURIComponent(new URL(req.url, "http://x").pathname)).replace(/^(\.\.[/\\])+/, "");
  const file = join("build", path.endsWith("/") ? `${path}index.html` : path);
  try {
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(body);
  } catch { res.writeHead(404); res.end(); }
});
if (!LIVE) { await new Promise((r) => http.listen(0, "127.0.0.1", r)); }
const origin = LIVE || `http://127.0.0.1:${http.address().port}`;

// Muted: no Web Audio at all (the page has no sound; this keeps it so).
const initScript = "window.AudioContext = undefined; window.webkitAudioContext = undefined;";
const browser = await launchQaBrowser("false-alarm-check", { forwardPorts: [] });
const t0 = performance.now();
const step = (s) => console.log(`check: ${s} (${Math.round(performance.now() - t0)} ms)`);
const score = (n) => `/Score:\\s*${n}\\b/.test(document.body.innerText)`;
const phrase = `document.querySelector('.sayThisPhrase')?.textContent || ''`;
/** `tapper` taps the phrase `shouter` is showing, from its buttons. */
async function tapPhraseOf(tapper, shouter) {
  const said = await shouter.evaluate(phrase);
  const hit = await tapper.evaluate(`(() => { const b = [...document.querySelectorAll('.phraseButtonList button')].find((b) => b.textContent === ${JSON.stringify(said)}); if (b) { b.click(); } return !!b; })()`);
  if (!hit) { throw new Error(`no button for "${said}"`); }
  return said;
}
let failed = false;
try {
  const view = { viewport: { width: 390, height: 844, deviceScaleFactor: 1, mobile: true }, initScript, gesture: true };
  const a = await browser.newPage(view);
  const b = await browser.newPage(view);
  await a.navigate(`${origin}/`);
  const code = await a.waitFor(`(/^#([a-z2-9]{4})$/.exec(location.hash) || [])[1]`, 15000);
  step(`A made game ${code}`);
  await b.navigate(`${origin}/#${code}`);
  await a.waitFor(`/Players:\\s*2/.test(document.body.innerText)`, 10000);
  await b.waitFor(`/Players:\\s*2/.test(document.body.innerText)`, 10000);
  step("B joined: both see 2 players");
  await a.evaluate(`document.querySelector('.startGameButton').click()`);
  await a.waitFor(`${phrase} !== '' && document.querySelectorAll('.phraseButtonList button').length > 0`, 10000);
  await b.waitFor(`${phrase} !== '' && document.querySelectorAll('.phraseButtonList button').length > 0`, 10000);
  step("a round: both have a phrase and buttons");
  const first = await tapPhraseOf(a, b);
  await b.waitFor(`${score(1)} && ${phrase} !== ${JSON.stringify(first)}`, 10000);
  await a.waitFor(score(1), 10000);
  step(`A tapped B's "${first}": both see 1 right, B shouts its next`);
  if (!LIVE) {
    const joins = `Number(document.querySelector('.linkNotice').dataset.joins)`;
    const [ja, jb] = [await a.evaluate(joins), await b.evaluate(joins)];
    server.proc.kill("SIGTERM");
    if (await server.exited !== 0) { throw new Error("the server did not stop cleanly"); }
    server = await startServer();
    step("server restarted");
    // Welcomed again (the count rises), in the round with a phrase and buttons.
    await b.waitFor(`${joins} > ${jb} && ${phrase} !== '' && document.querySelectorAll('.phraseButtonList button').length > 0`, 15000);
    await a.waitFor(`${joins} > ${ja} && ${phrase} !== ''`, 15000);
    step("both back in the round");
  }
  const second = await tapPhraseOf(b, a);
  await a.waitFor(score(2), 10000);
  await b.waitFor(score(2), 10000);
  step(`B tapped A's "${second}": both see 2 right`);
  const errors = [...a.errors, ...b.errors];
  if (errors.length) { throw new Error(`page errors: ${errors.join("\n")}`); }
  console.log("check: passed");
} catch (e) {
  failed = true;
  console.error(`check: FAILED: ${e.message}`);
} finally {
  await browser.close();
  if (!LIVE) {
    server.proc.kill("SIGKILL");
    http.close();
    rmSync(dir, { recursive: true, force: true });
  }
}
process.exit(failed ? 1 : 0);
