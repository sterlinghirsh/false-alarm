import React from "react";

// The reconnect notice (link.js's view): a quiet line at the bottom centre while
// the page reconnects or a reload waits for a break, with a Retry button once it
// gave up. The live region stays in the page so a screen reader hears each change. data-joins counts the server's
// welcomes (a check waits on it to know the page is back after a restart).
function LinkNotice({ view, onRetry, joins = 0 }) {
  return (
    <div className="linkNotice" role="status" aria-live="polite" data-joins={joins}>
      {view && view.text && (
        <span className="linkNoticePill">
          <span>{view.text}</span>
          {view.retry && (
            <button type="button" className="linkNoticeRetry" onClick={onRetry}>
              Retry
            </button>
          )}
        </span>
      )}
    </div>
  );
}

export default LinkNotice;
