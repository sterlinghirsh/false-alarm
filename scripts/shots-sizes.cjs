// Screenshots of every screen at common sizes: the lobby, the Categories menu open, the list sheet, a round, and
// game over, on phones (portrait and landscape), a tablet, laptops and a desktop. For a look after a layout change.
// Build first (VITE_SOCKET_URL=http://127.0.0.1:7989 pnpm run build), then
//   node scripts/shots-sizes.cjs <outdir> <label> [size,...]
// Under the broker (KITTEN_QA_BROWSER_PORT) it attaches to the slot's warm Chrome. Motion is reduced, so nothing
// waits for an animation.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require("@playwright/test");
const { createServer } = require("../src/server/server");

const SIZES = {
  "360x800": { width: 360, height: 800, phone: true },
  "390x844": { width: 390, height: 844, phone: true },
  "430x932": { width: 430, height: 932, phone: true },
  "844x390": { width: 844, height: 390, phone: true },
  "768x1024": { width: 768, height: 1024, phone: true },
  "1366x768": { width: 1366, height: 768 },
  "1440x900": { width: 1440, height: 900 },
  "1920x1080": { width: 1920, height: 1080 },
};

(async () => {
  const [outDir, label = "shot", only] = process.argv.slice(2);
  fs.mkdirSync(outDir, { recursive: true });
  const sizes = only ? only.split(",") : Object.keys(SIZES);
  const BUILD = path.resolve("build");
  const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json" };
  const game = createServer({ BUILD_ID: "shots", ALLOWED_ORIGINS: "" });
  await new Promise((r) => game.server.listen(7989, "127.0.0.1", r));
  const pages = http.createServer((req, res) => {
    const p = decodeURIComponent(req.url.split("?")[0]);
    let f = path.join(BUILD, p.replace(/^\/false-alarm\//, "") || "index.html");
    if (!f.startsWith(BUILD) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) f = path.join(BUILD, "index.html");
    res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  await new Promise((r) => pages.listen(0, "127.0.0.1", r));
  const base = `http://localhost:${pages.address().port}/false-alarm/`;
  const cdp = process.env.KITTEN_QA_BROWSER_PORT || process.env.HORNET_QA_BROWSER_PORT;
  const browser = cdp ? await chromium.connectOverCDP(`http://127.0.0.1:${cdp}`) : await chromium.launch();
  const saved = [{ id: "lsaved", name: "Office party", phrases: ["Reply all", "You're on mute", "Cake in the kitchen"] }];

  for (const size of sizes) {
    const { width, height, phone } = SIZES[size];
    const open = async (url, vp = { width, height }, mobile = phone) => {
      const ctx = await browser.newContext({
        viewport: vp,
        deviceScaleFactor: 1,
        hasTouch: !!mobile,
        isMobile: !!mobile,
        reducedMotion: "reduce",
      });
      await ctx.addInitScript((l) => localStorage.setItem("falseAlarm.lists", JSON.stringify(l)), saved);
      const p = await ctx.newPage();
      await p.goto(url);
      return { ctx, p };
    };
    const shot = (p, name, full) => p.screenshot({ path: `${outDir}/${label}-${size}-${name}.png`, fullPage: !!full });

    const host = await open(base);
    await host.p.locator(".gameid").waitFor();
    const id = await host.p.locator(".gameid").textContent();
    const others = [await open(`${base}#${id}`, { width: 390, height: 844 }, true), await open(`${base}#${id}`, { width: 390, height: 844 }, true)];
    await host.p.getByText(/Players:\s*3/).waitFor();
    await host.p.locator("img.qrCode").waitFor();
    await shot(host.p, "lobby");
    await shot(host.p, "lobby-full", true);

    await host.p.locator(".gameSettingsHeader").click();
    await host.p.locator(".categoryGroup").first().waitFor();
    await host.p.locator(".gameSettingsHeader").evaluate((e) => e.scrollIntoView({ block: "start" }));
    await shot(host.p, "menu");
    await shot(host.p, "menu-full", true);

    await host.p.getByRole("button", { name: "Add a list" }).click();
    await host.p.getByLabel("Name").waitFor();
    await shot(host.p, "sheet");
    await host.p.getByRole("button", { name: "Cancel" }).click();
    await host.p.evaluate(() => window.scrollTo(0, 0));

    await host.p.locator(".startGameButton").click();
    await host.p.locator(".phraseButtonList button").first().waitFor();
    await host.p.locator(".phraseButtonList button").first().click();
    await shot(host.p, "game");

    game.gameManager.getById(id).endGame();
    await host.p.locator(".gameOver").waitFor();
    await host.p.evaluate(() => window.scrollTo(0, 0));
    await shot(host.p, "over");

    for (const x of [host, ...others]) await x.ctx.close();
  }
  if (!cdp) await browser.close();
  pages.close();
  await game.close();
  process.exit(0);
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
