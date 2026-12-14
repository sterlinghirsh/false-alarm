// The page's link to a game on the server (crates/fa-server: a room on kitten's room host): one WebSocket of kitten-wire
// messages (wire.schema.json), kept through drops and restarts by kitten's ResumeLink (kitten/web/reconnect.ts: the
// resume token per tab, the retry timings, the notice's words, the give-up and Retry). DOM-free: the socket, storage and
// timers are passed in, so src/client/__tests__/net.test.mjs runs it against the real server binary.
//
// - open(code) joins a game; open('') makes one (its code comes with the Welcome).
// - on.state(state, {welcome}) gets the shared state (lobby, score, timer, players) whole at each Welcome and after
//   every Patch; on.hand({phrase, buttons}) this phone's phrase and buttons; on.tally(t) its result when a round ends;
//   on.waiting() when it is in a round it wasn't dealt into (new, or away at the deal): it plays the next one.
// - What the page sends while the link is down (a tap in a blip, during a restart) waits and goes after the next
//   Welcome, in order, as socket.io buffered it; a link that is refused or closed drops it.
// - on.closed(why) when the game can't be joined: NO_GAME, FULL, BAD_VERSION or UNREACHABLE; or REPLACED when a newer
//   connection with this tab's token (a duplicated tab) took the seat.
// - The clock skew (local minus server ms): the server's time in the Welcome, then each Pong (a Ping every 15 s also
//   keeps the connection open: kitten-net closes one quiet for 30 s). The round's timer is in server time.
import { ResumeLink, LINK_TIMING } from "../../kitten/web/reconnect.ts";
import { encodeMsg, decodeMsg, SCHEMA_HASH } from "./wire.ts";
import { mergePatch } from "./patch.js";

export const NO_GAME = "no-game";
export const FULL = "full";
export const REPLACED = "replaced";
export const BAD_VERSION = "bad-version";
export const UNREACHABLE = "unreachable";
export const PING_MS = 15_000;

/** Where a tab keeps its resume token for a game on a server (sessionStorage: per tab). */
export const tokenKey = (server, code) => `faToken:${server}:${code}`;

/** The socket's URL for a server origin ('' or undefined: the page's own). */
export function socketUrl(server, here = globalThis.location) {
  const origin = server || (here ? here.origin : "http://127.0.0.1:3001");
  return origin.replace(/^http/, "ws") + "/ws";
}

const realTimers = {
  now: () => Date.now(),
  setTimeout: (fn, ms) => { const t = setTimeout(fn, ms); t.unref?.(); return t; },
  clearTimeout: (t) => clearTimeout(t),
  setInterval: (fn, ms) => { const t = setInterval(fn, ms); t.unref?.(); return t; },
  clearInterval: (t) => clearInterval(t),
};
const sessionStore = () => { try { return globalThis.sessionStorage ?? null; } catch { return null; } };
/** @param {import('./wire.ts').Msg} m */
const bytes = (m) => encodeMsg(m).bytes();

/**
 * @typedef {'no-game' | 'full' | 'replaced' | 'bad-version' | 'unreachable'} ClosedReason
 * @typedef {{welcome: boolean, first?: boolean}} StateUpdate
 * @typedef {{
 *   state?: (state: import('./state-types.d.ts').SharedState, how: StateUpdate) => void,
 *   hand?: (hand: {phrase: string, buttons: string[]}) => void,
 *   tally?: (stats: import('./state-types.d.ts').PersonalStats) => void,
 *   waiting?: () => void,
 *   refused?: (message: string) => void,
 *   closed?: (reason: ClosedReason) => void,
 *   restarting?: () => void,
 *   build?: (build: string) => void,
 *   link?: () => void
 * }} LinkHandlers
 */
export class GameLink {
  /** server: the server's origin ('' for the page's own); on: see above, plus link() when the notice may change,
   * restarting(), build(build), refused(reason). WebSocket, storage, timers and timing are for tests.
   * @param {{server?: string, on?: LinkHandlers, WebSocket?: typeof globalThis.WebSocket,
   *   storage?: import('../../kitten/web/reconnect.ts').LinkStorage | null, timers?: typeof realTimers,
   *   timing?: Partial<import('../../kitten/web/reconnect.ts').LinkTiming>}} options
   */
  constructor({ server = "", on = {}, WebSocket = globalThis.WebSocket, storage = sessionStore(), timers = realTimers, timing = {} } = {}) {
    this.server = server || "";
    this.on = on;
    this.WS = WebSocket;
    this.storage = storage;
    this.timers = timers;
    this.timing = timing;
    /** @type {ResumeLink | null} */
    this.link = null;
    /** @type {WebSocket | null} */
    this.ws = null;
    /** @type {string | null} */
    this.code = null; // the game asked for ('' to make one), then its code
    this.slot = -1;
    /** @type {import('./state-types.d.ts').SharedState | null} */
    this.state = null;
    this.version = 0;
    this.skew = 0;
    /** @type {ReturnType<typeof setInterval> | null} */
    this.pinger = null;
    this.pingAt = new Map();
    this.nextPing = 1;
    this.welcomed = false;
    this.joins = 0;
    /** @type {Uint8Array[]} */
    this.waiting = []; // messages sent while the link was down, for the next Welcome
  }

  /** Joins the game `code`, or makes one with ''. */
  open(code) {
    this.close();
    this.code = code;
    this.welcomed = false;
    this.waiting = [];
    const key = tokenKey(this.server || "here", code || "new");
    this.link = new ResumeLink({
      key, storage: this.storage,
      clock: { now: this.timers.now, setTimeout: this.timers.setTimeout, clearTimeout: this.timers.clearTimeout },
      timing: this.timing,
      open: () => /** @type {import('../../kitten/web/reconnect.ts').LinkSocket} */ (this.socket()),
      hello: (token) => bytes({ type: "Hello", schema: SCHEMA_HASH, token, room: /** @type {string} */ (this.code) }),
      message: (data) => this.message(data),
    });
  }

