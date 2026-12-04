const masterPhrases = require("../phrases.json");
const { LIMITS } = require("./customLists");

// A phrase's Type is a list of categories (older data used a single string).
const typesOf = (p) => (Array.isArray(p.Type) ? p.Type : [p.Type]);

const allCategories = [
  ...new Set(masterPhrases.flatMap(typesOf)),
].sort();

// Categories a new game starts with turned off; players can tick them in the
// lobby. Chamberlain names family members, so it stays out of public games
// unless someone turns it on. Thanksgiving and General 2 are the 2021 phrases
// restored on 2026-11-24 (Replit's 617a16f had cut them); they start off too.
const defaultOffCategories = ["Chamberlain", "General 2", "Thanksgiving"];
const defaultEnabledCategories = allCategories.filter(
  (c) => !defaultOffCategories.includes(c),
);

function getCategoryCounts() {
  const counts = {};
  allCategories.forEach((c) => (counts[c] = 0));
  masterPhrases.forEach((p) => {
    typesOf(p).forEach((t) => {
      if (counts[t] !== undefined) counts[t]++;
    });
  });
  return counts;
}

const categoryCounts = getCategoryCounts();

function shuffle(a) {
  for (let i = a.length - 1; i > 0; --i) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

module.exports = class Game {
  constructor(id) {
    this.id = id;
    this.players = {};
    this.started = false;
    this.gameOver = false;
    this.numCorrect = 0;
    this.numIncorrect = 0;
    this.timerStartDate = new Date();
    this.timeout = null;
    this.lastActivity = Date.now();
    this.allCategories = allCategories;
    this.enabledCategories = new Set(defaultEnabledCategories);
    // Player-made lists for this game only: key -> { key, name, owner, clientId, phrases }.
    this.customLists = new Map();
    this.nextListNumber = 1;
    // Who was dealt into the last round: a page of theirs that comes back after
    // it ended is told its result (socketHandlers).
    this.dealt = new Set();
  }

  // Built-in categories plus this game's custom list keys.
  categoryKeys() {
    return [...this.allCategories, ...this.customLists.keys()];
  }

  // Adds a validated list for its owner and ticks it. Returns the key, or an
  // error string. The owner is the player whose socket sent it.
  addCustomList(owner, { name, phrases }, clientId) {
    if (this.started) return { ignored: true };
    if (this.customLists.size >= LIMITS.listsPerGame) {
      return { error: `A game can have at most ${LIMITS.listsPerGame} custom lists.` };
    }
    const key = `list${this.nextListNumber++}`;
    this.customLists.set(key, { key, name, owner, clientId: clientId || null, phrases });
    this.enabledCategories.add(key);
    this.touch();
    this.emitGameSettings();
    return { key };
  }

  // Only the player who added a list may change or remove it.
  ownedList(owner, key) {
    const list = this.customLists.get(key);
    if (!list) return { error: "Unknown list." };
    if (list.owner !== owner) return { error: "Only the phone that added a list can change it." };
    return { list };
  }

  updateCustomList(owner, key, { name, phrases }) {
    if (this.started) return { ignored: true };
    const { list, error } = this.ownedList(owner, key);
    if (error) return { error };
    list.name = name;
    list.phrases = phrases;
    this.touch();
    this.emitGameSettings();
    return { key };
  }

  removeCustomList(owner, key) {
    if (this.started) return { ignored: true };
    const { error } = this.ownedList(owner, key);
    if (error) return { error };
    this.customLists.delete(key);
    this.enabledCategories.delete(key);
    // The last-category guard: never leave a game with nothing ticked.
    if (this.enabledCategories.size === 0) {
      this.enabledCategories = new Set(defaultEnabledCategories);
    }
    this.touch();
    this.emitGameSettings();
    return { key };
  }

  // The phrases a round deals: enabled built-ins plus enabled custom lists,
  // each phrase text once (a custom phrase that repeats a built-in one is
  // dropped, since taps match by text).
  phrasePool() {
    const enabled = this.enabledCategories;
    const seen = new Set();
    const pool = [];
    const add = (p) => {
      const k = p.Phrase.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      pool.push(p);
    };
    masterPhrases.filter((p) => typesOf(p).some((t) => enabled.has(t))).forEach(add);
    for (const list of this.customLists.values()) {
      if (!enabled.has(list.key)) continue;
      list.phrases.forEach((text) => add({ Phrase: text, Type: [list.key] }));
    }
    return pool;
  }

  touch() {
    this.lastActivity = Date.now();
  }

  destroy() {
    if (this.timeout) clearTimeout(this.timeout);
    this.timeout = null;
  }

  addPlayer(player) {
    this.touch();
    this.players[player.id] = player;
  }

  removePlayer(player) {
    delete this.players[player.id];
  }

  // Returns false (and changes nothing) once started, or when no known
  // category is left: the last category can't be turned off.
  updateEnabledCategories(categories) {
    if (this.started || !Array.isArray(categories)) return false;
    const keys = this.categoryKeys();
    const valid = categories.filter((c) => keys.includes(c));
    if (valid.length === 0) return false;
    this.touch();
    this.enabledCategories = new Set(valid);
    this.emitGameSettings();
    return true;
  }

  getSelectedWordCount() {
    return this.phrasePool().length;
  }

  // What every player sees. With a player, their own lists carry mine: true and
  // the clientId their phone saved them under; owners are never sent.
  getSettingsPayload(player) {
    const counts = { ...categoryCounts };
    const customLists = [...this.customLists.values()].map((l) => {
      counts[l.key] = l.phrases.length;
      const mine = !!player && l.owner === player.id;
      return mine
        ? { key: l.key, name: l.name, count: l.phrases.length, mine, clientId: l.clientId }
        : { key: l.key, name: l.name, count: l.phrases.length, mine };
    });
    return {
      allCategories: this.allCategories,
      enabledCategories: [...this.enabledCategories],
      categoryCounts: counts,
      customLists,
      selectedWordCount: this.getSelectedWordCount(),
    };
  }

  emitGameSettings() {
    this.forEachPlayer((player) => player.emit("gameSettings", this.getSettingsPayload(player)));
  }

  generateRound() {
    this.touch();
    const playerids = Object.keys(this.players);
    const numPlayers = playerids.length;
    let filtered = this.phrasePool();
    if (filtered.length === 0) {
      filtered = masterPhrases.slice(0);
    }
    const phrases = filtered.slice(0);

    shuffle(phrases);

    this.forEachPlayer((player) => player.reset());
    this.dealt = new Set(playerids);
    let curPlayer = 0;
    let curPhrase;
    while (phrases.length > 0) {
      if (curPlayer === 0) {
        shuffle(playerids);
      }
      let otherPlayer = (curPlayer + 1) % numPlayers;
      curPhrase = phrases.shift();
      this.players[playerids[curPlayer]].addPhrase(curPhrase);
      this.players[playerids[otherPlayer]].addButton(curPhrase);
      // This is the same as figuring out otherPlayer just for now.
      curPlayer = (curPlayer + 1) % numPlayers;
    }

    this.started = true;
    this.numCorrect = 0;
    this.numIncorrect = 0;
    this.forEachPlayer((player) => player.emitStartGame());
    this.startTimer();
    this.emitScore();
  }

  emitPlayerCount() {
    const values = Object.values(this.players);
    const count = values.length;
    values.forEach((player) =>
      player.emitPlayerCount(Object.keys(this.players).length),
    );
  }

  // startTimer carries the time the round has left and its whole time, in ms
  // (pages from before 2026-12 ignore it and time the bar themselves).
  emitStartTimer() {
    const timer = this.timerPayload();
    this.forEachPlayer((player) => player.emit("startTimer", timer));
  }

  // The round's timer after a wrong tap shortened it.
  emitTimer() {
    const timer = this.timerPayload();
    this.forEachPlayer((player) => player.emit("timer", timer));
  }

  // { left, max }: ms until endGame, and the round's whole time at this score.
  timerPayload(now = Date.now()) {
    const max = this.getMaxTime();
    return { left: Math.max(0, max - (now - this.timerStartDate)), max };
  }

  emitScore() {
    this.forEachPlayer((player) =>
      player.emitScore(this.numCorrect, this.numIncorrect),
    );
  }

  forEachPlayer(fn) {
    const values = Object.values(this.players);
    values.forEach((player) => fn(player));
  }

  // copied in src/App.js
  getMaxTime() {
    const baseTime = 1000; // ms
    const startTime = 9000; // ms
    const numCorrectBase = 0.95;
    return (
      baseTime +
      Math.round(
        startTime *
          Math.pow(numCorrectBase, this.numCorrect + this.numIncorrect * 2),
      )
    );
  }

  endGame() {
    console.log("GAME OVER");
    this.gameOver = true;
    this.started = false;
    this.forEachPlayer((player) => player.emitGameOver());
  }

  updateTimer(time) {
    if (this.timeout !== null) {
      clearTimeout(this.timeout);
    }
    this.timeout = setTimeout(this.endGame.bind(this), Math.max(0, time));
  }

  startTimer() {
    this.timerStartDate = new Date();
    this.updateTimer(this.getMaxTime());
    this.emitStartTimer();
  }

  getElapsed() {
    return new Date() - this.timerStartDate;
  }

  handleClickPhrase(phrase, playerid) {
    this.touch();
    const clickingPlayer = this.players[playerid];
    if (!clickingPlayer) return;
    // Figure out if the phrase is active or not first.
    const playerWithActivePhrase = Object.values(this.players).find(
      (player) => player.phrases.length > 0 && player.phrases[0].Phrase === phrase,
    );

    if (typeof playerWithActivePhrase !== "undefined") {
      // Handle correct phrase
      console.log("CORRECT:", phrase, playerWithActivePhrase.id);
      playerWithActivePhrase.nextPhrase();
      clickingPlayer.removeButton(phrase);
      ++this.numCorrect;
      ++playerWithActivePhrase.othersClicked;
      ++clickingPlayer.correctClicks;
      this.startTimer();
    } else {
      // Handle incorrect phrase
      console.log("INCORRECT:", phrase);
      ++this.numIncorrect;
      ++clickingPlayer.incorrectClicks;
      this.updateTimer(this.getMaxTime() - this.getElapsed());
      this.emitTimer();
    }
    this.emitScore();
  }

  // The game as kitten's restart handoff keeps it (kitten/server-node/restart.mjs;
  // kitten/README.md "Restarts"): plain JSON, its Set and Map as arrays, its
  // players by id (handoff.js saves the players themselves), and a running
  // round's timer as the time it has left. A restart pauses the round: the
  // timer stops at the save and fromSave() starts it again with that time.
  toSave(now = Date.now()) {
    return {
      players: Object.keys(this.players),
      started: this.started,
      gameOver: this.gameOver,
      numCorrect: this.numCorrect,
      numIncorrect: this.numIncorrect,
      lastActivity: this.lastActivity,
      enabledCategories: [...this.enabledCategories],
      customLists: [...this.customLists.values()],
      nextListNumber: this.nextListNumber,
      dealt: [...this.dealt],
      timerLeft: this.started ? this.timerPayload(now).left : null,
    };
  }

  // A game from toSave(), its players looked up in playersById (Player.fromSave).
  // A field that isn't what toSave() writes falls back to a new game's value.
  static fromSave(id, s, playersById, now = Date.now()) {
    const game = new this(id);
    const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);
    game.started = s.started === true;
    game.gameOver = s.gameOver === true;
    game.numCorrect = count(s.numCorrect);
    game.numIncorrect = count(s.numIncorrect);
    if (Number.isFinite(s.lastActivity)) game.lastActivity = s.lastActivity;
    game.nextListNumber = Math.max(1, count(s.nextListNumber));
    game.dealt = new Set((Array.isArray(s.dealt) ? s.dealt : []).filter((pid) => typeof pid === "string"));
    for (const l of Array.isArray(s.customLists) ? s.customLists : []) {
      if (!l || typeof l.key !== "string" || typeof l.name !== "string" || !Array.isArray(l.phrases)) continue;
      const phrases = l.phrases.filter((p) => typeof p === "string");
      game.customLists.set(l.key, { key: l.key, name: l.name, owner: l.owner, clientId: l.clientId ?? null, phrases });
    }
    const keys = new Set(game.categoryKeys());
    const enabled = (Array.isArray(s.enabledCategories) ? s.enabledCategories : []).filter((c) => keys.has(c));
    if (enabled.length > 0) game.enabledCategories = new Set(enabled);
    for (const pid of Array.isArray(s.players) ? s.players : []) {
      const player = playersById.get(pid);
      if (player) game.players[pid] = player;
    }
    if (game.started) game.resumeTimer(Number.isFinite(s.timerLeft) ? s.timerLeft : game.getMaxTime(), now);
    return game;
  }

  // Starts the endGame timer with `left` ms to go, as if the round had already
  // run the rest of getMaxTime(): a wrong tap later shortens it from there.
  resumeTimer(left, now = Date.now()) {
    const max = this.getMaxTime();
    const ms = Math.max(0, Math.min(left, max));
    this.timerStartDate = new Date(now - (max - ms));
    this.updateTimer(ms);
  }
};

module.exports.allCategories = allCategories;
module.exports.categoryCounts = categoryCounts;
module.exports.defaultEnabledCategories = defaultEnabledCategories;
module.exports.defaultOffCategories = defaultOffCategories;
