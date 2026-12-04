import React, { useMemo } from "react";
// kitten's QR encoder (kitten/web/qr/qr.ts), compiled into src/ by scripts/build-kitten-web.mjs.
import { qrLinkSvg } from "./kitten-qr.generated";

// The invite code in the page's own look: black modules on white (a light card on the dark page), a one-module
// quiet zone, drawn 200px wide. Scheme and host go in upper case at level L (kitten's defaults): the invite link
// is a version 2 code (25x25) where the plain link at level M was a version 3.
export const QR_STYLE = { fg: "#000000", bg: "#ffffff", margin: 1 };
export const QR_WIDTH = 200;

/** The invite link as an SVG data URL. */
export function qrDataUrl(url) {
  return "data:image/svg+xml;charset=utf-8," + encodeURIComponent(qrLinkSvg(url, QR_STYLE));
}

function QRCodeGenerator({ url }) {
  // Throws for a link no code can hold; the Error Boundary above shows the fallback.
  const src = useMemo(() => qrDataUrl(url), [url]);
  return (
    <div className="qrCodeContainer">
      <img
        src={src}
        alt="QR Code for game link"
        className="qrCode"
        width={QR_WIDTH}
        height={QR_WIDTH}
        style={{
          display: "block",
          margin: "10px auto",
        }}
      />
    </div>
  );
}

export default QRCodeGenerator;
