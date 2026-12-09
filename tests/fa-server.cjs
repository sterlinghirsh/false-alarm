// The real game server (crates/fa-server, release build) for the browser checks and screenshot scripts: started on
// E2E_PORT (projman's registry: false-alarm e2e), with no handoff folder; resolves once it listens. Build it first with
// `node scripts/cargo.mjs build --release -p fa-server` (pnpm test does).
const { spawn, execFileSync } = require("node:child_process");
const path = require("node:path");

const E2E_PORT = 7199;
const ROOT = path.join(__dirname, "..");

function startServer({ port = E2E_PORT, build = "e2e" } = {}) {
  const dir = execFileSync("node", ["scripts/cargo.mjs", "--print-target-dir"], { cwd: ROOT, encoding: "utf8" }).trim();
  const proc = spawn(path.join(dir, "release", "fa-server"), ["--bind", `127.0.0.1:${port}`], {
    env: { ...process.env, BUILD_ID: build, DATA_DIR: "", ALLOWED_ORIGINS: "" },
    stdio: ["ignore", "ignore", "pipe"],
  });
  return new Promise((resolve, reject) => {
    let err = "";
    proc.stderr.on("data", (d) => {
      err += d;
      if (/ on ws:\/\//.test(err)) resolve({ proc, close: () => proc.kill("SIGKILL") });
    });
    proc.on("exit", (code) => reject(new Error(`fa-server exited ${code}: ${err}`)));
  });
}

module.exports = { startServer, E2E_PORT };
