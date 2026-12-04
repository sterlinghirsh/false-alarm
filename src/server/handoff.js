// What one server process hands the next on a restart (a deploy or a reboot):
// kitten's smooth restarts (kitten/README.md "Restarts", through
// kitten/server-node/restart.mjs). On SIGTERM server.js tells every page "kitten:restarting",
// saves the games and players here into $DATA_DIR/handoff.json, and closes the
// sockets; the next process restores them before it listens. Each page then
// reconnects and subscribes again with the player id it keeps in sessionStorage,
// and finds its game, its phrase, its buttons, the score and the round's timer as
// they were: the restart paused the round.

const Game = require("./Game");
const Player = require("./Player");
const { isId } = require("./socketHandlers");

// The handoff's wire version: the next process restores only a handoff written
// under the same one. Raise it when the socket protocol or this format changes
// incompatibly; the deploy then starts its games fresh. Never the build id.
const WIRE = 1;
// How long a restored game waits for a player the restart cut off. Past it the
// player leaves the game as a dropped socket does (kitten's seats wait 30 s too);
// it can still come back with its id while PlayerManager keeps it.
const RESUME_GRACE_MS = 30 * 1000;

// The body of the handoff: { rooms: [{ id, state }], players: [...] }.
function save(gameManager, playerManager, now = Date.now()) {
  return {
    rooms: Object.values(gameManager.games).map((game) => ({ id: game.id, state: game.toSave(now) })),
    players: Object.values(playerManager.playersByPlayerid).map((player) => player.toSave()),
  };
}

// After the save: every round stops (no endGame fires while the sockets close)
// and the handlers ignore what still arrives (socketHandlers checks stopping).
function pause(gameManager) {
  gameManager.stopping = true;
  for (const game of Object.values(gameManager.games)) game.destroy();
}

// Puts a handoff's games and players back. Returns how many games it restored.
function restore(handoff, gameManager, playerManager, now = Date.now()) {
  const players = new Map();
  for (const p of Array.isArray(handoff.players) ? handoff.players : []) {
    if (!p || !isId(p.id)) continue;
    const player = Player.fromSave(p, now);
    players.set(player.id, player);
    playerManager.playersByPlayerid[player.id] = player;
  }
  let n = 0;
  for (const room of Array.isArray(handoff.rooms) ? handoff.rooms : []) {
    if (!room || !isId(room.id) || !room.state || typeof room.state !== "object") continue;
    const id = room.id.toLowerCase();
    gameManager.games[id]?.destroy();
    gameManager.games[id] = Game.fromSave(id, room.state, players, now);
    n++;
  }
  return n;
}

// Run RESUME_GRACE_MS after a restore: restored players whose page never came
// back leave their games, so the round stops waiting on their phrases.
function dropAbsent(gameManager) {
  let dropped = 0;
  for (const game of Object.values(gameManager.games)) {
    const gone = Object.values(game.players).filter((p) => p.clients.length === 0);
    for (const player of gone) game.removePlayer(player);
    if (gone.length > 0) game.emitPlayerCount();
    dropped += gone.length;
  }
  return dropped;
}

module.exports = { WIRE, RESUME_GRACE_MS, save, pause, restore, dropAbsent };
