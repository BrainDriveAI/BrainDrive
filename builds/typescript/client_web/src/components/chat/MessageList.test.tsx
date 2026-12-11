import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import type { Message, PageWorkSave } from "@/types/ui";

import MessageList from "./MessageList";

const scrollIntoViewMock = vi.fn();

beforeEach(() => {
  scrollIntoViewMock.mockReset();
  Element.prototype.scrollIntoView = scrollIntoViewMock;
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
