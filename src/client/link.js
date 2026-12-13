// The page's own rule around its link to the server (kitten's ResumeLink in net.js does the reconnecting, the notice's
// words and the give-up; kitten/README.md "Restarts"): a server of another build reloads the page into that build at
// its next natural break, never mid-round, at most once per tab for a pair of builds (a stale cache can't loop), and the
// tab keeps its resume token (sessionStorage), so it comes back as the same player. Its clock and storage are
// parameters, so tests step them.
export { LINK_TEXT, LINK_TIMING } from "../../kitten/web/reconnect.ts";
import { LINK_TEXT } from "../../kitten/web/reconnect.ts";

function sessionStore() {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

export class BuildReload {
  // build: this page's build ('dev' or '' turns the check off).
  /** @param {{build?: string, storage?: import('../../kitten/web/reconnect.ts').LinkStorage | null, reload?: () => void}} options */
  constructor({ build = "", storage, reload } = {}) {
    this.build = build;
    this.storage = storage === undefined ? sessionStore() : storage;
    this.reload = reload || (() => window.location.reload());
    /** @type {{key: string} | null} */
    this.pending = null;
  }

  // The server's build (its Welcome), or `bad-version:<schema>` when it speaks another wire. True when it made a
  // reload pending.
  serverBuild(build) {
    const mine = this.build;
    if (!mine || mine === "dev" || typeof build !== "string" || !build || build === "dev" || build === mine) return false;
    if (this.pending || this.storage === null) return false;
    const key = `false-alarm:reloaded:${mine}>${build}`;
    if (this.read(key) !== null) return false;
    this.pending = { key };
    return true;
  }

  // Called often (App's tick): a pending reload happens at a natural break, when no round runs or the page is hidden.
  // Only a reload the tab will remember.
  poll({ atBreak = false } = {}) {
    const r = this.pending;
    if (!r || !atBreak) return false;
    this.pending = null;
    this.write(r.key, "reloaded");
    if (this.read(r.key) !== "reloaded") return false;
    this.reload();
    return true;
  }

  // The notice while a reload waits: kitten's words, else nothing (null).
  view() { return this.pending ? { text: LINK_TEXT.reloading, retry: false } : null; }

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
