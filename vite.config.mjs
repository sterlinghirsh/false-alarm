// The page: Vite builds src/ (entry index.html) into build/, which the deploy publishes (deploy/game.conf STATIC_DIR).
// Every asset path is relative (base "./"), so the build works at any path. Settings from the environment, at build
// time (deploy/game.conf CLIENT_BUILD sets both):
//   VITE_SOCKET_URL  the realtime server's origin; none, the page's own origin
//   VITE_BUILD_ID    this page's build, matched against the server's (src/client/api.js); default "dev"
// The tests (Vitest, `pnpm test:jsdom`) run every src/**/*.test.{js,jsx} in jsdom, as CRA's jest did.
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  base: "./",
  plugins: [react()],
  server: { port: 7104, strictPort: true },
  preview: { port: 7104, strictPort: true },
  build: { outDir: "build", sourcemap: false },
  test: {
    environment: "jsdom",
    globals: true,
    setupFiles: ["src/setupTests.js"],
    include: ["src/**/*.test.{js,jsx}"],
  },
});
