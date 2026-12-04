import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import Composer from "./Composer";

describe("Composer", () => {
  it("disables send when empty and clears after sending", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();

    render(<Composer onSend={onSend} />);

    const textarea = screen.getByPlaceholderText("Message your BrainDrive...");
    const sendButton = screen.getByRole("button", { name: "Send message" });

    expect(sendButton).toBeDisabled();

    await user.type(textarea, "Hello BrainDrive");

    expect(sendButton).not.toBeDisabled();

    await user.click(sendButton);

    expect(onSend).toHaveBeenCalledWith("Hello BrainDrive", false);
    expect(textarea).toHaveValue("");
    expect(sendButton).toBeDisabled();

    await waitFor(() => {
      expect(textarea).toHaveFocus();
    });
  });

  it("restores textarea focus after streaming completes", async () => {
    const user = userEvent.setup();
    const { rerender } = render(<Composer isStreaming={true} />);

    const textarea = screen.getByPlaceholderText("Message your BrainDrive...");
    const stopButton = screen.getByRole("button", { name: "Stop generating" });

    await user.click(stopButton);
    expect(textarea).not.toHaveFocus();

    rerender(<Composer isStreaming={false} />);

    await waitFor(() => {
      expect(textarea).toHaveFocus();
    });
  });

  it("reports transferred text to local commands and resets after clearing the draft", async () => {
    const user = userEvent.setup();
    const onSend = vi.fn();
    const onCommand = vi.fn(() => true);
    render(<Composer onSend={onSend} onCommand={onCommand} />);
    const textarea = screen.getByPlaceholderText("Message your BrainDrive...");
    await user.click(textarea);
    await user.paste("share this Expert");
    await user.keyboard("{Enter}");
    expect(onCommand).toHaveBeenLastCalledWith("share this Expert", true);

    await user.paste("some text");
    await user.clear(textarea);
    await user.type(textarea, "share this Expert{Enter}");
    expect(onCommand).toHaveBeenLastCalledWith("share this Expert", false);
    expect(onSend).not.toHaveBeenCalled();
  });

  it("does not expose document attachment controls", () => {
    const { container } = render(<Composer />);

    expect(container.querySelector('input[type="file"]')).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Attach file" })).not.toBeInTheDocument();
  });
});
