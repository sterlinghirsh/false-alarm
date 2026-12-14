import React from "react";
import Intro from "./intro";
import GameSettings from "./GameSettings";

function GameOver(props) {
  return (
    <div className="gameOver">
      <h2 className="gameOverText">Game Over</h2>
      <dl className="gameOverStats">
        <div>
          <dt>Group Score</dt>
          <dd>{props.numCorrect}</dd>
        </div>
        <div>
          <dt>Incorrect</dt>
          <dd>{props.numIncorrect}</dd>
        </div>
        {/* No tally: this phone waited the round out (or arrived after it). */}
        {props.personalStats && (
          <>
            <div>
              <dt>My Score</dt>
              <dd>{props.personalStats.correctClicks}</dd>
            </div>
            <div>
              <dt>My Mistakes</dt>
              <dd>{props.personalStats.incorrectClicks}</dd>
            </div>
            <div>
              <dt>My Shouts</dt>
              <dd>{props.personalStats.othersClicked}</dd>
            </div>
          </>
        )}
      </dl>
    </div>
  );
}

// The lobby. On a phone held upright it is one column: the invite (code, link, QR, join), the last game's score,
// then the dark band with Start and the Categories menu, then how to play. On a wide or landscape screen the invite
// takes the left column and the rest the right, so Start is on screen without scrolling past the QR code.
function ReadyView(props) {
  return (
    <div className="readyView">
      <div className="lobbyInvite">
        <Intro
          gameid={props.gameid}
          handleJoinCodeChange={props.handleJoinCodeChange}
          handleJoin={props.handleJoin}
          joinCode={props.joinCode}
        />
      </div>
      <div className="lobbyPlay">
        {props.gameOver && (
          <GameOver
            numCorrect={props.numCorrect}
            numIncorrect={props.numIncorrect}
            personalStats={props.personalStats}
          />
        )}
        <div className="lobbyBand">
          <div className="startAndPlayerInfo">
            <span className="playerCount">Players: {props.playerCount}</span>
            <button className="startGameButton" onClick={props.onReady}>
              Start Game!
            </button>
          </div>
          <GameSettings
            allCategories={props.allCategories}
            enabledCategories={props.enabledCategories}
            categoryCounts={props.categoryCounts}
            selectedWordCount={props.selectedWordCount}
            onCategoryToggle={props.onCategoryToggle}
            customLists={props.customLists}
            onAddList={props.onAddList}
            onUpdateList={props.onUpdateList}
            onRemoveList={props.onRemoveList}
            playerCount={props.playerCount}
            disabled={props.started}
          />
        </div>
        <div className="howToPlay">
          <h2 className="howToPlayLabel">How to play:</h2>
          <ol className="howToPlaySteps">
            <li>
              Shout the <span className="redWord">red</span> phrase.
            </li>
            <li>Listen to other people shout.</li>
            <li>When you hear a phrase, tap it!</li>
          </ol>
          <p className="bestWith">Best with 3+ players</p>
          <p className="credits">
            <a href="http://sterlinghirsh.com/">By Sterling Hirsh</a>
            <br />
            <a href="mailto:sterlinghirsh@gmail.com">sterlinghirsh@gmail.com</a>
          </p>
        </div>
      </div>
    </div>
  );
}

export default ReadyView;
