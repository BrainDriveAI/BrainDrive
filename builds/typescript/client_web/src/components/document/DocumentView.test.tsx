import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import { deleteExpertWorkFile } from "@/api/expert-adapter";
import { readFileContent, writeFileContent } from "@/api/gateway-adapter";
import { GatewayError } from "@/api/types";

import DocumentView from "./DocumentView";

vi.mock("@/api/gateway-adapter", () => ({
  readFileContent: vi.fn(),
  writeFileContent: vi.fn(),
}));
vi.mock("@/api/expert-adapter", () => ({ deleteExpertWorkFile: vi.fn() }));

describe("DocumentView", () => {
  const readFileContentMock = vi.mocked(readFileContent);
  const writeFileContentMock = vi.mocked(writeFileContent);

  beforeEach(() => {
    readFileContentMock.mockClear();
    writeFileContentMock.mockClear();
    readFileContentMock.mockResolvedValue({ content: "# Original\n", revision: "first-revision" });
    writeFileContentMock.mockResolvedValue(undefined);
  });

  it("shows the page and source document and saves plain text edits", async () => {
    const user = userEvent.setup();
    const onStateChange = vi.fn();

    render(
      <DocumentView
        projectId="finance"
        projectName="Finance"
        file={{ name: "plan.md", path: "documents/finance/plan.md" }}
        onBack={vi.fn()}
        onStateChange={onStateChange}
      />
    );

    expect(await screen.findByText("Original")).toBeInTheDocument();
    expect(screen.getByLabelText("Document source")).toHaveTextContent(
      "From Your Finance · Source: documents/finance/plan.md"
    );

    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(onStateChange).toHaveBeenLastCalledWith("editing");

    const editor = screen.getByRole("textbox");
    await user.clear(editor);
    await user.type(editor, "# Updated\nPlain text remains plain.");
    await user.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() => {
      expect(writeFileContentMock).toHaveBeenCalledWith(
        "finance",
        "documents/finance/plan.md",
        "# Updated\nPlain text remains plain.",
        "first-revision",
      );
    });
    expect(await screen.findByRole("status")).toHaveTextContent("Saved");
    expect(onStateChange).toHaveBeenLastCalledWith("viewing");
  });

  it("preserves the Journal marker through editing, saving and reopening", async () => {
    const user = userEvent.setup();
    const marker = "<!-- New entries go directly below this line, newest first. Keep this line in place. -->";
    const original = `# Your Journal\n\n${marker}\n\n## 2026-01-01 - Check-in\n\n- Entry: Walked on Monday.\n`;
    const edited = original.replace("Monday", "Tuesday");
    readFileContentMock
      .mockResolvedValueOnce({ content: original, revision: "first-revision" })
      .mockResolvedValue({ content: edited, revision: "saved-revision" });
    const props = {
      projectId: "fitness", projectName: "Fitness",
      file: { name: "journal.md", path: "documents/fitness/journal.md" },
      onBack: vi.fn(),
    };
    const rendered = render(<DocumentView {...props} />);
    expect(await screen.findByText(/Walked on Monday/)).toBeVisible();
    expect(screen.getByRole("article", { name: "Document content" })).not.toHaveTextContent(marker);

    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox", { name: "Document content" });
    expect(editor).toHaveValue(original);
    await user.clear(editor);
    await user.paste(edited);
    await user.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writeFileContentMock).toHaveBeenCalledWith(
      "fitness", props.file.path, edited, "first-revision",
    ));
    expect(await screen.findByText(/Walked on Tuesday/)).toBeVisible();

    rendered.unmount();
    render(<DocumentView {...props} />);
    expect(await screen.findByText(/Walked on Tuesday/)).toBeVisible();
    expect(screen.getByRole("article", { name: "Document content" })).not.toHaveTextContent(marker);
    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByRole("textbox", { name: "Document content" })).toHaveValue(edited);
  });

  it("renders an owner-facing explanation in the Agent orientation", async () => {
    const guidance = [
      "# Your Agent - Agent Context",
      "",
      "## Why BrainDrive Works This Way",
      "",
      "BrainDrive reads the pages that matter so you do not have to repeat yourself.",
      "These rules help you see what BrainDrive knows and where it saves it.",
    ].join("\n");
    readFileContentMock.mockResolvedValueOnce({ content: guidance });

    render(
      <DocumentView
        projectId="your-agent"
        projectName="Your Agent"
        file={{ name: "AGENT.md", path: "memory/starter-pack/projects/templates/your-agent/AGENT.md" }}
        onBack={vi.fn()}
      />
    );

    expect(await screen.findByRole("heading", {
      level: 2,
      name: "Why BrainDrive Works This Way",
    })).toBeInTheDocument();
    expect(screen.getByText(/BrainDrive reads the pages that matter/)).toBeInTheDocument();
    expect(screen.getByText(/These rules help you see what BrainDrive knows/)).toBeInTheDocument();
  });

  it("asks before leaving with unsaved changes", async () => {
    const user = userEvent.setup();
    const onBack = vi.fn();

    render(
      <DocumentView
        projectId="finance"
        projectName="Finance"
        file={{ name: "plan.md", path: "documents/finance/plan.md" }}
        onBack={onBack}
      />
    );

    await screen.findByText("Original");
    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.type(screen.getByRole("textbox"), "Changed");
    await user.click(screen.getByRole("button", { name: "Back to chat" }));

    expect(screen.getByRole("dialog")).toHaveTextContent("Keep your unsaved changes?");
    expect(onBack).not.toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Keep editing" }));
    expect(screen.getByRole("textbox")).toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Back to chat" }));
    await user.click(screen.getByRole("button", { name: "Discard and go back" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps the draft visible when saving loses permission", async () => {
    const user = userEvent.setup();
    writeFileContentMock.mockRejectedValueOnce(new Error("401 unauthorized"));

    render(
      <DocumentView
        projectId="finance"
        projectName="Finance"
        file={{ name: "plan.md", path: "documents/finance/plan.md" }}
        onBack={vi.fn()}
      />
    );

    await screen.findByText("Original");
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox");
    await user.type(editor, " Keep this draft");
    await user.click(screen.getByRole("button", { name: "Save" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Your session no longer allows this edit. Your changes are still here."
    );
    expect(screen.getByRole("textbox")).toHaveValue("# Original\n Keep this draft");
  });

  it("keeps a conflicting draft and checks the reviewed revision on retry", async () => {
    const user = userEvent.setup();
    writeFileContentMock.mockRejectedValueOnce(new GatewayError("The saved file changed.", 409, "file_conflict"));
    render(<DocumentView projectId="finance" projectName="Finance"
      file={{ name: "plan.md", path: "documents/finance/plan.md" }} onBack={vi.fn()} />);

    await screen.findByText("Original");
    await user.click(screen.getByRole("button", { name: "Edit" }));
    const editor = screen.getByRole("textbox");
    await user.type(editor, "My draft");
    await user.click(screen.getByRole("button", { name: "Save" }));

    const review = await screen.findByRole("button", { name: "Review latest saved version" });
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    readFileContentMock.mockResolvedValueOnce({ content: "A newer owner edit", revision: "new-revision" });
    await user.click(review);
    const latest = await screen.findByRole("region", { name: "Latest saved version" });
    expect(latest).toHaveTextContent("A newer owner edit");
    expect(editor).toHaveValue("# Original\nMy draft");
    await user.click(within(latest).getByRole("button", { name: "Keep editing against this version" }));
    expect(writeFileContentMock).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole("button", { name: "Save" }));
    expect(writeFileContentMock).toHaveBeenLastCalledWith(
      "finance", "documents/finance/plan.md", "# Original\nMy draft", "new-revision",
    );
  });

  it("requires a fresh review and confirmation after a stale delete", async () => {
    const user = userEvent.setup();
    const remove = vi.mocked(deleteExpertWorkFile);
    remove.mockReset();
    remove.mockRejectedValueOnce(new GatewayError("This file changed.", 409, "file_conflict"));
    remove.mockResolvedValueOnce(undefined);
    const file = { name: "work.md", path: "documents/finance/added/work.md" };
    const onBack = vi.fn();
    render(<DocumentView projectId="finance" projectName="Finance" file={file} onBack={onBack} expertPage />);

    await screen.findByText("Original");
    const deleteButton = screen.getByRole("button", { name: "Delete file" });
    await user.click(deleteButton);
    await user.click(screen.getByRole("button", { name: "Confirm delete file" }));
    expect(remove).toHaveBeenCalledWith("finance", file.path, "first-revision");
    expect(await screen.findByRole("alert")).toHaveTextContent("This file changed.");
    expect(deleteButton).toBeDisabled();
    expect(screen.queryByRole("alertdialog")).not.toBeInTheDocument();

    const review = screen.getByRole("button", { name: "Review latest saved version" });
    readFileContentMock.mockRejectedValueOnce(new Error("Couldn't read the file."));
    await user.click(review);
    expect(await screen.findByRole("alert")).toHaveTextContent("Couldn't read the file.");
    expect(deleteButton).toBeDisabled();

    readFileContentMock.mockResolvedValueOnce({ content: "The newer owner edit", revision: "new-revision" });
    await user.click(review);
    await screen.findByText("The newer owner edit");
    expect(remove).toHaveBeenCalledTimes(1);
    expect(onBack).not.toHaveBeenCalled();
    await user.click(deleteButton);
    await user.click(screen.getByRole("button", { name: "Confirm delete file" }));
    expect(remove).toHaveBeenLastCalledWith("finance", file.path, "new-revision");
    expect(onBack).toHaveBeenCalledTimes(1);
  });
});
