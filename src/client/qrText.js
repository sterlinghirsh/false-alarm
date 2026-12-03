// The invite QR code's text and options: the link in the fewest modules. The scheme and host are case-insensitive, so
// they go in upper case, which QR's alphanumeric mode holds at 5.5 bits a character instead of 8; the path and the
// '#<code>' fragment stay as they are ('#' has no alphanumeric code, and a path may be case-sensitive). qrcode's own
// segmenting picks the cheapest mix, at error correction L (a screen doesn't get scratched):
// https://falsealarm.io/#abcd fits version 2 (25x25), where the plain link at qrcode's default M needs 3 (29x29).

/** `url` with its scheme and host in upper case; path, query and fragment untouched. */
export function qrText(url) {
  const u = new URL(url);
  return `${u.protocol}//${u.host}`.toUpperCase() + u.pathname + u.search + u.hash;
}

export const QR_OPTIONS = {
  errorCorrectionLevel: "L",
  width: 200,
  margin: 0,
  color: {
    dark: "#000000FF", // Solid black
    light: "#FFFFFFFF", // Solid white
  },
};
