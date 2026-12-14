import React, { Component } from "react";
import "./App.css";
import API from "./api";
import GameView from "./gameView";
import ReadyView from "./ReadyView";
import LinkNotice from "./LinkNotice";

// A newer connection with this tab's seat (a duplicated tab) took it over.
function GameReplaced() {
  return (
    <h2 className="gameError">
      This game is open in another tab.
      <button onClick={() => window.location.reload()}>Play here</button>
    </h2>
  );
}

function GameFullError({ max }) {
  return (
    <h2 className="gameError">
      This game is full: {max} players are already in it.
      <button onClick={() => window.location.reload()}>Try again</button>
    </h2>
  );
}

// A code nobody made (or a game that ended long ago): start a new one.
function GameNotFound() {
  return (
    <h2 className="gameError">
      There's no game with this code.
      <button onClick={() => { window.location.hash = ""; window.location.reload(); }}>New game</button>
    </h2>
  );
}

function ConnectingMessage() {
  return <h2 className="connecting">Connecting...</h2>;
}

function ServerError({ message, onDismiss, onRetry }) {
  return (
    <div className="serverError" role="alert">
      {message}
      {onDismiss && (
        <button className="serverErrorDismiss" onClick={onDismiss}>
          OK
        </button>
      )}
      {onRetry && (
        <button className="serverErrorDismiss" onClick={onRetry}>
          Retry
        </button>
      )}
    </div>
  );
}

/** @extends {Component<{}, import('./state-types.d.ts').AppState>} */
class App extends Component {
  constructor(props) {
    super(props);
    /** @type {import('./state-types.d.ts').AppState} */
    this.state = {
      gameid: window.location.hash ? window.location.hash.substring(1) : null,
      activePhrase: { Phrase: "Loading...", type: "None" },
      buttons: [],
      started: false,
      gameOver: false,
      startDate: null,
      playerid: null,
      playerCount: 0,
      numCorrect: 0,
      numIncorrect: 0,
      timerStartDate: new Date(),
      maxTime: 10000,
      gameReplaced: false,
      // In a round this phone wasn't dealt into (it arrived, or was away, at the deal): it plays the next.
      waiting: false,
      gameFullError: 0,
      gameNotFound: false,
      // The server's welcomes so far (the first, then one after each drop or restart).
      joins: 0,
      // The server couldn't be reached at all (no game yet): the error offers Retry.
      unreachable: false,
      connected: false,
      // Connected at least once: a later drop keeps the game on screen while the
      // page reconnects (link.js), with the notice over it.
      everConnected: false,
      link: null,
      // The server's timer for the round ({ left, max } from startTimer/timer), and
      // when the server paused the round for a restart (the bar holds there).
      serverMaxTime: null,
      timerFrozenAt: null,
      joinCode: "",
      personalStats: null,
      serverError: null,
      allCategories: [],
      enabledCategories: [],
      categoryCounts: {},
      selectedWordCount: 0,
      customLists: [],
    };

    this.onReady = this.onReady.bind(this);
    this.onPhraseButtonClick = this.onPhraseButtonClick.bind(this);
    this.handleJoinCodeChange = this.handleJoinCodeChange.bind(this);
    this.handleJoin = this.handleJoin.bind(this);
    this.handleCategoryToggle = this.handleCategoryToggle.bind(this);
  }
  joinGame(joinGameid) {
    const joinGameidLower = joinGameid.toLowerCase();
    if (joinGameid !== joinGameidLower) {
      joinGameid = joinGameidLower;
      window.location.hash = joinGameid;
    }
    console.log("Joining game", joinGameid);
    this.setState({ gameid: joinGameid });
    API.subscribeToGame(joinGameid);
  }

  // The round's whole time at this score, from the server's timer (crates/fa-server game::max_time).
  getMaxTime() {
    return this.state.serverMaxTime || 10000;
  }

  handleJoinCodeChange(e) {
    this.setState({ joinCode: e.target.value });
  }

  handleJoin(e) {
    e.preventDefault();
    // Changing the hash triggers the hashchange event and joins.
    window.location.hash = this.state.joinCode.toLowerCase();

    this.setState({ joinCode: "" });
  }

