// Browser check: tests/game.spec.cjs builds nothing itself. Build the page and the server first:
//   VITE_SOCKET_URL=http://127.0.0.1:7199 pnpm run build && node scripts/cargo.mjs build --release -p fa-server
// then `pnpm test:playwright`. It serves build/ at / and runs crates/fa-server on 7199 (tests/fa-server.cjs). Under the
// hardware broker (KITTEN_QA_BROWSER_PORT set) it attaches to the slot's warm headless Chrome; otherwise it launches
// Playwright's own Chromium (`npx playwright install chromium` once).
module.exports = {
  testDir: "./tests",
  timeout: 60000,
  workers: 1,
  reporter: "list",
};
