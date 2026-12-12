import { render, screen } from "@testing-library/react";

import type { Message } from "@/types/ui";
import ExpertCreationForm from "./ExpertCreateIntro";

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
