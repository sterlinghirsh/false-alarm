// A phrase as games deal them: { Phrase, Type, ... }.
const isPhrase = (p) => p !== null && typeof p === "object" && typeof p.Phrase === "string";
const count = (v) => (Number.isInteger(v) && v >= 0 ? v : 0);

module.exports = class Player {
  // client: the player's first socket, or none (a player restored after a restart).
  constructor(client, playerid) {
    this.id = playerid;
    this.clients = client ? [client] : [];
    this.lastSeen = Date.now();
    this.reset();
  }

  // For kitten's restart handoff (handoff.js): everything but the sockets.
  toSave() {
    return {
      id: this.id,
      phrases: this.phrases,
      buttons: this.buttons,
      correctClicks: this.correctClicks,
      incorrectClicks: this.incorrectClicks,
      othersClicked: this.othersClicked,
      lastSeen: this.lastSeen,
      connected: this.clients.length > 0,
    };
  }

  // A player from toSave(), with no sockets until its page subscribes again with
  // its id. One the restart cut off counts as seen at the restore.
  static fromSave(p, now = Date.now()) {
    const player = new this(null, p.id);
    player.phrases = (Array.isArray(p.phrases) ? p.phrases : []).filter(isPhrase);
    player.buttons = (Array.isArray(p.buttons) ? p.buttons : []).filter(isPhrase);
    player.correctClicks = count(p.correctClicks);
    player.incorrectClicks = count(p.incorrectClicks);
    player.othersClicked = count(p.othersClicked);
    player.lastSeen = !p.connected && Number.isFinite(p.lastSeen) ? p.lastSeen : now;
    return player;
  }

  reset() {
    this.phrases = [];
    this.buttons = [];
    this.correctClicks = 0;
    this.incorrectClicks = 0;
    this.othersClicked = 0;
  }

  addClient(client) {
    this.clients.push(client);
    this.lastSeen = Date.now();
  }

  removeClient(client) {
    this.clients = this.clients.filter((c) => c !== client);
    this.lastSeen = Date.now();
  }

  addPhrase(phrase) {
    this.phrases.push(phrase);
  }

  addButton(button) {
    this.buttons.push(button);
  }

  emitPlayerid() {
    for (let client of this.clients) {
      client.emit('setPlayerid', this.id);
    }
  }

  emitPhrase() {
    if (this.phrases.length === 0) return;
    for (let client of this.clients) {
      client.emit('updatePhrase', this.phrases[0]);
    }
  }

  emitButtons() {
    const sortedButtons = this.buttons.slice(0, 4);
    sortedButtons.sort((a, b) => a.Phrase.localeCompare(b.Phrase));
    for (let client of this.clients) {
      client.emit('updateButtons', sortedButtons);
    }
  }

  emitStartGame() {
    this.emitPhrase();
    this.emitButtons();
    this.emit('startGame');
  }

  emitPlayerCount(count) {
    this.emit('updatePlayerCount', count);
  }

  emitScore(numCorrect, numIncorrect) {
    this.emit('updateScore', {numCorrect, numIncorrect});
  }

  emitGameOver() {
    this.emit('gameOver', {
      correctClicks: this.correctClicks,
      incorrectClicks: this.incorrectClicks,
      othersClicked: this.othersClicked
    });
  }

  emit(name, value) {
    for (let client of this.clients) {
      client.emit(name, value);
    }
  }

  nextPhrase() {
    this.phrases.shift();
    this.emitPhrase();
  }

  removeButton(phraseToRemove) {
    this.buttons = this.buttons.filter(button =>
     phraseToRemove !== button.Phrase);
    this.emitButtons();
  }
}

