import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, vi } from "vitest";

import CloudSetup, { type CloudScenario } from "./CloudSetup";

afterEach(() => vi.useRealTimers());

function click(name: string) {
  fireEvent.click(screen.getByRole("button", { name }));
}

function start(scenario: CloudScenario) {
  const callbacks = { onBack: vi.fn(), onCancel: vi.fn(), onReady: vi.fn() };
  const view = render(<CloudSetup scenario={scenario} {...callbacks} />);
  fireEvent.change(screen.getByLabelText("Email address"), { target: { value: "sam@example.test" } });
  click("Continue");
  expect(callbacks.onReady).not.toHaveBeenCalled();
  expect(screen.queryByText("Choose an amount")).not.toBeInTheDocument();
  return { ...callbacks, unmount: view.unmount };
}

it.each(["invite", "return"] as const)("verifies %s once without checkout, even after an expired link", (scenario) => {
  const { onReady } = start(scenario);
  click("Try an expired link");
  expect(onReady).not.toHaveBeenCalled();
  click("Send another link");
  click("Open demo sign-in link");
  expect(onReady).toHaveBeenCalledExactlyOnceWith(scenario === "invite" ? "$1 in invitation credits added." : "");
});

it("ignores a repeated verification result while the parent finishes connecting", () => {
  const { onReady } = start("invite");
  click("Open demo sign-in link");
  click("Open demo sign-in link");
  expect(onReady).toHaveBeenCalledTimes(1);
});

it("lets the owner correct their address or return to the setup prompt", () => {
  const { onReady, onBack } = start("new");
  click("Back");
  expect(screen.getByLabelText("Email address")).toHaveValue("sam@example.test");
  expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  click("Back");
  expect(onBack).toHaveBeenCalledTimes(1);
  expect(onReady).not.toHaveBeenCalled();
});

it("holds the message instead of showing checkout when credit status is unavailable", () => {
  const { onReady } = start("outage");
  click("Open demo sign-in link");
  expect(screen.queryByText("Choose an amount")).not.toBeInTheDocument();
  expect(onReady).not.toHaveBeenCalled();
  click("Retry");
  expect(onReady).toHaveBeenCalledExactlyOnceWith("");
});

it("checks the minimum, shows the chosen total and waits for confirmation", () => {
  vi.useFakeTimers();
  const { onReady } = start("new");
  click("Open demo sign-in link");
  click("Custom");
  const amount = screen.getByLabelText("Amount in US dollars");
  fireEvent.change(amount, { target: { value: "4.99" } });
  click("Continue to checkout");
  expect(amount).toBeInvalid();
  fireEvent.change(amount, { target: { value: "8.50" } });
  click("Continue to checkout");
  expect(screen.getByText("sam@example.test")).toBeVisible();
  expect(screen.getByText("$8.50")).toBeVisible();
  click("Simulate payment");
  expect(onReady).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Simulate payment" })).toBeNull();
  act(() => vi.runAllTimers());
  expect(onReady).toHaveBeenCalledExactlyOnceWith("$8.50 in credits added.");
});

it("waits for a delayed payment instead of offering another checkout", () => {
  vi.useFakeTimers();
  const { onReady } = start("delayed");
  click("Open demo sign-in link");
  click("Continue to checkout");
  click("Simulate payment");
  act(() => vi.runAllTimers());
  expect(onReady).not.toHaveBeenCalled();
  expect(screen.queryByText("Simulate payment")).not.toBeInTheDocument();
  click("Check payment status");
  expect(onReady).toHaveBeenCalledExactlyOnceWith("$5 in credits added.");
});

it.each(["Cancel checkout", "Try a declined payment"])("returns directly to the draft on %s", (action) => {
  const { onCancel, onReady } = start("new");
  click("Open demo sign-in link");
  click("Continue to checkout");
  click(action);
  expect(onReady).not.toHaveBeenCalled();
  expect(onCancel).toHaveBeenCalledTimes(1);
});

it("drops a late payment callback if the setup is abandoned", () => {
  vi.useFakeTimers();
  const { unmount, onReady } = start("new");
  click("Open demo sign-in link");
  click("Continue to checkout");
  click("Simulate payment");
  unmount();
  act(() => vi.runAllTimers());
  expect(onReady).not.toHaveBeenCalled();
});
