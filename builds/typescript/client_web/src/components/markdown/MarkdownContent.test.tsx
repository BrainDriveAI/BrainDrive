import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

import MarkdownContent from "./MarkdownContent";

describe("MarkdownContent", () => {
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

  it("displays resource addresses as text and keeps markup and unsupported links inert", () => {
    const { container } = render(<MarkdownContent content={`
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
