import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { authenticatedFetch } from "@/api/auth-adapter";
import PageConnections from "./PageConnections";

vi.mock("@/api/auth-adapter", () => ({ authenticatedFetch: vi.fn() }));
afterEach(() => vi.clearAllMocks());

it("keeps unrelated pages free of connection controls", async () => {
  vi.mocked(authenticatedFetch).mockResolvedValue(Response.json({ available: false }));
  const view = render(<PageConnections pageId="other" />);
  await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledOnce());
  expect(view.container).toBeEmptyDOMElement();
});

it("updates grants and decisions when returning to chat without repeating a proposal", async () => {
  const data = (services: string[], receipts: object[]) => Response.json({ available: true, connection: {
    services, receipts, simulated: true, url: "http://127.0.0.1:5095/google/",
  } });
  const email = { tool: "email_send_to_self", state: "awaiting_approval", reference: "cafefeed" };
  const client = vi.mocked(authenticatedFetch)
    .mockResolvedValueOnce(data([], []))
    .mockResolvedValueOnce(data([email.tool], [email]))
    .mockResolvedValueOnce(data([email.tool], [{ ...email, state: "declined" }]));
  render(<PageConnections pageId="planner" />);
  expect(await screen.findByRole("link", { name: "Connections" })).toHaveAttribute("rel", "noopener noreferrer");
  fireEvent.focus(window);
  expect(await screen.findByRole("link", { name: "Review requests (1)" })).toBeInTheDocument();
  fireEvent.focus(window);
  expect(await screen.findByText(/Gmail · Declined/)).toBeInTheDocument();
  expect(client.mock.calls.every(([url, init]) => url === "/api/projects/planner/connections" && !init?.method)).toBe(true);
});
