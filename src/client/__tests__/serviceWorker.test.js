// @vitest-environment node
// public/service-worker.js in a stand-in worker scope (node:vm): a fake CacheStorage and fetch, events dispatched by hand.
// A new page's HTML prunes the hashed assets it no longer names; an asset that is neither cached nor reachable is a
// network error (Response.error()), not a null that respondWith rejects.
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, it } from "vitest";

const ORIGIN = "https://falsealarm.io";
const SOURCE = readFileSync(new URL("../../../public/service-worker.js", import.meta.url), "utf8");

function worker(net) {
  const stores = new Map();
  const open = (name) => {
    if (!stores.has(name)) { stores.set(name, new Map()); }
    const m = stores.get(name);
    return {
      match: async (r) => m.get(typeof r === "string" ? r : r.url)?.clone(),
      put: async (r, res) => { m.set(typeof r === "string" ? r : r.url, res); },
      delete: async (r) => m.delete(typeof r === "string" ? r : r.url),
      keys: async () => [...m.keys()].map((url) => ({ url })),
    };
  };
  const caches = {
    open: async (name) => open(name),
    keys: async () => [...stores.keys()],
    delete: async (name) => stores.delete(name),
    match: async (r) => { for (const n of stores.keys()) { const hit = await open(n).match(r); if (hit) { return hit; } } return undefined; },
  };
  const listeners = {};
  const self = {
    registration: { scope: `${ORIGIN}/` },
    addEventListener: (type, fn) => { listeners[type] = fn; },
    skipWaiting: () => {},
    clients: { claim: () => {} },
  };
  const fetch = async (r) => {
    const body = net(typeof r === "string" ? r : r.url);
    if (body === undefined) { throw new TypeError("Failed to fetch"); }
    return new Response(body, { status: 200 });
  };
  runInNewContext(SOURCE, { self, location: new URL(`${ORIGIN}/`), caches, fetch, Response, URL, console: { log() {} } });
  /** A GET of `path` as `destination`: the response respondWith got, once every waitUntil settled. */
  async function get(path, destination) {
    let answer = null;
    const waits = [];
    listeners.fetch({ request: { url: `${ORIGIN}${path}`, method: "GET", destination }, respondWith: (p) => { answer = p; }, waitUntil: (p) => waits.push(p) });
    const res = await answer;
    await Promise.all(waits);
    return res;
  }
  const cached = () => [...(stores.get("false-alarm-v2")?.keys() ?? [])].map((u) => u.slice(ORIGIN.length)).sort();
  return { get, cached };
}

const page = (js, css) => `<!doctype html><script type="module" src="./assets/${js}"></script><link rel="stylesheet" href="./assets/${css}">`;

it("a new build's HTML prunes the hashed assets the old one used", async () => {
  let html = page("index-aaa.js", "index-aaa.css");
  const w = worker((url) => (url.endsWith("/") ? html : `/* ${url} */`));
  await w.get("/", "document");
  await w.get("/assets/index-aaa.js", "script");
  await w.get("/assets/index-aaa.css", "style");
  await w.get("/favicon.ico", "image");
  expect(w.cached()).toEqual(["/", "/assets/index-aaa.css", "/assets/index-aaa.js", "/favicon.ico"]);
  // A deploy: the page now names other hashes; the old ones go, the favicon (not a hashed asset) stays.
  html = page("index-bbb.js", "index-bbb.css");
  await w.get("/", "document");
  await w.get("/assets/index-bbb.js", "script");
  expect(w.cached()).toEqual(["/", "/assets/index-bbb.js", "/favicon.ico"]);
});

it("offline with nothing cached, an asset is a network error, not null", async () => {
  const w = worker(() => undefined);
  const res = await w.get("/assets/index-ccc.js", "script");
  expect(res).toBeInstanceOf(Response);
  expect(res.type).toBe("error");
});
