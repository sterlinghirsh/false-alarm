// api.js turns the link's messages (net.js, tested against the real server in net.test.mjs) into App's state: a stand-in
// GameLink here records what the page sends and plays the server's side, on fake timers.
const links = [];
vi.mock("../net", async (orig) => {
  const real = await orig();
  class FakeLink {
    constructor({ on }) { this.on = on; this.sent = []; this.code = null; this.slot = 3; this.linkState = "connecting"; this.skew = 0; links.push(this); }
    open(code) { this.code = code; }
    close() { this.linkState = "closed"; }
    serverNow() { return Date.now() - this.skew; }
    view() { return { text: null, retry: false }; }
    retry() { this.sent.push(["retry"]); }
    ready() { this.sent.push(["ready"]); }
    tap(p) { this.sent.push(["tap", p]); }
    categories(k) { this.sent.push(["categories", k]); }
    addList(l) { this.sent.push(["addList", l]); }
    updateList(k, l) { this.sent.push(["updateList", k, l]); }
    removeList(k) { this.sent.push(["removeList", k]); }
  }
  return { ...real, GameLink: FakeLink };
});

const STATE = {
  started: false, gameOver: false, numCorrect: 0, numIncorrect: 0, players: 2, timer: null,
  allCategories: ["Fire"], enabledCategories: ["Fire", "list1"], categoryCounts: { Fire: 6, list1: 2 },
  customLists: [{ key: "list1", name: "Ours", count: 2, owner: 3, clientId: "abc" }, { key: "list2", name: "Theirs", count: 1, owner: 0, clientId: "x" }],
  selectedWordCount: 8,
};