  componentDidMount() {
    console.log("App Did Mount");
    setInterval(() => {
      // A new build's reload waits for a break: no round running, or the page hidden.
      API.poll({ atBreak: !this.state.started || document.visibilityState === "hidden" });
      // Only a round's bar moves: between rounds the page doesn't redraw.
      if (!this.state.started) return;
      const maxTime = this.getMaxTime();
      const clientDate = this.state.timerFrozenAt || new Date();
      const timeUsed = clientDate.getTime() - this.state.timerStartDate.getTime();
      const timeLeft = maxTime - timeUsed;
      this.setState({
        timeLeft,
        maxTime,
      });
    }, 100);

    API.setup((err, update) => this.setState(state => ({...state, ...update})));

    if (this.state.gameid) {
      this.joinGame(this.state.gameid);
    } else {
      API.createGame((gameid) => this.joinGame(gameid));
    }

    window.addEventListener("hashchange", () => {
      console.log("Hash changed to " + window.location.hash);
      const gameid = window.location.hash?.substring(1);
      if (gameid && gameid !== this.state.gameid) {
        this.joinGame(gameid);
      }
    });
  }
  onReady() {
    console.log("ON READY");
    API.ready();
  }
  // The phrase as dealt (the button's text as rendered could differ: innerText follows CSS and white space).
  onPhraseButtonClick(phrase) {
    console.log("Clicked a button!", phrase);
    API.handleClickPhrase(this.state.playerid, this.state.gameid, phrase);
  }

  handleCategoryToggle(category) {
    const enabled = new Set(this.state.enabledCategories);
    if (enabled.has(category)) {
      enabled.delete(category);
    } else {
      enabled.add(category);
    }
    const newEnabled = [...enabled];
    this.setState({ enabledCategories: newEnabled });
    API.updateCategories(this.state.gameid, newEnabled);
  }

  render() {
    const view = this.renderView();
    return (
      <>
        <LinkNotice view={this.state.link} onRetry={() => API.retry()} joins={this.state.joins} />
        {this.state.serverError && (
          <ServerError
            message={this.state.serverError}
            onDismiss={
              this.state.connected
                ? () => this.setState({ serverError: null })
                : null
            }
            onRetry={this.state.unreachable ? () => API.retry() : null}
          />
        )}
        {view}
      </>
    );
  }

  renderView() {
    if (this.state.gameReplaced) {
      return <GameReplaced />;
    } else if (this.state.gameNotFound) {
      return <GameNotFound />;
    } else if (this.state.gameFullError) {
      return <GameFullError max={this.state.gameFullError} />;
    } else if (!this.state.connected && !this.state.everConnected) {
      return <ConnectingMessage />;
    } else if (!this.state.started) {
      return (
        <ReadyView
          gameOver={this.state.gameOver}
          personalStats={this.state.personalStats}
          onReady={this.onReady}
          playerCount={this.state.playerCount}
          numCorrect={this.state.numCorrect}
          numIncorrect={this.state.numIncorrect}
          gameid={this.state.gameid}
          handleJoinCodeChange={this.handleJoinCodeChange}
          handleJoin={this.handleJoin}
          joinCode={this.state.joinCode}
          allCategories={this.state.allCategories}
          enabledCategories={this.state.enabledCategories}
          categoryCounts={this.state.categoryCounts}
          selectedWordCount={this.state.selectedWordCount}
          onCategoryToggle={this.handleCategoryToggle}
          customLists={this.state.customLists}
          onAddList={(list) => API.addList(this.state.gameid, list)}
          onUpdateList={(key, list) => API.updateList(this.state.gameid, key, list)}
          onRemoveList={(key) => API.removeList(this.state.gameid, key)}
          started={this.state.started}
        />
      );
    } else {
      return (
        <GameView
          timeLeft={this.state.timeLeft}
          maxTime={this.state.maxTime}
          onPhraseButtonClick={this.onPhraseButtonClick}
          activePhrase={this.state.activePhrase}
          buttons={this.state.buttons}
          playerCount={this.state.playerCount}
          numCorrect={this.state.numCorrect}
          numIncorrect={this.state.numIncorrect}
          waiting={this.state.waiting}
        />
      );
    }
  }
}

export default App;