  socket() {
    const ws = this.ws = new this.WS(socketUrl(this.server));
    // After ResumeLink's own handler has run: see whether the link gave up on a first connect.
    ws.addEventListener?.("close", () => queueMicrotask(() => this.closed(ws)));
    return ws;
  }

  closed(ws) {
    if (ws !== this.ws) { return; }
    this.ws = null;
    this.stopPings();
    if (this.link?.state === "closed") { this.on.closed?.(UNREACHABLE); }
    this.changed();
    // The notice appears a second after a drop: look again then.
    if (this.link?.state === "reconnecting") { this.timers.setTimeout(() => this.changed(), (this.timing.noticeAfterMs ?? LINK_TIMING.noticeAfterMs) + 10); }
  }

  /** @param {ClosedReason} why */
  refuse(why) {
    this.link?.refuse(why);
    this.stopPings();
    this.changed();
    this.on.closed?.(why);
  }

  message(data) {
    let m;
    try { m = decodeMsg(new Uint8Array(data)); } catch { return; }
    switch (m.type) {
      case "Welcome": return this.welcome(m);
      case "Patch": return this.patch(m);
      case "Hand": return this.on.hand?.({ phrase: m.phrase, buttons: JSON.parse(m.buttons) });
      case "Tally": return this.on.tally?.({ correctClicks: m.correct, incorrectClicks: m.incorrect, othersClicked: m.others });
      case "Pong": {
        const sent = this.pingAt.get(m.id);
        this.pingAt.delete(m.id);
        if (sent !== undefined) { this.skew = Math.round((sent + this.timers.now()) / 2 - m.now); }
        return;
      }
      case "Refused": return this.on.refused?.(m.reason);
      case "NoGame": return this.refuse(NO_GAME);
      case "Full": return this.refuse(FULL);
      case "Replaced": return this.refuse(REPLACED);
      case "Waiting": return this.on.waiting?.();
      case "BadVersion": return this.refuse(BAD_VERSION);
      case "Restarting": this.link?.serverRestarting(); this.changed(); return this.on.restarting?.();
      default:
    }
  }

  /** @param {import('./wire.ts').WelcomeMsg} w */
  welcome(w) {
    const made = this.code === "";
    this.code = w.code;
    this.slot = w.slot;
    this.version = w.version;
    this.state = JSON.parse(w.game);
    this.skew = Math.round(this.timers.now() - w.now);
    /** @type {ResumeLink} */ (this.link).joined(w.token);
    // A game this tab made: its token is kept under the game's code too, so a reload of #<code> resumes the seat.
    if (made) { try { this.storage?.setItem(tokenKey(this.server || "here", w.code), w.token); } catch { /* no resume */ } }
    this.on.build?.(w.build);
    this.startPings();
    this.ping();
    this.changed();
    const first = !this.welcomed;
    this.welcomed = true;
    ++this.joins;
    this.on.state?.(structuredClone(/** @type {import('./state-types.d.ts').SharedState} */ (this.state)), { welcome: true, first });
    const waiting = this.waiting;
    this.waiting = [];
    for (const m of waiting) { this.link?.send(m); }
  }

  patch(p) {
    if (!this.state || p.version !== this.version + 1) {
      // A patch out of order: the whole state again from a fresh Welcome.
      this.ws?.close();
      return;
    }
    this.version = p.version;
    const state = /** @type {import('./state-types.d.ts').SharedState} */ (mergePatch(this.state, JSON.parse(p.patch)));
    this.state = state;
    this.on.state?.(structuredClone(state), { welcome: false });
  }

  /** What the page asks of the game: now, or after the next Welcome while the link is down. False with no link. */
  /** @param {import('./wire.ts').Msg} m */
  send(m) {
    if (!this.link || this.link.state === "refused" || this.link.state === "closed") { return false; }
    const b = bytes(m);
    if (!this.link.send(b)) { this.waiting.push(b); }
    return true;
  }
  ready() { return this.send({ type: "Ready" }); }
  tap(phrase) { return this.send({ type: "Tap", phrase }); }
  categories(keys) { return this.send({ type: "Categories", keys: JSON.stringify(keys) }); }
  addList(list) { return this.send({ type: "AddList", client_id: list.id || "", name: list.name, phrases: JSON.stringify(list.phrases) }); }
  updateList(key, list) { return this.send({ type: "UpdateList", key, name: list.name, phrases: JSON.stringify(list.phrases) }); }
  removeList(key) { return this.send({ type: "RemoveList", key }); }

  /** The server's clock now, in its ms. */
  serverNow() { return this.timers.now() - this.skew; }

  ping() {
    const id = this.nextPing++;
    if (this.link?.send(bytes({ type: "Ping", id }))) { this.pingAt.set(id, this.timers.now()); }
  }
  startPings() { if (this.pinger === null) { this.pinger = this.timers.setInterval(() => this.ping(), PING_MS); } }
  stopPings() { if (this.pinger !== null) { this.timers.clearInterval(this.pinger); this.pinger = null; } }

  changed() { this.on.link?.(); }

  /** What the reconnect notice shows now: {text, retry}. */
  view() { return this.link ? this.link.view() : { text: null, retry: false }; }
  retry() { this.link?.retry(); this.changed(); }
  get linkState() { return this.link ? this.link.state : "closed"; }
  get restarting() { return !!this.link?.restarting; }

  /** The page is done with this game. */
  close() {
    this.stopPings();
    if (this.link) { this.link.close(); }
    this.link = null;
    this.ws = null;
    this.waiting = [];
  }
}