let api, state;
async function load(build = "") {
  vi.resetModules();
  links.length = 0;
  vi.stubEnv("VITE_BUILD_ID", build);
  api = (await import("../api")).default;
  state = {};
  api.setup((err, s) => Object.assign(state, s));
}
const link = () => links[links.length - 1];
const welcome = (s = STATE, first = true) => { link().code = "ab2c"; link().linkState = "joined"; link().on.state(structuredClone(s), { welcome: true, first }); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  sessionStorage.clear();
  return load();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

test("a new game: the link makes one, and its code becomes the page's hash and game", () => {
  const made = vi.fn();
  api.createGame(made);
  expect(link().code).toBe("");
  welcome();
  expect(made).toHaveBeenCalledWith("ab2c");
  expect(window.location.hash).toBe("#ab2c");
  expect(state).toMatchObject({ gameid: "ab2c", connected: true, everConnected: true, playerCount: 2, selectedWordCount: 8 });
  // Joining the code it just made is the same link.
  api.subscribeToGame("ab2c");
  expect(links.length).toBe(1);
});

test("the lobby: lists this phone added are its own", () => {
  api.subscribeToGame("ab2c");
  welcome();
  expect(state.customLists.map((l) => [l.key, l.mine])).toEqual([["list1", true], ["list2", false]]);
  api.updateCategories("ab2c", ["Fire"]);
  api.addList("ab2c", { id: "q", name: "N", phrases: ["a"] });
  api.removeList("ab2c", "list1");
  expect(link().sent.map((s) => s[0])).toEqual(["categories", "addList", "removeList"]);
});

test("a round: the bar from the server's timer, the hand as phrase and buttons, a tap sends its phrase, the tally at the end", () => {
  api.subscribeToGame("ab2c");
  welcome();
  link().skew = 500; // the page's clock runs 0.5 s ahead of the server's
  const end = Date.now() - 500 + 7000;
  link().on.state({ ...STATE, started: true, timer: { end, max: 9000 } }, { welcome: false });
  expect(state).toMatchObject({ started: true, serverMaxTime: 9000, timerFrozenAt: null, personalStats: null });
  expect(Date.now() - state.timerStartDate.getTime()).toBe(2000);
  link().on.hand({ phrase: "Fire!", buttons: ["A", "B"] });
  expect(state.activePhrase).toEqual({ Phrase: "Fire!" });
  expect(state.buttons).toEqual([{ Phrase: "A" }, { Phrase: "B" }]);
  link().on.hand({ phrase: "", buttons: [] });
  expect(state.activePhrase).toBeNull();
  api.handleClickPhrase("3", "ab2c", "A");
  expect(link().sent).toEqual([["tap", "A"]]);
  // The server restarts: the bar holds; back, the server's timer takes over.
  link().on.restarting();
  expect(state.timerFrozenAt).toBeInstanceOf(Date);
  link().on.state({ ...STATE, started: true, timer: { end, max: 9000 } }, { welcome: true, first: false });
  expect(state.timerFrozenAt).toBeNull();
  link().on.tally({ correctClicks: 1, incorrectClicks: 0, othersClicked: 2 });
  link().on.state({ ...STATE, gameOver: true }, { welcome: false });
  expect(state).toMatchObject({ started: false, gameOver: true, personalStats: { correctClicks: 1, incorrectClicks: 0, othersClicked: 2 }, buttons: [] });
});

test("closed: a code nobody made, a full game, a newer tab with this seat, or a server that can't be reached (Retry opens it again)", () => {
  api.subscribeToGame("zzzz");
  link().on.closed("no-game");
  expect(state).toMatchObject({ gameNotFound: true, connected: false });
  api.subscribeToGame("ab2c");
  expect(state.gameNotFound).toBe(false);
  link().on.closed("full");
  expect(state.gameFullError).toBe(50);
  api.subscribeToGame("cd3e");
  link().on.closed("replaced");
  expect(state).toMatchObject({ gameReplaced: true, connected: false });
  api.subscribeToGame("cd3f");
  expect(state.gameReplaced).toBe(false);
  api.subscribeToGame("ef4g");
  link().linkState = "closed";
  link().on.closed("unreachable");
  expect(state).toMatchObject({ unreachable: true, serverError: "Can't reach the game server." });
  const before = links.length;
  api.retry();
  expect(links.length).toBe(before + 1);
  expect(link().code).toBe("ef4g");
  expect(state.unreachable).toBe(false);
});

test("a server error is shown", () => {
  api.subscribeToGame("ab2c");
  welcome();
  link().on.refused("Only the phone that added a list can change it.");
  expect(state.serverError).toBe("Only the phone that added a list can change it.");
});

test("a refused category change puts the ticks back to the server's", () => {
  api.subscribeToGame("ab2c");
  welcome();
  link().state = structuredClone(STATE);
  // The page ticked "list2" ahead of the server, which refused it (its owner removed it at that moment).
  state.enabledCategories = ["Fire", "list1", "list2"];
  link().on.refused("Invalid categories.");
  expect(state.enabledCategories).toEqual(["Fire", "list1"]);
});

test("a phone in a round it wasn't dealt into waits for the next, then plays it", () => {
  api.subscribeToGame("ab2c");
  welcome({ ...STATE, started: true, timer: { end: Date.now() + 5000, max: 10000 } });
  link().on.waiting();
  expect(state).toMatchObject({ started: true, waiting: true, activePhrase: null, buttons: [] });
  link().on.state({ ...STATE, gameOver: true }, { welcome: false });
  expect(state).toMatchObject({ started: false, waiting: false });
  link().on.state({ ...STATE, started: true, timer: { end: Date.now() + 10000, max: 10000 } }, { welcome: false });
  link().on.hand({ phrase: "Fire!", buttons: ["A"] });
  expect(state).toMatchObject({ waiting: false, activePhrase: { Phrase: "Fire!" } });
});

test("another build on the server: the notice says so and the page reloads at the next break, once", async () => {
  await load("b1");
  const reload = vi.fn();
  Object.defineProperty(window, "location", { value: { ...window.location, reload, hash: "" }, writable: true });
  api.subscribeToGame("ab2c");
  welcome();
  link().on.build("b2");
  api.poll({ atBreak: false });
  expect(state.link).toEqual({ text: "A new version is out: reloading…", retry: false });
  expect(reload).not.toHaveBeenCalled();
  api.poll({ atBreak: true });
  expect(reload).toHaveBeenCalledTimes(1);
  link().on.build("b2");
  api.poll({ atBreak: true });
  expect(reload).toHaveBeenCalledTimes(1);
});
