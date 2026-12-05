import React from 'react';

function PlayerInfo(props) {
  return (
    <div className="playerInfo">
      <span>Players: {props.playerCount}</span>
      <span>Score: {props.numCorrect}</span>
      <span>Incorrect: {props.numIncorrect}</span>
    </div>
  );
}

export default PlayerInfo;
