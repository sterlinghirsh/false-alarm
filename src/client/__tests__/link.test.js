import { Link, LINK_TEXT, LINK_TIMING } from "../link";

// link.js on a stepped clock: kitten's notice rules (nothing for a second, then
// the words; the restarting words; giving up after two minutes; Retry) and the
// new build's reload at a break, once per pair of builds.
function setup({ build = "b1", storage = memoryStorage() } = {}) {
  let t = 1000;
  const reloads = [];
  const link = new Link({ build, now: () => t, storage, reload: () => reloads.push(t) });
  return { link, reloads, storage, step: (ms) => (t += ms), now: () => t };
}

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m };
}

test("before the first connect, and while connected, it shows nothing", () => {
  const { link } = setup();
  expect(link.view()).toEqual({ text: null, retry: false });
  expect(link.dropped()).toBe(false); // a first connect that fails is api.js's banner
  link.connected();
  expect(link.view().text).toBeNull();
});

test("a drop: nothing for a second, then Reconnecting…; back, nothing", () => {
  const { link, step } = setup();
  link.connected();
  expect(link.dropped()).toBe(true);
  step(LINK_TIMING.noticeAfterMs - 1);
  expect(link.view().text).toBeNull();
  step(1);
  expect(link.view()).toEqual({ text: LINK_TEXT.reconnecting, retry: false });
  link.connected();
  expect(link.view().text).toBeNull();
});

test("a restart says so, and two minutes away gives up with a Retry that shows the notice at once", () => {
  const { link, step } = setup();
  link.connected();
  link.serverRestarting();
  link.dropped();
  step(1000);
  expect(link.view().text).toBe("Server updating, back in a moment");
  step(LINK_TIMING.giveUpAfterMs);
  expect(link.giveUp()).toBe(true);
  expect(link.view()).toEqual({ text: LINK_TEXT.gaveUpRestarting, retry: true });
  expect(link.retry()).toBe(true);
  expect(link.view()).toEqual({ text: LINK_TEXT.restarting, retry: false });
  expect(link.retry()).toBe(false); // only from gave-up
  link.connected();
  expect(link.restarting).toBe(false);
  link.dropped();
  link.giveUp();
  expect(link.view()).toEqual({ text: "Lost the connection to the server.", retry: true });
});

test("another build on the server: a reload at the next break, once per pair of builds", () => {
  const { link, reloads, storage } = setup();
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
  expect(forgetful.link.view().text).toBeNull();
});
