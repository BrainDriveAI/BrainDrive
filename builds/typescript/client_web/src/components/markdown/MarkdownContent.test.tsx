import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import MarkdownContent from "./MarkdownContent";

describe("MarkdownContent", () => {
  it("preserves assistant line breaks alongside ordinary Markdown structure", () => {
    const prose = "A single paragraph should wrap as needed when the chat column gets narrower.";
    const content = [
      "Balcony check.  \r\nParsley: **WATER**.\r\nChives: WAIT.",
      prose,
      "- Check the soil\n- Read the label",
      "| Plant | Action |\n| --- | --- |\n| Parsley | WATER |",
      "```text\ndry\ndamp\n```",
    ].join("\n\n");
    const { container } = render(<MarkdownContent content={content} preserveLineBreaks />);

    const paragraph = screen.getByText(/Balcony check/u).closest("p")!;
    expect(paragraph.querySelectorAll("br")).toHaveLength(2);
    expect(within(paragraph).getByText("WATER")).toHaveProperty("tagName", "STRONG");
    expect(screen.getByText(prose).querySelector("br")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByRole("table")).toBeVisible();
    expect(container.querySelector("pre code")?.textContent).toBe("dry\ndamp\n");
    expect(container.querySelector("pre br")).toBeNull();
  });

  it("uses ordinary soft breaks outside assistant chat", () => {
    const { container } = render(<MarkdownContent content={"First part of a paragraph\ncontinued on the next source line."} />);

    expect(container.querySelector("p br")).toBeNull();
  });

  it("renders markdown headings, paragraphs, lists, tables, links, checklists, and long sections", () => {
    const longParagraph = "Readable section content. ".repeat(30);
    const content = `# Owner goals

A paragraph with **important context**.

- First item
- Second item

| Goal | Status |
| --- | --- |
| Walk | Active |

[Open the plan](https://example.test/plan)

- [x] Read the page
- [ ] Review the next step

${longParagraph}`;

    const { container } = render(<MarkdownContent content={content} />);

    expect(screen.getByRole("heading", { level: 1, name: "Owner goals" })).toBeInTheDocument();
    expect(screen.getByText("First item")).toBeInTheDocument();
    expect(screen.getByRole("table")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Open the plan" })).not.toHaveAttribute("href");
    expect(container.querySelectorAll('input[type="checkbox"]')).toHaveLength(2);
    expect(container.textContent).toContain("Readable section content.");
    expect(container.textContent).not.toContain("| Goal | Status |");
  });

  it.each([false, true])("keeps external resources and unsupported markup inert with line-break preservation set to %s", (preserveLineBreaks) => {
    const { container } = render(<MarkdownContent preserveLineBreaks={preserveLineBreaks} content={`
![Cabinet diagram](https://example.test/cabinet.svg)

<iframe src="https://example.test/frame"></iframe>

<div style="background-image: url('https://example.test/picture')">Cabinet</div>

[File](file:///report.md) [Data](data:text/plain,report)
[Script](javascript:void%280%29) [Custom](workshop:report)
[Relative](/report) [Protocol relative](//example.test/report)`} />);

    expect(screen.getByText("https://example.test/cabinet.svg")).toBeVisible();
    expect(screen.getByText(/<iframe src=/)).toBeVisible();
    expect(screen.getByText(/background-image:/)).toBeVisible();
    expect(container.querySelector("img, iframe, [style], a[href]")).toBeNull();
    expect(screen.queryByRole("button")).toBeNull();
  });

  it.each([
    "https://example.test/guide?item=cabinet#inventory",
    "mailto:workshop@example.test?subject=Cabinet%20inventory",
  ])("opens %s only after the owner reviews the full address and continues", async (address) => {
    const user = userEvent.setup();
    const open = vi.spyOn(window, "open").mockReturnValue(null);
    try {
      render(<MarkdownContent content={`[Workshop](${address})`} />);
      const trigger = screen.getByRole("button", { name: "Workshop" });
      await user.click(trigger);
      const dialog = screen.getByRole("dialog", { name: "Open external link" });
      expect(within(dialog).getByText(address)).toBeVisible();
      expect(open).not.toHaveBeenCalled();

      await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
      expect(open).not.toHaveBeenCalled();
      await waitFor(() => expect(trigger).toHaveFocus());

      await user.keyboard("{Enter}");
      await user.click(screen.getByRole("button", { name: "Continue" }));
      expect(open).toHaveBeenCalledExactlyOnceWith(address, "_blank", "noopener,noreferrer");
      await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    } finally {
      open.mockRestore();
    }
  });
});
