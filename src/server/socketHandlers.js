// Socket event handlers, split out of server.js so they can be tested.
// Every handler validates its payload and runs inside safe(), so a bad
// message gets a "serverError" event back and never throws out of the process.

const { validateList } = require("./customLists");

const ID_RE = /^[A-Za-z0-9]{1,64}$/;

// Players in one game: the 51st gets "gameFullError" (Sterling, 2026-12-08: every timeline game's room holds 50,
// well above practical use).
const MAX_PLAYERS = 50;

const isId = (v) => typeof v === "string" && ID_RE.test(v);
const isObj = (v) => v !== null && typeof v === "object" && !Array.isArray(v);

// onResume: called when a page comes back as its player (a known player id with
// no socket left, on a socket's first subscribe): after a restart, a dropped
// connection or a reload. server.js counts it in kitten_players_resumed_total.
// onFull: called when a page is refused because its game holds MAX_PLAYERS (server.js counts it).
function attach(io, gameManager, playerManager, { onResume, onFull } = {}) {
  io.on("connection", (client) => {
    const fail = (message) => client.emit("serverError", { message });
    // The player this socket joined as: lists belong to it.
    let me = null;
    let subscribed = false;

    // Wrap a handler: validate with fn, never throw. Once the server is stopping
    // for a restart (handoff.js pause), its games are saved: nothing changes them.
    const safe = (name, fn) => (payload) => {
      if (gameManager.stopping) return;
      try {
        fn(payload);
      } catch (err) {
        console.error(`Handler ${name} failed:`, err);
        fail("Server error.");
      }
    };

    // Look up an existing game from a payload, or report why not.
    const existingGame = (gameid) => {
      if (!isId(gameid)) return fail("Invalid game id."), null;
      const game = gameManager.getById(gameid);
      if (!game) return fail("Game not found."), null;
      return game;
    };

    client.on(
      "ready",
      safe("ready", (info) => {
        if (!isObj(info)) return fail("Invalid message.");
        const game = existingGame(info.gameid);
        if (game) game.generateRound();
      }),
    );

    client.on(
      "createGame",
      safe("createGame", () => {
        const newGame = gameManager.createGame();
        client.emit("gameCreated", newGame.id);
      }),
    );

    client.on(
      "subscribeToGame",
      safe("subscribeToGame", (info) => {
        if (!isObj(info) || !isId(info.gameid)) return fail("Invalid message.");
        if (info.playerid != null && !isId(info.playerid)) {
          return fail("Invalid player id.");
        }
        const game = gameManager.getOrCreateById(info.gameid);
        if (!(info.playerid && game.players[info.playerid]) && Object.keys(game.players).length >= MAX_PLAYERS) {
          onFull?.();
          client.emit("gameFullError", { max: MAX_PLAYERS });
          return;
        }
        const known = info.playerid ? playerManager.playersByPlayerid[info.playerid] : undefined;
        const resumed = !subscribed && !!known && known.clients.length === 0;
        subscribed = true;
        let player;
        if (info.playerid) {
          player = playerManager.addClientToPlayer(client, info.playerid);
        } else if (game.started) {
          client.emit("gameInProgressError");
          return;
        } else {
          player = playerManager.addPlayer(client);
        }
        game.addPlayer(player);

        me = player;
        const leave = () => {
          if (me === player) me = null;
          player.removeClient(client);
          game.removePlayer(player);
          game.emitPlayerCount();
        };
        client.on("disconnect", safe("disconnect", leave));
        client.on("unsubscribeFromGame", safe("unsubscribeFromGame", leave));

        game.emitPlayerCount();
        client.emit("gameSettings", game.getSettingsPayload(player));
        // A page that joins a round, or comes back to one, gets where it stands:
        // its phrase and buttons, the score and the time left.
        if (game.started) {
          player.emitStartGame();
          client.emit("updateScore", { numCorrect: game.numCorrect, numIncorrect: game.numIncorrect });
          client.emit("timer", game.timerPayload());
        } else if (resumed && game.gameOver && game.dealt.has(player.id)) {
          // The round ended while this page was away: its result.
          client.emit("updateScore", { numCorrect: game.numCorrect, numIncorrect: game.numIncorrect });
          client.emit("gameOver", {
            correctClicks: player.correctClicks,
            incorrectClicks: player.incorrectClicks,
            othersClicked: player.othersClicked,
          });
        }
        if (resumed) onResume?.(player);
      }),
    );

    client.on(
      "updateCategories",
      safe("updateCategories", (info) => {
        if (!isObj(info)) return fail("Invalid message.");
        const game = existingGame(info.gameid);
        if (!game) return;
        const cats = info.categories;
        if (
          !Array.isArray(cats) ||
          cats.length === 0 ||
          cats.length > game.categoryKeys().length ||
          !cats.every((c) => typeof c === "string" && game.categoryKeys().includes(c))
        ) {
          return fail("Invalid categories.");
        }
        // Changes after the start are ignored; the panel is locked then.
        if (game.started) return;
        game.updateEnabledCategories([...new Set(cats)]);
      }),
    );

    // Custom lists: the game, and this socket's player in it, or an error.
    const listGame = (info) => {
      if (!isObj(info)) return fail("Invalid message."), null;
      const game = existingGame(info.gameid);
      if (!game) return null;
      if (!me || !game.players[me.id]) return fail("Join the game first."), null;
      return game;
    };
    const report = (result) => result.error && fail(result.error);

    client.on(
      "addList",
      safe("addList", (info) => {
        const game = listGame(info);
        if (!game) return;
        if (info.clientId != null && !isId(info.clientId)) return fail("Invalid list id.");
        const list = validateList(info.name, info.phrases);
        if (list.error) return fail(list.error);
        report(game.addCustomList(me.id, list, info.clientId));
      }),
    );

    client.on(
      "updateList",
      safe("updateList", (info) => {
        const game = listGame(info);
        if (!game) return;
        if (!isId(info.key)) return fail("Unknown list.");
        const list = validateList(info.name, info.phrases);
        if (list.error) return fail(list.error);
        report(game.updateCustomList(me.id, info.key, list));
      }),
    );

    client.on(
      "removeList",
      safe("removeList", (info) => {
        const game = listGame(info);
        if (!game) return;
        if (!isId(info.key)) return fail("Unknown list.");
        report(game.removeCustomList(me.id, info.key));
      }),
    );

    client.on(
      "clickPhrase",
      safe("clickPhrase", (info) => {
        if (!isObj(info) || typeof info.phrase !== "string") {
          return fail("Invalid message.");
        }
        const game = existingGame(info.gameid);
        if (!game) return;
        if (!isId(info.playerid) || !game.players[info.playerid]) {
          return fail("Unknown player.");
        }
        game.handleClickPhrase(info.phrase, info.playerid);
      }),
    );
  });
}

module.exports = { attach, isId, MAX_PLAYERS };
