import React, { Component } from 'react';

/** @extends {Component<{buttonData: import('./state-types.d.ts').PhraseDisplay, onPhraseButtonClick: (phrase: string) => void}>} */
class PhraseButton extends Component {
  render() {
    return (
      <li>
        <button onClick={() => this.props.onPhraseButtonClick(this.props.buttonData.Phrase)}>
          {this.props.buttonData.Phrase}
        </button>
      </li>
    );
  }
}

export default PhraseButton;
