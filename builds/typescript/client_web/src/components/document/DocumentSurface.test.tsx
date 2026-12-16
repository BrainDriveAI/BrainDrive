import { fireEvent, render, screen } from "@testing-library/react";

import DocumentSurface from "./DocumentSurface";

describe("DocumentSurface", () => {
  it("renders page documents as readable Markdown", () => {
    render(<DocumentSurface mode="read" content={"# Your Goals\n\nA clear first step."} />);

    expect(screen.getByRole("heading", { name: "Your Goals" })).toBeInTheDocument();
    expect(screen.getByText("A clear first step.")).toBeInTheDocument();
  });

  it("hides Markdown comments while preserving the status, visible text and code examples", () => {
    const content = [
      "# Your Plan",
      "",
      "**Status:** Not started",
      "",
      "## First step",
      "",
      "<!-- Internal planning hint. -->",
      "",
      "<!-- Internal multiline",
      "planning hint. --> Visible after the comment.",
      "",
      "Visible before <!-- Internal inline hint. --> and after.",
      "",
      "`<!-- Inline example. -->`",
      "",
      "```html",
      "<!-- Fenced example. -->",
      "```",
      "",
      '<div title="<!-- Literal markup attribute. -->">Example markup</div>',
    ].join("\n");

    render(<DocumentSurface mode="read" content={content} />);

    const document = screen.getByRole("article", { name: "Document content" });
    expect(document).toHaveTextContent("Status: Not started");
    expect(screen.getByRole("heading", { name: "First step" })).toBeVisible();
    expect(document).not.toHaveTextContent(/Internal (?:inline |multiline )?planning hint|Internal inline hint/);
    expect(document).toHaveTextContent("Visible after the comment.");
    expect(document).toHaveTextContent("Visible before and after.");
    expect(document).toHaveTextContent("<!-- Inline example. -->");
    expect(document).toHaveTextContent("<!-- Fenced example. -->");
    expect(document).toHaveTextContent('<div title="<!-- Literal markup attribute. -->">Example markup</div>');
    expect(document.querySelector("[title]")).toBeNull();
  });

  it("keeps the document editable as plain text", () => {
    const onChange = vi.fn();
    render(<DocumentSurface mode="edit" content="# Your Plan" onChange={onChange} />);

    const editor = screen.getByRole("textbox", { name: "Document content" });
    expect(editor).toHaveValue("# Your Plan");
    fireEvent.change(editor, { target: { value: "# Updated plan" } });
    expect(onChange).toHaveBeenCalledWith("# Updated plan");
  });
});
