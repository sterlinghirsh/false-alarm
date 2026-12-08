import { io } from "socket.io-client";
import { Link, LINK_TIMING } from "./link";

// The realtime server. A deploy builds the page with VITE_SOCKET_URL set to
// the server's origin (https://false-alarm.rt.sterlinghirsh.com); without it the
// page talks to its own origin (local `npm start` with a dev server alongside).
export const SOCKET_URL = import.meta.env.VITE_SOCKET_URL || undefined;
// This page's build: the deploy sets it to the server's BUILD_ID ('dev' locally).
export const BUILD_ID = import.meta.env.VITE_BUILD_ID || "dev";
// The server is about to restart (kitten/server-node/restart.mjs's RESTARTING_EVENT):
// it pauses the round until it is back.
export const RESTARTING_EVENT = "kitten:restarting";
// The server's build, sent on every connect.
export const BUILD_EVENT = "kitten:build";

let subscribed = false;

let socket;
// The connection's state and notice (link.js), and its two timers.
let link = null;
let shown = null;
const timers = { notice: null, giveUp: null };
// The game this page is in, and whether it subscribed again since the last drop
// (an emit made while offline is sent on reconnect, before the "connect" event).
let currentGameid = null;
let subscribedSinceDrop = false;
let report = () => {};

// The round's timer from the server ({ left, max } in ms), or from this page's
// clock for a server that sends none.
const timerState = (t) =>
   t && Number.isFinite(t.left) && Number.isFinite(t.max)
      ? { timerStartDate: new Date(Date.now() - (t.max - t.left)), serverMaxTime: t.max, timerFrozenAt: null }
      : { timerStartDate: new Date(), serverMaxTime: null, timerFrozenAt: null };

function clearTimers() {
   clearTimeout(timers.notice);
   clearTimeout(timers.giveUp);
   timers.notice = timers.giveUp = null;
}

// Hands the notice to the page when it changed.
function show() {
   const v = link.view();
   if (shown && shown.text === v.text && shown.retry === v.retry) return;
   shown = v;
   report(null, { link: v.text === null ? null : v });
}

// Two minutes without the server: stop socket.io's retries until Retry.
function giveUp() {
   timers.giveUp = null;
   if (!link.giveUp()) return;
   socket.disconnect();
   show();
}

function setup(updateState) {
   report = updateState;
   link = new Link({ build: BUILD_ID });
   shown = null;
   socket = io(SOCKET_URL, {
      path: "/socket.io/",
      reconnectionDelay: LINK_TIMING.firstRetryMs,
      reconnectionDelayMax: LINK_TIMING.maxRetryMs,
      randomizationFactor: LINK_TIMING.randomizationFactor,
   });
   socket.on("connect_error", (err) => {
      console.log("Cannot reach the game server:", err && err.message);
      // Before the first connect, the banner as always; after a drop, the notice.
      if (link.state === "connecting") {
         updateState(null, {
            serverError: "Can't reach the game server. Retrying...",
         });
      }
   });
   // The server reports a bad request (unknown game, bad message) this way.
   socket.on("serverError", (info) => {
      const message = (info && info.message) || "Server error.";
      console.log("Server error:", message);
      updateState(null, { serverError: message });
   });
   socket.on(RESTARTING_EVENT, () => {
      console.log("The server is restarting");
      link.serverRestarting();
      // The server pauses the round while it restarts: so does the bar, at this moment.
      updateState(null, { timerFrozenAt: new Date() });
      show();
   });
   socket.on("disconnect", (reason) => {
      console.log("Disconnected from server:", reason);
      updateState(null, { connected: false });
      if (!link.dropped()) return;
      subscribedSinceDrop = false;
      // socket.io leaves a close the server asked for to the page: retry it too.
      if (reason === "io server disconnect") socket.connect();
      clearTimers();
      timers.notice = setTimeout(show, LINK_TIMING.noticeAfterMs);
      timers.giveUp = setTimeout(giveUp, LINK_TIMING.giveUpAfterMs);
      show();
   });

   socket.on("connect", () => {
      const again = link.state !== "connecting";
      console.log(again ? "Reconnected to server" : "Connected to server");
      link.connected();
      clearTimers();
      updateState(null, { connected: true, everConnected: true, serverError: null });
      // Back after a drop or a restart: the same game, as the same player.
      if (again && currentGameid && !subscribedSinceDrop) {
         socket.emit("subscribeToGame", { gameid: currentGameid, playerid: sessionStorage.getItem("playerid") });
      }
      show();
   });
   socket.on(BUILD_EVENT, (build) => {
      if (link.serverBuild(build)) {
         console.log(`The server runs build ${build}; this page is ${BUILD_ID}: reloading at the next break`);
         show();
      }
   });

   if (socket.connected) {
      console.log("Already connected to server");
      updateState(null, { connected: true, everConnected: true });
   }
}

