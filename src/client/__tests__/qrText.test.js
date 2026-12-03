// The invite QR code (src/client/qrText.js): upper-case scheme and host in alphanumeric mode, the path and fragment
// as they were, level L, the smallest version; and a decoder (jsQR, no network) reads the code back to a link that
// opens the same game.
import QRCode from "qrcode";
import jsQR from "jsqr";
import { qrText, QR_OPTIONS } from "../qrText";

/** The code as RGBA pixels, `scale` px a module with a 4-module quiet zone, for jsQR. */
function pixels(modules, scale = 4) {
  const size = modules.size;
  const n = (size + 8) * scale;
  const data = new Uint8ClampedArray(n * n * 4).fill(255);
  for (let y = 0; y < size; ++y) {
    for (let x = 0; x < size; ++x) {
      if (!modules.get(y, x)) continue;
      for (let py = 0; py < scale; ++py) {
        for (let px = 0; px < scale; ++px) {
          const i = (((y + 4) * scale + py) * n + (x + 4) * scale + px) * 4;
          data[i] = data[i + 1] = data[i + 2] = 0;
        }
      }
    }
  }
  return { data, n };
}

test("scheme and host in upper case; path, query and fragment untouched", () => {
  expect(qrText("https://falsealarm.io/#abcd")).toBe("HTTPS://FALSEALARM.IO/#abcd");
  expect(qrText("https://sterlinghirsh.com/false-alarm/#abcd")).toBe("HTTPS://STERLINGHIRSH.COM/false-alarm/#abcd");
  expect(qrText("http://localhost:7104/?x=Y#abcd")).toBe("HTTP://LOCALHOST:7104/?x=Y#abcd");
});

test("falsealarm.io: version 2 at level L, alphanumeric prefix; the plain link at M needs version 3", () => {
  const before = QRCode.create("https://falsealarm.io/#abcd");
  expect([before.version, before.modules.size]).toEqual([3, 29]);
  const q = QRCode.create(qrText("https://falsealarm.io/#abcd"), QR_OPTIONS);
  expect([q.version, q.modules.size, q.errorCorrectionLevel.bit]).toEqual([2, 25, 1]); // bit 1 is L
  expect(q.segments.map((s) => s.mode.id)).toEqual(["Alphanumeric", "Byte"]);
});

test("the drawn code decodes to a link that opens the same game", () => {
  const url = "https://falsealarm.io/#qwer";
  const q = QRCode.create(qrText(url), QR_OPTIONS);
  const { data, n } = pixels(q.modules);
  const read = jsQR(data, n, n);
  expect(read).not.toBeNull();
  expect(read.data).toBe("HTTPS://FALSEALARM.IO/#qwer");
  const u = new URL(read.data);
  expect(u.href).toBe(url);
  expect(u.hash.substring(1)).toBe("qwer"); // App reads the game id from the hash
});
