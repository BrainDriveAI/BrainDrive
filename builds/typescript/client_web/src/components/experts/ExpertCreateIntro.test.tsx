import { fireEvent, render, screen } from "@testing-library/react";

import type { Message } from "@/types/ui";
import ExpertCreationForm from "./ExpertCreateIntro";

describe("first-run development preview", () => {
  const initial = {
    firstRun: true, messages: [], restoring: false, working: false,
    onBack: () => {}, onSend: () => true, onDecide: async () => {},
  };

  beforeEach(() => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("starts the existing interview with the owner's message and description context", async () => {
    const onSend = vi.fn(() => true);
    const { rerender } = render(<ExpertCreationForm {...initial} onSend={onSend} />);
    const input = await screen.findByRole("textbox", { name: "What Expert would you like to create?" });
    expect(screen.getByText(/Send uses your configured model/)).toBeVisible();
    fireEvent.change(input, { target: { value: "  Plan reunion dinners  " } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(onSend).toHaveBeenCalledExactlyOnceWith("Plan reunion dinners", {
      stage: "describe", action: "continue", available_actions: ["continue", "add_source"],
    });
    rerender(<ExpertCreationForm {...initial} onSend={onSend} messages={[
      { id: "request", role: "user", content: "Plan reunion dinners" },
      { id: "reply", role: "assistant", content: "How many guests?" },
    ]} />);
    expect(screen.queryByText("Previous answers")).toBeNull();
    const turns = screen.getAllByRole("article");
    expect(turns).toHaveLength(2);
    expect(turns[0]).toHaveTextContent("Plan reunion dinners");
    expect(turns[1]).toHaveTextContent("How many guests?");
    expect(screen.getByRole("button", { name: "Draft Expert" })).toBeEnabled();
    expect(screen.getByLabelText("Add a source")).toBeEnabled();
    const answer = screen.getByRole("textbox", { name: "Your answer" });
    expect(answer).toHaveAttribute("rows", "1");
    fireEvent.change(answer, { target: { value: "Six" } });
    fireEvent.keyDown(answer, { key: "Enter" });
    expect(onSend).toHaveBeenLastCalledWith("Six", {
      stage: "shape", action: "continue", available_actions: ["continue", "draft", "add_source"],
    });
    expect(screen.queryByText("BrainDrive guide")).toBeNull();
  });

  it("keeps the answer after a refused send and when switching to source options", async () => {
    const onBack = vi.fn();
    render(<ExpertCreationForm {...initial} onSend={() => false} onBack={onBack} />);
    const input = await screen.findByRole("textbox", { name: "What Expert would you like to create?" });
    fireEvent.change(input, { target: { value: "Sort my notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(input).toHaveValue("Sort my notes");
    fireEvent.click(screen.getByRole("button", { name: "Use detailed form and add sources" }));
    expect(screen.getByLabelText("Add a source")).toBeEnabled();
    expect(screen.getByRole("textbox", { name: "What should this Expert help you do?" })).toHaveValue("Sort my notes");
    fireEvent.click(screen.getByRole("button", { name: "Back to setup" }));
    expect(onBack).toHaveBeenCalledOnce();
  });

  it("guards an unsent interview answer until it is submitted", async () => {
    const dirty = vi.fn();
    const send = vi.fn(() => true);
    render(<ExpertCreationForm {...initial} onSend={send} onDraftDirtyChange={dirty} messages={[
      { id: "ask", role: "user", content: "Plan reunion dinners" },
      { id: "reply", role: "assistant", content: "How many guests?" },
    ]} />);
    fireEvent.change(screen.getByRole("textbox", { name: "Your answer" }), { target: { value: "Six" } });
    expect(dirty).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "Continue" }));
    expect(dirty).toHaveBeenLastCalledWith(false);
    expect(send).toHaveBeenCalledOnce();
  });

  it("leaves model setup, recovery and restoration in control", () => {
    const { rerender } = render(<ExpertCreationForm {...initial} onOpenSettings={() => {}} />);
    expect(screen.getByRole("button", { name: "Open Settings" })).toBeVisible();
    rerender(<ExpertCreationForm {...initial} restoring />);
    expect(screen.getByRole("status")).toHaveTextContent("Loading your answers");
    rerender(<ExpertCreationForm {...initial} recovery={<p>Try again later</p>} />);
    expect(screen.getByText("Try again later")).toBeVisible();
  });
});

it("keeps the detailed form by default", () => {
  render(<ExpertCreationForm messages={[]} restoring={false} working={false}
    onSend={() => true} onBack={() => {}} onDecide={async () => {}} />);
  expect(screen.getByLabelText("Add a source")).toBeEnabled();
});

it("replaces the waiting indicator with the current interview reply as it streams", () => {
  const props = { restoring: false, onSend: () => true, onDecide: async () => {}, onBack: () => {} };
  const interview: Message[] = [
    { id: "request", role: "user", content: "Help me organize workshop notes." },
    { id: "previous", role: "assistant", content: "What should the plan include?" },
    { id: "answer", role: "user", content: "One action and its owner." },
  ];
  const { rerender } = render(<ExpertCreationForm {...props} messages={interview} working />);

  expect(screen.getByRole("status")).toHaveTextContent("BrainDrive is preparing the next step");
  expect(screen.queryByRole("heading", { name: "From BrainDrive" })).not.toBeInTheDocument();

  const messages: Message[] = [...interview, { id: "reply", role: "assistant", content: "I’ll include one action." }];
  rerender(<ExpertCreationForm {...props} messages={messages} working />);

  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  expect(screen.getByRole("heading", { name: "From BrainDrive" })).toBeInTheDocument();
  expect(screen.getByText("I’ll include one action.")).toBeVisible();
  expect(screen.queryByRole("textbox", { name: "Your answer" })).not.toBeInTheDocument();

  rerender(<ExpertCreationForm {...props} messages={messages} working={false} />);
  expect(screen.getByRole("textbox", { name: "Your answer" })).toBeEnabled();
});

it("moves a context notice into previous answers when the interview continues", () => {
  const props = { restoring: false, working: false, onSend: () => true, onDecide: async () => {}, onBack: () => {} };
  const content = "BrainDrive summarized earlier messages for this reply. Your full chat is still here.";
  const messages: Message[] = [
    { id: "context-prompt", role: "user", content: "Add a next step." },
    { id: "context-summarized", role: "notice", presentation: "context-notice", content },
    { id: "context-reply", role: "assistant", content: "What should the first step accomplish?" },
  ];
  const { rerender } = render(<ExpertCreationForm {...props} messages={messages} />);
  expect(screen.getByRole("status")).toHaveTextContent(content);

  rerender(<ExpertCreationForm {...props} messages={[
    ...messages,
    { id: "follow-up", role: "user", content: "Send the notes." },
    { id: "follow-up-reply", role: "assistant", content: "I’ll include that." },
  ]} />);
  expect(screen.queryByRole("status")).not.toBeInTheDocument();
  fireEvent.click(screen.getByText("Previous answers", { exact: true }));
  expect(screen.getByText(content)).toBeVisible();
});
