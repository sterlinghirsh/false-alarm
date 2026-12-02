import React from "react";
import { render, screen, fireEvent } from "@testing-library/react";
import LinkNotice from "../LinkNotice";

test("an empty live region with nothing to say", () => {
  render(<LinkNotice view={null} onRetry={() => {}} />);
  expect(screen.getByRole("status")).toBeEmptyDOMElement();
});

test("the words, and a Retry button only once it gave up", () => {
  const onRetry = jest.fn();
  const { rerender } = render(<LinkNotice view={{ text: "Reconnecting…", retry: false }} onRetry={onRetry} />);
  expect(screen.getByRole("status")).toHaveTextContent("Reconnecting…");
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<LinkNotice view={{ text: "Lost the connection to the server.", retry: true }} onRetry={onRetry} />);
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});