// The Retry button, once the page gave up: try again at once.
function retry() {
   if (!link || !link.retry()) return;
   socket.connect();
   clearTimers();
   timers.giveUp = setTimeout(giveUp, LINK_TIMING.giveUpAfterMs);
   show();
}

// From App's tick: a new build's reload waits for a natural break (no round
// running, or the page hidden).
function poll(activity) {
   if (link) link.poll(activity);
}

function createGame(cb) {
   socket.on("gameCreated", (gameid) => {
      console.log("Game Created:", gameid);
      window.location.hash = gameid;
      cb(gameid);
   });

   console.log("Creating game...");
   socket.emit("createGame");
}

// None of this depends on the gameid
function subscribeOnce(updateState) {
   subscribed = true;

   socket.on("updatePhrase", (newPhrase) =>
      updateState(null, { activePhrase: newPhrase }),
   );
   socket.on("updateButtons", (newButtons) =>
      updateState(null, { buttons: newButtons }),
   );

   const playerid = sessionStorage.getItem("playerid");
   updateState(null, { playerid });
   socket.on("setPlayerid", (playerid) => {
      console.log("Setting playerid: ", playerid);
      sessionStorage.setItem("playerid", playerid);
      updateState(null, { playerid });
   });

   socket.on("startGame", () => {
      console.log("Game starting");
      updateState(null, {
         started: true,
         startDate: new Date(),
         timerStartDate: new Date(),
         timerFrozenAt: null,
      });
   });
   // The round's timer: at each right tap, and after a wrong one or a return.
   socket.on("startTimer", (timer) => updateState(null, timerState(timer)));
   socket.on("timer", (timer) => updateState(null, timerState(timer)));

   socket.on("updatePlayerCount", (playerCount) => {
      console.log("Player count: ", playerCount);
      updateState(null, { playerCount });
   });

   socket.on("updateScore", (scoreInfo) =>
      updateState(null, {
         numCorrect: scoreInfo.numCorrect,
         numIncorrect: scoreInfo.numIncorrect,
      }),
   );

   socket.on("gameFullError", (info) => {
      updateState(null, { gameFullError: (info && info.max) || 50 });
   });

   socket.on("gameInProgressError", () => {
      console.log("Game in progress error");
      updateState(null, { gameInProgressError: true });
   });

   socket.on("gameOver", (personalStats) => {
      console.log("Game over", personalStats);
      updateState(null, {
         started: false,
         gameOver: true,
         personalStats,
         timerFrozenAt: null,
      });
   });

   socket.on("gameSettings", ({ allCategories, enabledCategories, categoryCounts, selectedWordCount, customLists }) => {
      console.log("Game settings:", allCategories, enabledCategories);
      updateState(null, { allCategories, enabledCategories, categoryCounts, selectedWordCount, customLists: customLists || [] });
   });
}

function subscribeToGame(gameid, updateState) {
   console.log("Subscribing to game: ", gameid);
   if (subscribed) {
      console.log("Already subscribed, unsubscribing first");
      socket.emit("unsubscribeFromGame");
   } else {
      console.log("SubscribeOnce");
      subscribeOnce(updateState);
   }
   const playerid = sessionStorage.getItem("playerid");
   console.log("SubsribeToGame: ", gameid, playerid);
   currentGameid = gameid;
   subscribedSinceDrop = true;
   socket.emit("subscribeToGame", { gameid, playerid });
}

function ready(gameid) {
   console.log("Ready");
   socket.emit("ready", { gameid });
}

function handleClickPhrase(playerid, gameid, phrase) {
   socket.emit("clickPhrase", { playerid, gameid, phrase });
}

function updateCategories(gameid, categories) {
   socket.emit("updateCategories", { gameid, categories });
}

// Custom lists: the phone's own list, shared with this game only.
function addList(gameid, list) {
   socket.emit("addList", { gameid, clientId: list.id, name: list.name, phrases: list.phrases });
}

function updateList(gameid, key, list) {
   socket.emit("updateList", { gameid, key, name: list.name, phrases: list.phrases });
}

function removeList(gameid, key) {
   socket.emit("removeList", { gameid, key });
}

export default {
   addList,
   poll,
   retry,
   updateList,
   removeList,
   setup,
   createGame,
   subscribeToGame,
   ready,
   handleClickPhrase,
   updateCategories,
};
