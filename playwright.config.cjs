const { defineConfig } = require("@playwright/test");
const { E2E_PORT } = require("./tests/fa-server.cjs");

const host = "127.0.0.1";
const pagePort = 7104;
const pageURL = `http://${host}:${pagePort}/`;
const serverURL = `http://${host}:${E2E_PORT}`;
const liveURL = process.env.LIVE_URL;
const buildDir = ".tmp/playwright-client";
const buildID = "e2e";

module.exports = defineConfig({
  testDir: "./tests",
  testMatch: liveURL ? "live.spec.cjs" : "*.spec.cjs",
  timeout: 60000,
  workers: 1,
  reporter: "list",
  use: {
    baseURL: liveURL ? new URL(liveURL).href : pageURL,
    browserName: "chromium",
    headless: true,
  },
  webServer: liveURL ? [] : [
    {
      name: "fa-server",
      command: `node scripts/cargo.mjs run --release -p fa-server --bin fa-server -- --bind ${host}:${E2E_PORT}`,
      url: `${serverURL}/health`,
      env: { BUILD_ID: buildID, DATA_DIR: "", ALLOWED_ORIGINS: new URL(pageURL).origin },
      timeout: 120000,
    },
    {
      name: "Vite preview",
      command: `pnpm exec vite build --outDir ${buildDir} && pnpm exec vite preview --outDir ${buildDir} --host ${host} --port ${pagePort} --strictPort`,
      url: pageURL,
      env: { VITE_SOCKET_URL: serverURL, VITE_BUILD_ID: buildID },
      timeout: 120000,
    },
  ],
});
