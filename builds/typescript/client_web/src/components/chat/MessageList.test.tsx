import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Message, PageWorkSave } from "@/types/ui";

import MessageList from "./MessageList";

const scrollIntoViewMock = vi.fn();

beforeEach(() => {
  scrollIntoViewMock.mockReset();
  Element.prototype.scrollIntoView = scrollIntoViewMock;
});

it("renders each saved line of an assistant reply on its own line", () => {
  const { container } = render(<MessageList messages={[{
    id: "plant-actions",
    role: "assistant",
    content: "Balcony check.\nParsley: WATER.\nChives: WAIT.",
  }]} />);

  expect(container.querySelectorAll("article p br")).toHaveLength(2);
});

it("groups consecutive saves by turn and formats the expanded details", async () => {
  const user = userEvent.setup();
  const save = (id: string, turnId: string, title: PageWorkSave["files"][number]["title"], detail: string, page = "Finance"): Message =>
    ({ id, role: "notice", content: detail, pageWork: { page, turnId, files: [{ title, detail }] } });
  render(<MessageList activePageName="Finance" messages={[
    save("goals", "turn-1", "Your Goals", "Set an emergency fund target."),
    save("journal", "turn-1", "Your Journal", "## Check-in\n\n- Entry: Moved money to savings."),
    save("journal-other-turn", "turn-2", "Your Journal", "Added a later note.", "Career"),
  ]} />);

  const groups = screen.getAllByLabelText("Saved page changes");
  expect(groups).toHaveLength(2);
  expect(groups[0]).not.toHaveAttribute("open");
  expect(groups[1]).toHaveTextContent("Saved: Your Journal (Career)");
  const groupedSave = within(groups[0]!);
  await user.click(groupedSave.getByText("Saved: Your Goals, Your Journal", { exact: true }));
  expect(groups[0]).toHaveAttribute("open");
  expect(groupedSave.getByRole("heading", { name: "Check-in" })).toBeVisible();
  expect(groupedSave.getByRole("listitem")).toHaveTextContent("Entry: Moved money to savings.");
});

describe("MessageList scroll behavior", () => {
  it("reveals a newly confirmed Expert once while the rest of the reply is still streaming", () => {
    const proposal: Message = { id: "old", role: "assistant", content: "The earlier proposal used mint." };
    const saved: Message = { id: "saved", role: "notice", presentation: "expert-saved", content: "Your Expert is saved." };
    const revealExpertSave = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const conversationScroll = { id: "builder-chat", positions: new Map(), ready: true, streaming: true };
    const { container, rerender } = render(<MessageList messages={[]} />);

    rerender(<MessageList messages={[proposal, saved]} conversationScroll={conversationScroll}
      onOpenExpertSettings={vi.fn()} revealExpertSave={revealExpertSave} />);
    expect(scrollIntoViewMock).toHaveBeenCalledExactlyOnceWith({ block: "start" });
    expect(scrollIntoViewMock.mock.contexts[0]).toContainElement(screen.getByRole("heading", { name: "Your Expert is saved." }));
    expect(screen.getByText(proposal.content)).toBeInTheDocument();

    const viewport = container.firstElementChild!;
    viewport.scrollTop = 100;
    rerender(<MessageList messages={[proposal, saved]} conversationScroll={{ ...conversationScroll, streaming: false }}
      onOpenExpertSettings={vi.fn()} revealExpertSave={revealExpertSave} />);
    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
    expect(viewport.scrollTop).toBe(100);
  });

  it("restores the saved viewport when an assistant reply is still streaming", () => {
    const userMessage: Message = { id: "u-1", role: "user", content: "Continue with the plan" };
    const assistantMessage: Message = { id: "a-1", role: "assistant", content: "Let's review the steps." };
    const conversationScroll = {
      id: "finance-chat",
      positions: new Map([["finance-chat", { top: 220, atBottom: true }]]),
      ready: true,
      streaming: true,
    };
    const { container, rerender } = render(
      <MessageList messages={[userMessage]} conversationScroll={conversationScroll} />
    );
    const viewport = container.firstElementChild!;
    expect(viewport.scrollTop).toBe(220);

    rerender(<MessageList messages={[userMessage, assistantMessage]} conversationScroll={conversationScroll} />);
    expect(viewport.scrollTop).toBe(220);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it("keeps the viewport when a visible draft receives its conversation ID", () => {
    const messages: Message[] = [{ id: "u-1", role: "user", content: "Start my plan" }];
    const { container, rerender } = render(<MessageList messages={messages} />);
    const viewport = container.firstElementChild!;
    viewport.scrollTop = 125;
    const conversationScroll = { id: "new-chat", positions: new Map(), ready: true, streaming: false };

    rerender(<MessageList messages={messages} conversationScroll={conversationScroll} />);

    expect(viewport.scrollTop).toBe(125);
    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it("does not jump to the bottom when an assistant response starts", () => {
    const userMessage: Message = { id: "u-1", role: "user", content: "Build me a fitness plan" };
    const assistantMessage: Message = { id: "a-1", role: "assistant", content: "Here is a plan..." };

    const { rerender } = render(<MessageList messages={[userMessage]} />);
    scrollIntoViewMock.mockClear();

    rerender(<MessageList messages={[userMessage, assistantMessage]} />);

    expect(scrollIntoViewMock).not.toHaveBeenCalled();
  });

  it("scrolls down when the user submits a new message", () => {
    const userMessage: Message = { id: "u-1", role: "user", content: "Build me a fitness plan" };

    const { rerender } = render(<MessageList messages={[]} />);
    scrollIntoViewMock.mockClear();

    rerender(<MessageList messages={[userMessage]} />);

    expect(scrollIntoViewMock).toHaveBeenCalledTimes(1);
  });
});
