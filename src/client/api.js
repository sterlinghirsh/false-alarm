import { GameLink, NO_GAME, FULL, REPLACED, BAD_VERSION, UNREACHABLE } from "./net";
import { BuildReload } from "./link";

// The page's side of the game, for App.jsx: one GameLink (net.js) to the game in the URL, its messages turned into
// App's state.
//
// The realtime server. A deploy builds the page with VITE_SOCKET_URL set to the server's origin
// (https://false-alarm.rt.sterlinghirsh.com); without it the page talks to its own origin.
export const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || "";
// This page's build: the deploy sets it to the server's BUILD_ID ('dev' locally).
export const BUILD_ID = import.meta.env.VITE_BUILD_ID || "dev";

/** @type {GameLink | null} */
let link = null;
/** @type {BuildReload | null} */
let builds = null;
/** @type {(error: null, update: Partial<import('./state-types.d.ts').AppState>) => void} */
let report = () => {};
// Whether the last state had a round running (a round starting resets the page's round fields).
let started = false;
/** @type {import('../../kitten/web/reconnect.ts').LinkView} */
let reported = { text: null, retry: false };

/** The notice: a pending reload's words, else the link's. Reported when it changed. */
function show() {
  const v = (builds && builds.view()) || (link ? link.view() : { text: null, retry: false });
  if (v.text === reported.text && v.retry === reported.retry) return;
  reported = v;
  report(null, { link: v.text === null ? null : v });
}

/** The round's bar from the server's timer ({end, max} in server ms). */
/** @param {import('./state-types.d.ts').RoundTimer | null} timer @param {GameLink} activeLink */
function timerState(timer, activeLink) {
  if (!timer) return { serverMaxTime: null, timerFrozenAt: null };
  const left = Math.max(0, timer.end - activeLink.serverNow());
  return { timerStartDate: new Date(Date.now() - (timer.max - left)), serverMaxTime: timer.max, timerFrozenAt: null };
}

/** The shared state (lobby, score, round) as App's. */
/**
 * @param {import('./state-types.d.ts').SharedState} s
 * @param {import('./net.js').StateUpdate} how
 */
function onState(s, { welcome, first }) {
  // GameLink only publishes state after it is installed by open().
  const activeLink = /** @type {GameLink} */ (link);
  const next = {
    playerCount: s.players,
    numCorrect: s.numCorrect,
    numIncorrect: s.numIncorrect,
    started: s.started,
    gameOver: s.gameOver,
    allCategories: s.allCategories,
    enabledCategories: s.enabledCategories,
    categoryCounts: s.categoryCounts,
    selectedWordCount: s.selectedWordCount,
    customLists: s.customLists.map((l) => ({ ...l, mine: l.owner === activeLink.slot })),
    ...timerState(s.timer, activeLink),
  };
  if (welcome) Object.assign(next, { connected: true, everConnected: true, serverError: null, playerid: String(activeLink.slot), joins: activeLink.joins });
  if (first) Object.assign(next, { gameid: activeLink.code });
  if (s.started && !started) Object.assign(next, { startDate: new Date(), personalStats: null });
  if (!s.started) Object.assign(next, { activePhrase: null, buttons: [], waiting: false });
  started = s.started;
  report(null, next);
}

const CLOSED = {
  [NO_GAME]: { gameNotFound: true },
  [FULL]: { gameFullError: 50 },
  [REPLACED]: { gameReplaced: true },
  [UNREACHABLE]: { serverError: "Can't reach the game server.", unreachable: true },
  [BAD_VERSION]: {},
};

/** @param {typeof report} updateState */
function setup(updateState) {
  report = updateState;
  builds = new BuildReload({ build: BUILD_ID });
}

/** @param {((code: string) => void) | undefined} made @returns {import('./net.js').LinkHandlers} */
function handlers(made) {
  return {
    state: (s, how) => {
      onState(s, how);
      if (made && how.first) made(/** @type {string} */ (link?.code));
    },
    hand: ({ phrase, buttons }) =>
      report(null, { waiting: false, activePhrase: phrase ? { Phrase: phrase } : null, buttons: buttons.map((b) => ({ Phrase: b })) }),
    // In a round this phone wasn't dealt into: it waits for the next.
    waiting: () => report(null, { waiting: true, activePhrase: null, buttons: [] }),
    tally: (personalStats) => report(null, { personalStats }),
    refused: (message) => {
      console.log("Server error:", message);
      // A refusal can follow a change the page made ahead of the server (a category ticked as its list went): the
      // ticks go back to the server's.
      const enabledCategories = link?.state?.enabledCategories;
      report(null, enabledCategories ? { serverError: message, enabledCategories: [...enabledCategories] } : { serverError: message });
    },
    restarting: () => {
      console.log("The server is restarting");
      // The server pauses the round while it restarts: so does the bar, at this moment.
      report(null, { timerFrozenAt: new Date() });
    },
    build: (build) => {
      if (builds?.serverBuild(build)) console.log(`The server runs build ${build}; this page is ${BUILD_ID}: reloading at the next break`);
    },
    closed: (why) => {
      // Another wire: this page is out of date. It reloads into the new one (once per tab).
      if (why === BAD_VERSION) builds?.serverBuild("another-wire");
      report(null, { connected: false, ...CLOSED[why] });
      show();
    },
    link: () => {
      if (link && link.linkState !== "joined") report(null, { connected: false });
      show();
    },
  };
}

/** Joins the game `gameid`, or makes one ('') and calls `made(code)` with its code. */
/** @param {string} gameid @param {((code: string) => void)} [made] */
function open(gameid, made) {
  if (link && link.code === gameid && link.linkState !== "closed") return;
  if (link) link.close();
  started = false;
  report(null, { gameNotFound: false, gameFullError: 0, gameReplaced: false, unreachable: false, serverError: null });
  link = new GameLink({ server: SOCKET_URL, on: handlers(made) });
  link.open(gameid);
}

// Retry: after two minutes away (the link's own retry), or for a server that couldn't be reached at all.
function retry() {
  if (!link) return;
  if (link.linkState === "closed") open(/** @type {string} */ (link.code));
  else link.retry();
}

// From App's tick: a new build's reload waits for a natural break (no round running, or the page hidden).
function poll(activity) {
  if (builds && builds.poll(activity)) return;
  show();
}

function createGame(cb) {
  console.log("Creating game...");
  open("", (gameid) => {
    console.log("Game Created:", gameid);
    window.location.hash = gameid;
    cb(gameid);
  });
}

function subscribeToGame(gameid) {
  console.log("Joining game:", gameid);
  open(gameid);
}

export default {
  setup,
  poll,
  retry,
  createGame,
  subscribeToGame,
  ready: () => link && link.ready(),
  handleClickPhrase: (playerid, gameid, phrase) => link && link.tap(phrase),
  updateCategories: (gameid, categories) => link && link.categories(categories),
  addList: (gameid, list) => link && link.addList(list),
  updateList: (gameid, key, list) => link && link.updateList(key, list),
  removeList: (gameid, key) => link && link.removeList(key),
};
