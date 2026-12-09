import { BuildReload, LINK_TEXT } from "../link";

// link.js: a new build's reload at a break, once per pair of builds (the reconnect itself is kitten's ResumeLink,
// tested in kitten and against the real server in net.test.mjs).
function setup({ build = "b1", storage = memoryStorage() } = {}) {
  const reloads = [];
  const link = new BuildReload({ build, storage, reload: () => reloads.push(1) });
  return { link, reloads, storage };
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

test("another build on the server: a reload at the next break, once per pair of builds", () => {
  const { link, reloads, storage } = setup();
  expect(link.view()).toBeNull();
  expect(link.serverBuild("b1")).toBe(false);
  expect(link.serverBuild("dev")).toBe(false);
  expect(link.serverBuild("b2")).toBe(true);
  expect(link.view()).toEqual({ text: LINK_TEXT.reloading, retry: false });
  link.poll({ atBreak: false });
  expect(reloads).toEqual([]); // mid-round: it waits
  link.poll({ atBreak: true });
  expect(reloads.length).toBe(1);
  // The reloaded page still (a stale cache) runs b1 against b2: no second reload.
  const again = setup({ storage });
  expect(again.link.serverBuild("b2")).toBe(false);
  expect(again.link.serverBuild("b3")).toBe(true);
});

test("no version check for a dev page or a dev server, or without storage that remembers", () => {
  expect(setup({ build: "dev" }).link.serverBuild("b2")).toBe(false);
  expect(setup({ build: "" }).link.serverBuild("b2")).toBe(false);
  expect(setup({ storage: null }).link.serverBuild("b2")).toBe(false);
  const forgetful = setup({ storage: { getItem: () => null, setItem: () => {} } });
  expect(forgetful.link.serverBuild("b2")).toBe(true);
  forgetful.link.poll({ atBreak: true });
  expect(forgetful.reloads).toEqual([]); // it could loop: no reload
  expect(forgetful.link.view()).toBeNull();
});
