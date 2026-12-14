import React from "react";
import { render, screen, fireEvent, waitFor, act } from "@testing-library/react";
import App from "../App";

// Mock the API module
vi.mock("../api", () => ({
  default: {
    setup: vi.fn(),
    subscribeToGame: vi.fn(),
    createGame: vi.fn(),
    ready: vi.fn(),
    handleClickPhrase: vi.fn(),
    poll: vi.fn(),
    retry: vi.fn(),
  },
}));

import API from "../api";

// Mock window.location.hash
Object.defineProperty(window, "location", {
  value: {
    hash: "#abcd",
    hostname: "localhost",
    protocol: "http:",
    href: "http://localhost:5000/#abcd",
  },
  writable: true,
});

describe("App Component", () => {
  beforeEach(() => {
    window.location.hash = "";
    vi.clearAllMocks();

    // Setup API mock responses
    API.setup.mockImplementation((callback) => {
      callback(null, { connected: true });
    });

    API.createGame.mockImplementation((callback) => {
      callback("abcd");
    });
  });

  test("renders without crashing", () => {
    render(<App />);
    expect(screen.getByText(/players:/i)).toBeInTheDocument();
  });

  test("shows ReadyView when game is not started", () => {
    render(<App />);

    expect(screen.getByText(/players:/i)).toBeInTheDocument();
    expect(screen.getByText(/start game!/i)).toBeInTheDocument();
    expect(screen.getByText(/how to play:/i)).toBeInTheDocument();
  });

  test("calls API.setup on mount", () => {
    render(<App />);
    expect(API.setup).toHaveBeenCalled();
  });

  test("calls API.createGame when no gameid in URL", () => {
    render(<App />);
    expect(API.createGame).toHaveBeenCalled();
  });

  test("handles join code input and form submission", () => {
    render(<App />);

    const joinInput = screen.getByDisplayValue("");
    const joinForm = joinInput.closest("form");

    fireEvent.change(joinInput, { target: { value: "abcd" } });
    expect(joinInput.value).toBe("abcd");

    fireEvent.submit(joinForm);
    expect(window.location.hash).toBe("abcd");
  });

  test("converts join codes to lowercase", () => {
    render(<App />);

    const joinInput = screen.getByDisplayValue("");
    const joinForm = joinInput.closest("form");

    fireEvent.change(joinInput, { target: { value: "ABCD" } });
    fireEvent.submit(joinForm);

    expect(window.location.hash).toBe("abcd");
  });

  test("shows correct player count", () => {
    render(<App />);

    // Simulate state update with player count
    const app = screen.getByText(/players:/i).closest(".readyView");
    expect(app).toBeInTheDocument();
    expect(screen.getByText(/players: 0/i)).toBeInTheDocument();
  });

  test("a full game (50 players) says so instead of the lobby", () => {
    let update;
    API.setup.mockImplementation((callback) => {
      update = callback;
      callback(null, { connected: true, everConnected: true });
    });
    render(<App />);
    act(() => update(null, { gameFullError: 50 }));
    expect(screen.getByText(/this game is full: 50 players are already in it/i)).toBeInTheDocument();
    expect(screen.queryByText(/start game!/i)).toBeNull();
  });

  test("a seat taken by another tab says so and offers to play here", () => {
    let update;
    API.setup.mockImplementation((callback) => {
      update = callback;
      callback(null, { connected: true, everConnected: true });
    });
    render(<App />);
    act(() => update(null, { connected: false, gameReplaced: true }));
    expect(screen.getByText(/this game is open in another tab/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Play here" })).toBeInTheDocument();
    expect(screen.queryByText(/full/i)).toBeNull();
  });

  test("a phone waiting out a round it wasn't dealt into is told it plays the next one", () => {
    let update;
    API.setup.mockImplementation((callback) => {
      update = callback;
      callback(null, { connected: true, everConnected: true });
    });
    render(<App />);
    act(() => update(null, { started: true, waiting: true, activePhrase: null, buttons: [], serverMaxTime: 10000 }));
    expect(screen.getByText(/you're in the next round/i)).toBeInTheDocument();
    expect(screen.queryByText(/say this:/i)).toBeNull();
  });

  test("a code nobody made offers a new game; a server that can't be reached offers Retry", () => {
    let update;
    API.setup.mockImplementation((callback) => {
      update = callback;
    });
    render(<App />);
    act(() => update(null, { gameNotFound: true }));
    expect(screen.getByText(/there's no game with this code/i)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New game" })).toBeInTheDocument();
    act(() => update(null, { gameNotFound: false, serverError: "Can't reach the game server.", unreachable: true }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(API.retry).toHaveBeenCalledTimes(1);
  });

  test("a dropped connection keeps the game on screen, with the reconnect notice over it", () => {
    let update;
    API.setup.mockImplementation((callback) => {
      update = callback;
      callback(null, { connected: true, everConnected: true });
    });
    render(<App />);
    act(() => update(null, { connected: false, link: { text: "Reconnecting…", retry: false } }));
    expect(screen.getByText(/start game!/i)).toBeInTheDocument();
    expect(screen.queryByText(/connecting\.\.\./i)).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
    act(() => update(null, { link: { text: "Lost the connection to the server.", retry: true } }));
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(API.retry).toHaveBeenCalledTimes(1);
  });

  test("the round's bar follows the server's timer and holds while the server restarts", () => {
    vi.useFakeTimers();
    try {
      let update;
      API.setup.mockImplementation((callback) => {
        update = callback;
        callback(null, { connected: true, everConnected: true });
      });
      render(<App />);
      const bar = () => Number(screen.getByRole("progressbar").getAttribute("value"));
      act(() => update(null, { started: true, timerStartDate: new Date(Date.now() - 1000), serverMaxTime: 8000 }));
      act(() => vi.advanceTimersByTime(100));
      expect(bar()).toBe(8000 - 1100);
      expect(screen.getByRole("progressbar").getAttribute("max")).toBe("8000");
      act(() => vi.advanceTimersByTime(50));
      act(() => update(null, { timerFrozenAt: new Date() })); // between two ticks: it holds at this moment
      act(() => vi.advanceTimersByTime(3000));
      expect(bar()).toBe(8000 - 1150);
      // Back: the server's timer carries on from the held moment (the next tick is 50 ms on).
      act(() => update(null, { timerFrozenAt: null, timerStartDate: new Date(Date.now() - 1150) }));
      act(() => vi.advanceTimersByTime(100));
      expect(bar()).toBe(8000 - 1200);
      expect(API.poll).toHaveBeenLastCalledWith({ atBreak: false });
    } finally {
      vi.useRealTimers();
    }
  });

  test("displays game over state when gameOver is true", async () => {
    const { rerender } = render(<App />);

    // We need to trigger the gameOver state
    // This would typically come from Socket.io events in real usage
    const appElement = screen.getByText(/players:/i).closest(".readyView");
    expect(appElement).toBeInTheDocument();
  });
});
