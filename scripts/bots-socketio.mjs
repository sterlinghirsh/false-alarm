// The Node server's capacity baseline (kitten's docs/server-scorecard.md, "before" for the port onto kitten's rooms):
// socket.io phones against src/server/server.js, the same scenario the Rust port's bots run: --phones phones join one
// game and phone 0 starts a round; every --every ms one phone taps a button whose phrase is some phone's active phrase
// (a right tap: the shouter gets its next phrase, the tapper's buttons change, everyone hears the score and the timer).
// When a round ends (its timer ran out, or the deck did), phone 0 starts the next. One `[result] {json}` line over the
// window after a warm-up: wire bytes each phone got per second (payload plus WebSocket framing, as kitten's bots count),
// the server's CPU (ps) and memory at idle, connected and at the end, taps and rounds.
//   node scripts/bots-socketio.mjs [--phones 50] [--every 1000] [--warm 2] [--seconds 20]
// It starts its own server on a free port and stops it at the end.
import { spawn, execFileSync } from 'node:child_process';
import { io } from 'socket.io-client';

const arg = (name, d) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : d; };
const PHONES = arg('--phones', 50), EVERY = arg('--every', 1000), WARM = arg('--warm', 2), SECONDS = arg('--seconds', 20);
const PAGE = 'https://falsealarm.io';

const child = spawn(process.execPath, ['src/server/server.js'], {
  env: { ...process.env, PORT: '0', HOST: '127.0.0.1', BUILD_ID: 'capacity', ALLOWED_ORIGINS: PAGE, DATA_DIR: '' },
  stdio: ['ignore', 'pipe', 'inherit'] });
const stop = () => child.kill('SIGKILL');
process.on('exit', stop);
const port = await new Promise((resolve, reject) => {
  let out = '';
  child.stdout.on('data', (d) => { out += d; const m = /listening on 127\.0\.0\.1:(\d+)/.exec(out); if (m) resolve(Number(m[1])); });
  child.on('exit', (c) => reject(new Error(`server exited ${c}`)));
});
const base = `http://127.0.0.1:${port}`;

/** [cpu seconds, rss MB, threads] of the server process. */
function ps() {
  const [time, rss] = execFileSync('ps', ['-o', 'time=,rss=', '-p', String(child.pid)], { encoding: 'utf8' }).trim().split(/\s+/);
  const [m, s] = time.split(':');
  const threads = execFileSync('ps', ['-M', '-p', String(child.pid)], { encoding: 'utf8' }).trim().split('\n').length - 1;
  return [Number(m) * 60 + Number(s), Number(rss) / 1024, threads];
}
const wsLen = (n) => n + (n < 126 ? 2 : n < 65536 ? 4 : 10);
const idle = ps();

const GAME = 'bots';
const phones = Array.from({ length: PHONES }, (_, i) => {
  const s = io(base, { transports: ['websocket'], reconnection: false, forceNew: true, extraHeaders: { Origin: PAGE } });
  const p = { i, s, id: null, active: null, buttons: [], started: false, wire: 0, msgs: 0 };
  s.io.on('open', () => s.io.engine.transport.ws.on('message', (d) => { p.wire += wsLen(d.length); ++p.msgs; }));
  s.on('setPlayerid', (id) => { p.id = id; });
  s.on('updatePhrase', (ph) => { p.active = ph.Phrase; });
  s.on('updateButtons', (b) => { p.buttons = b.map((x) => x.Phrase); });
  s.on('startGame', () => { p.started = true; });
  s.on('gameOver', () => { p.started = false; p.active = null; });
  s.on('serverError', (e) => console.error(`phone ${i}: ${e.message}`));
  return p;
});
await Promise.all(phones.map((p) => new Promise((r) => (p.s.connected ? r() : p.s.on('connect', r)))));
for (let i = 0; i < PHONES; i += 10) { // in tens, under the ingest budget
  await Promise.all(phones.slice(i, i + 10).map((p) => new Promise((r) => {
    p.s.once('updatePlayerCount', r);
    p.s.emit('subscribeToGame', { gameid: GAME, playerid: null });
  })));
}
await new Promise((r) => { const t = setInterval(() => { if (phones.every((p) => p.id)) { clearInterval(t); r(); } }, 5); }); // allow-fixed-wait: polls in-process state
const connected = ps();

let taps = 0, rounds = 0;
const tap = () => {
  if (!phones[0].started) { ++rounds; phones[0].s.emit('ready', { gameid: GAME }); return; }
  const live = new Map(phones.filter((p) => p.active !== null).map((p) => [p.active, p]));
  for (const p of phones) {
    const hit = p.buttons.find((b) => live.has(b));
    if (hit === undefined) { continue; }
    live.get(hit).active = null; // until its next phrase comes
    p.s.emit('clickPhrase', { gameid: GAME, playerid: p.id, phrase: hit });
    ++taps;
    return;
  }
};
const timer = setInterval(tap, EVERY); // allow-fixed-wait: the players' pace
await new Promise((r) => setTimeout(r, WARM * 1000)); // allow-fixed-wait: the warm-up
const mark = phones.map((p) => ({ wire: p.wire, msgs: p.msgs }));
const m0 = ps(), t0 = performance.now(), taps0 = taps, rounds0 = rounds;
await new Promise((r) => setTimeout(r, SECONDS * 1000)); // allow-fixed-wait: the measurement window
const secs = (performance.now() - t0) / 1000, m1 = ps();
clearInterval(timer);
const metrics = await (await fetch(`${base}/metrics`)).text();
const wire = phones.reduce((n, p, i) => n + p.wire - mark[i].wire, 0);
const msgs = phones.reduce((n, p, i) => n + p.msgs - mark[i].msgs, 0);
const t = taps - taps0;
const result = {
  mode: 'sockets', server: 'node socket.io', phones: PHONES, everyMs: EVERY, seconds: +secs.toFixed(2),
  taps: t, rounds: rounds - rounds0, serverCores: +((m1[0] - m0[0]) / secs).toFixed(4),
  cpuMsPerTap: +(((m1[0] - m0[0]) * 1000) / Math.max(1, t)).toFixed(3),
  rssMB: { idle: +idle[1].toFixed(1), connected: +connected[1].toFixed(1), end: +m1[1].toFixed(1) },
  threads: { idle: idle[2], connected: connected[2], end: m1[2] },
  kBps: { mean: +(wire / PHONES / secs / 1000).toFixed(4) }, egressMbit: +((wire * 8) / secs / 1e6).toFixed(4),
  bytesPerTapPerPhone: Math.round(wire / PHONES / Math.max(1, t)), msgsPerPhonePerTap: +(msgs / PHONES / Math.max(1, t)).toFixed(2),
  serverBytesOut: Number(/^kitten_bytes_out_total (\d+)/m.exec(metrics)?.[1] ?? NaN),
};
console.log(`[result] ${JSON.stringify(result)}`);
phones.forEach((p) => p.s.close());
stop();
process.exit(0);
