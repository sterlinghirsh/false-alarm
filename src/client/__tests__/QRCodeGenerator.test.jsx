// The invite QR code: kitten's qr.ts (kitten/web/qr/qr.ts) drawn in the page's colours. The link goes in upper case
// scheme and host, alphanumeric mode at level L, the smallest version; a decoder (jsQR, no network) reads the drawn
// SVG back, in black on white, to a link that opens the same game.
import React from "react";
import { render, screen } from "@testing-library/react";
import jsQR from "jsqr";
import QRCodeGenerator, { qrDataUrl, QR_STYLE } from "../QRCodeGenerator";
import { qrText, qrLinkSvg, encodeQr } from "../../../kitten/web/qr/qr.ts";

/** The SVG's pixels, as jsQR wants them: `scale` px a module, painted from the SVG's own rect, path and colours. */
function rasterize(svg, scale = 4) {
  const side = Number(/viewBox="0 0 (\d+) \d+"/.exec(svg)[1]);
  const color = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  const bg = color(/<rect[^>]* fill="(#[0-9a-f]{6})"/.exec(svg)[1]);
  const fg = color(/<path fill="(#[0-9a-f]{6})"/.exec(svg)[1]);
  const n = side * scale;
  const data = new Uint8ClampedArray(n * n * 4);
  for (let i = 0; i < n * n; i++) data.set([...bg, 255], i * 4);
  const re = /M(\d+) (\d+)h(\d+)v1h-\d+z/g;
  for (let m; (m = re.exec(svg)); ) {
    const [x, y, len] = [Number(m[1]), Number(m[2]), Number(m[3])];
    for (let py = 0; py < scale; py++) {
      for (let px = 0; px < len * scale; px++) data.set([...fg, 255], ((y * scale + py) * n + x * scale + px) * 4);
    }
  }
  return { data, n };
}

test("scheme and host in upper case; path, query and fragment untouched", () => {
  expect(qrText("https://falsealarm.io/#abcd")).toBe("HTTPS://FALSEALARM.IO/#abcd");
  expect(qrText("https://sterlinghirsh.com/false-alarm/#abcd")).toBe("HTTPS://STERLINGHIRSH.COM/false-alarm/#abcd");
  expect(qrText("http://localhost:7104/?x=Y#abcd")).toBe("HTTP://LOCALHOST:7104/?x=Y#abcd");
});

test("falsealarm.io: version 2 at level L, an alphanumeric prefix then bytes", () => {
  const q = encodeQr(qrText("https://falsealarm.io/#abcd"));
  expect([q.version, q.size]).toEqual([2, 25]);
  expect(q.segments.map((s) => s.mode)).toEqual(["alphanumeric", "byte"]);
});

test("the page draws the code black on white as an image with kitten's SVG", () => {
  render(<QRCodeGenerator url="https://falsealarm.io/#qwer" />);
  const img = screen.getByAltText("QR Code for game link");
  expect(img.getAttribute("src")).toBe(qrDataUrl("https://falsealarm.io/#qwer"));
  const svg = decodeURIComponent(img.getAttribute("src").split(",")[1]);
  expect(svg).toBe(qrLinkSvg("https://falsealarm.io/#qwer", QR_STYLE));
  expect(svg).toContain('fill="#ffffff"'); // the ground
  expect(svg).toContain('fill="#000000"'); // the modules
});

test("the drawn code decodes to a link that opens the same game", () => {
  const url = "https://falsealarm.io/#qwer";
  const { data, n } = rasterize(qrLinkSvg(url, QR_STYLE));
  const read = jsQR(data, n, n);
  expect(read).not.toBeNull();
  expect(read.data).toBe("HTTPS://FALSEALARM.IO/#qwer");
  const u = new URL(read.data);
  expect(u.href).toBe(url);
  expect(u.hash.substring(1)).toBe("qwer"); // App reads the game id from the hash
});
