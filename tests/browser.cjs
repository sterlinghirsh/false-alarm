const { test: base, expect } = require("@playwright/test");

const cdpPort = process.env.KITTEN_QA_BROWSER_PORT || process.env.HORNET_QA_BROWSER_PORT;
const test = cdpPort ? base.extend({
  browser: [async ({ playwright }, use) => {
    const browser = await playwright.chromium.connectOverCDP(`http://127.0.0.1:${cdpPort}`);
    try {
      await use(browser);
    } finally {
      // Closing a CDP connection disconnects from the broker's Chrome.
      await browser.close();
    }
  }, { scope: "worker" }],
}) : base;

module.exports = { test, expect };
