import React from 'react';
import Phrase from './Phrase';
import PhraseButtonList from './PhraseButtonList';
import PlayerInfo from './PlayerInfo';

function GameView(props) {
  return (
    <div className="gameView">
      <PlayerInfo
        playerCount={props.playerCount}
        numCorrect={props.numCorrect}
        numIncorrect={props.numIncorrect}
        />
      {props.waiting ? (
        <div className="gameBody">
          <h2 className="waitingText">This round started without you. You're in the next round.</h2>
          <progress className="roundTimer" value={props.timeLeft} max={props.maxTime} />
        </div>
      ) : (
        <div className="gameBody">
          <h6 className="sayThisLabel">Say this:</h6>
          <Phrase phrase={props.activePhrase} />
          <progress className="roundTimer" value={props.timeLeft} max={props.maxTime} />
          <h6 className="listenForTheseLabel">Tap if you hear it:</h6>
          <PhraseButtonList buttons={props.buttons} onPhraseButtonClick={props.onPhraseButtonClick}/>
        </div>
      )}
    </div>
  );
}

export default GameView;
