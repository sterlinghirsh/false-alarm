import React from "react";
import { ErrorBoundary } from "react-error-boundary";
import QRCodeGenerator from "./QRCodeGenerator";

// Fallback component for QR code errors
function QRFallback() {
  return (
    <div className="qrCodeContainer">
      <p className="qrUnavailable">QR code unavailable</p>
    </div>
  );
}

// The link other players open: this page and the game code, without any query.
function joinUrl() {
  const { origin, pathname, hash } = window.location;
  return origin + pathname + hash;
}

function Intro(props) {
  const url = joinUrl();

  return (
    <div className="roomCodeInfo">
      <h1 className="title">False Alarm!</h1>
      <h5 className="gameCode">
        Game code: <span className="gameid">{props.gameid}</span>
      </h5>

      <h6 className="inviteLabel">
        Invite friends with this link: <br />
        <a className="inviteLink" href={url}>{url}</a>
      </h6>

      <ErrorBoundary FallbackComponent={QRFallback}>
        <QRCodeGenerator url={url} />
      </ErrorBoundary>

      <form className="joinOther" onSubmit={props.handleJoin}>
        <label className="joinOtherLabel" htmlFor="joinGameCode">
          Or join another game:
        </label>
        <span className="joinOtherRow">
          <input
            id="joinGameCode"
            type="text"
            placeholder="abcd"
            size="6"
            className="joinGameCodeInput"
            value={props.joinCode}
            onChange={props.handleJoinCodeChange}
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
          <button
            type="button"
            className="joinButton"
            onClick={props.handleJoin}
          >
            Join
          </button>
        </span>
      </form>
    </div>
  );
}

export default Intro;
