// How the page rides through a dropped connection or a server restart: kitten's
// rules for a game page (hornet-web kitten/README.md "Restarts"; its words and
// timings are ResumeLink's, kitten/web/reconnect.ts at 36323a090773), for a
// socket.io page. socket.io-client does the retrying, on LINK_TIMING's backoff;
// this decides what the player sees and when to stop trying, and reloads the page
// into a new build at a natural break. api.js drives it; its clock and storage
// are parameters, so tests step them.
//
// - A drop: nothing shown for a second, then "Reconnecting…", or "Server
//   updating, back in a moment" once the server said it is restarting.
// - Two minutes without the server: the page stops retrying and shows "Lost the
//   connection to the server." with a Retry button, which tries again at once.
// - A first connect that never succeeded is api.js's banner, as before.
// - Another build on the server: the page reloads at its next natural break,
//   at most once per tab for a pair of builds (a stale cache can't loop), and
//   keeps its player id (sessionStorage), so it comes back as the same player.

export const LINK_TIMING = {
  // socket.io's reconnection options. Its backoff doubles each try and jitters by
  // +/- randomizationFactor: retries after about 0.5, 1, 2 and then every 4 s.
  // kitten's own link grows 1.5x with 0-1 s of jitter, which socket.io can't.
  firstRetryMs: 500,
  maxRetryMs: 4000,
  randomizationFactor: 0.5,
  noticeAfterMs: 1000,
  giveUpAfterMs: 120000,
};

export const LINK_TEXT = {
  reconnecting: "Reconnecting…",
  restarting: "Server updating, back in a moment",
  gaveUp: "Lost the connection to the server.",
  gaveUpRestarting: "The server is taking a while to come back.",
  reloading: "A new version is out: reloading…",
};

const NOTHING = { text: null, retry: false };

function sessionStore() {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export class Link {
  // build: this page's build ('dev' or '' turns the version check off).
  constructor({ build = "", now = () => Date.now(), storage, reload } = {}) {
    this.build = build;
    this.now = now;
    this.storage = storage === undefined ? sessionStore() : storage;
    this.reload = reload || (() => window.location.reload());
    // 'connecting' (never connected yet), 'connected', 'reconnecting' or 'gave-up'.
    this.state = "connecting";
    // The server said it is restarting, since the last connect.
    this.restarting = false;
    this.droppedAt = 0;
    this.noticeAt = Infinity;
    this.pendingReload = null;
  }

  connected() {
    this.state = "connected";
    this.restarting = false;
    this.noticeAt = Infinity;
  }

  // The socket closed. True for a drop to ride through (it had connected).
  dropped() {
    if (this.state !== "connected") return false;
    this.state = "reconnecting";
    this.droppedAt = this.now();
    this.noticeAt = this.droppedAt + LINK_TIMING.noticeAfterMs;
    return true;
  }

  // The server's "kitten:restarting": the coming close is a restart.
  serverRestarting() {
    this.restarting = true;
  }

  // Two minutes after the drop: stop trying (api.js stops socket.io) until retry().
  giveUp() {
    if (this.state !== "reconnecting") return false;
    this.state = "gave-up";
    return true;
  }

  // The Retry button: try again at once, with the notice showing.
  retry() {
    if (this.state !== "gave-up") return false;
    this.state = "reconnecting";
    this.droppedAt = this.now();
    this.noticeAt = this.droppedAt;
    return true;
  }

  // The server's "kitten:build". True when it made a reload pending.
  serverBuild(build) {
    const mine = this.build;
    if (!mine || mine === "dev" || typeof build !== "string" || !build || build === "dev" || build === mine) return false;
    if (this.pendingReload || this.storage === null) return false;
    const key = `false-alarm:reloaded:${mine}>${build}`;
    if (this.read(key) !== null) return false;
    this.pendingReload = { key };
    return true;
  }

  // Called often (App's tick): a pending reload happens at a natural break, when
  // no round runs or the page is hidden. Only a reload the tab will remember.
  poll({ atBreak = false } = {}) {
    const r = this.pendingReload;
    if (!r || !atBreak) return false;
    this.pendingReload = null;
    this.write(r.key, "reloaded");
    if (this.read(r.key) !== "reloaded") return false;
    this.reload();
    return true;
  }

  // What the notice shows now: { text (null: nothing), retry (the button) }.
  view(now = this.now()) {
    if (this.pendingReload) return { text: LINK_TEXT.reloading, retry: false };
    if (this.state === "reconnecting" && now >= this.noticeAt) {
      return { text: this.restarting ? LINK_TEXT.restarting : LINK_TEXT.reconnecting, retry: false };
    }
    if (this.state === "gave-up") {
      return { text: this.restarting ? LINK_TEXT.gaveUpRestarting : LINK_TEXT.gaveUp, retry: true };
    }
    return NOTHING;
  }

  read(key) {
    try {
      return this.storage ? this.storage.getItem(key) : null;
    } catch {
      return null;
    }
  }

  write(key, value) {
    try {
      if (this.storage) this.storage.setItem(key, value);
    } catch {
      // storage refused: the next poll sees nothing stored and doesn't reload
    }
  }
}
