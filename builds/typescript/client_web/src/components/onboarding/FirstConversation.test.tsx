import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState, type ComponentProps } from "react";

import FirstConversation from "./FirstConversation";

function renderChat(overrides: Partial<ComponentProps<typeof FirstConversation>> = {}) {
  const onSend = vi.fn();
  const onCloud = vi.fn();
  const onAdvanced = vi.fn();
  const onEdit = vi.fn();
  function Chat() {
    const [draft, setDraft] = useState(overrides.draft ?? "");
    return (
      <FirstConversation page="expert" stage="compose" {...overrides} draft={draft}
        onDraftChange={setDraft} onSend={onSend} onEdit={onEdit} onCloud={onCloud} onAdvanced={onAdvanced} />
    );
  }
  render(<Chat />);
  return { onSend, onCloud, onAdvanced, onEdit };
}

function finishReply() {
  act(() => { vi.advanceTimersByTime(1100); });
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("matchMedia", () => ({ matches: false }));
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("uses the chat composer without clearing the request before setup accepts it", () => {
  const { onSend } = renderChat();
  finishReply();
  const input = screen.getByRole("textbox", { name: "What Expert would you like to create?" });
  expect(input).toHaveAttribute("rows", "1");
  expect(screen.getByText("AI can make mistakes. Check important info.")).toBeVisible();
  fireEvent.change(input, { target: { value: "Plan dinner" } });
  fireEvent.keyDown(input, { key: "Enter", repeat: true });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("Plan dinner");
  expect(input).toHaveValue("Plan dinner");
});

it("waits for Cortex’s introduction and uses suggestions as editable drafts", () => {
  const { onSend } = renderChat();
  expect(screen.getByText("BrainDrive guide")).toBeVisible();
  expect(screen.getByRole("status", { name: "Cortex is typing" })).toBeVisible();
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.queryByRole("button", { name: "Help me decide" })).toBeNull();
  finishReply();
  expect(screen.getByText("What Expert would you like to create?")).toBeVisible();
  expect(screen.queryByText("How do I reply to this customer?")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Help me decide" }));
  const icon = screen.getByRole("img", { name: "Cortex" });
  expect(screen.queryByText("BrainDrive guide")).toBeNull();
  expect(screen.queryByRole("textbox")).toBeNull();
  finishReply();
  expect(screen.getByRole("img", { name: "Cortex" })).toBe(icon);
  fireEvent.click(screen.getByRole("button", { name: "How do I reply to this customer?" }));
  const input = screen.getByRole("textbox");
  expect(input).toHaveValue("Help me reply to customer emails in my own voice.");
  expect(input).toHaveFocus();
  fireEvent.change(input, { target: { value: "Reply in French" } });
  fireEvent.keyDown(input, { key: "Enter", shiftKey: true });
  fireEvent.keyDown(input, { key: "Enter", isComposing: true });
  expect(onSend).not.toHaveBeenCalled();
  fireEvent.keyDown(input, { key: "Enter" });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("Reply in French");
});

it("skips typing for reduced motion and keeps typed text when asking for help", () => {
  vi.stubGlobal("matchMedia", () => ({ matches: true }));
  const { onSend } = renderChat();
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Draft" } });
  fireEvent.click(screen.getByText("Help me decide"));
  expect(screen.getByRole("textbox")).toHaveValue("Draft");
  expect(screen.queryByRole("group", { name: "Try an example" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(onSend).toHaveBeenCalledExactlyOnceWith("Draft");
});

it("keeps Your Agent independent of Cortex", () => {
  const { onSend } = renderChat({ page: "agent" });
  expect(screen.getByRole("textbox", { name: "Your message" })).toBeVisible();
  expect(screen.queryByText("Help me decide")).toBeNull();
  expect(screen.queryByText("Cortex")).toBeNull();
  expect(onSend).not.toHaveBeenCalled();
});

it.each(["agent", "expert"] as const)("offers the same Cloud and Advanced choices for %s", (page) => {
  const { onSend, onCloud, onAdvanced, onEdit } = renderChat({ page, draft: "Plan dinner", stage: "connect" });
  finishReply();
  expect(screen.queryByRole("img", { name: "Cortex" }) !== null).toBe(page === "expert");
  expect(screen.getByText("Plan dinner")).toBeVisible();
  const explainer = screen.getByRole("link", { name: "How BrainDrive Cloud works" });
  expect(explainer).toHaveAttribute("href", "https://www.braindrive.ai/cloud");
  expect(explainer).toHaveAttribute("target", "_blank");
  expect(explainer).toHaveAttribute("rel", "noopener noreferrer");
  fireEvent.click(explainer);
  expect(onCloud).not.toHaveBeenCalled();
  expect(onAdvanced).not.toHaveBeenCalled();
  expect(onEdit).not.toHaveBeenCalled();
  expect(screen.getByText("Plan dinner")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Connect to BrainDrive Cloud" }));
  fireEvent.click(screen.getByRole("button", { name: /Advanced/ }));
  fireEvent.click(screen.getByRole("button", { name: "Edit draft" }));
  expect(onCloud).toHaveBeenCalledOnce();
  expect(onAdvanced).toHaveBeenCalledOnce();
  expect(onEdit).toHaveBeenCalledOnce();
  expect(onSend).not.toHaveBeenCalled();
});

it("keeps the sent message and reveals a separate empty reply box after Cortex finishes", () => {
  const { onSend } = renderChat({ stage: "sent", turns: [{ text: "Plan dinner", reply: "What is in your fridge?" }], freshReply: true, notice: "Connected" });
  expect(screen.queryByRole("textbox")).toBeNull();
  expect(screen.getByText("Connected")).toBeVisible();
  finishReply();
  expect(screen.getByText("What is in your fridge?")).toBeVisible();
  expect(screen.getAllByRole("img", { name: "Cortex" })).toHaveLength(1);
  expect(screen.getAllByText("Plan dinner")).toHaveLength(1);
  const reply = screen.getByRole("textbox", { name: "Reply to Cortex" });
  expect(reply).toHaveFocus();
  expect(reply).toHaveValue("");
  expect(screen.getByRole("button", { name: "Send" })).toBeDisabled();
  fireEvent.change(reply, { target: { value: "Tomatoes" } });
  fireEvent.keyDown(reply, { key: "Enter" });
  expect(onSend).toHaveBeenCalledExactlyOnceWith("Tomatoes");
  expect(screen.queryByText(/credits remaining/i)).toBeNull();
});
