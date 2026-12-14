import React, { Component } from 'react';
import PhraseButton from './PhraseButton';

/** @extends {Component<{buttons: import('./state-types.d.ts').PhraseDisplay[], onPhraseButtonClick: (phrase: string) => void}>} */
class PhraseButtonList extends Component {
  render() {
    const buttons = this.props.buttons.map(button =>
      <PhraseButton buttonData={button} key={button.Phrase} onPhraseButtonClick={this.props.onPhraseButtonClick} />);
    return (
      <ul className="phraseButtonList">
        {buttons}
      </ul>
    );
  }
}

export default PhraseButtonList;
