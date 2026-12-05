import { describe, expect, it } from "vitest";
import { pageWorkNotice, storedPageWorkNotice } from "./page-work-notice";

describe("Journal change notice", () => {
  it("uses the saved destination in both the stream and restored history", () => {
    const name = "memory_append_page_journal";
    const output = { page_change: { page: "Clay Inventory", document: "Your Journal", change: "Counted fourteen pots." } };
    const notice = "Clay Inventory · Your Journal: Counted fourteen pots.";
    expect(pageWorkNotice(name, "ok", output)).toBe(notice);
    expect(storedPageWorkNotice(JSON.stringify({ call: { name }, status: "ok", output }))).toBe(notice);
    expect(pageWorkNotice(name, "error", output)).toBeNull();
    expect(pageWorkNotice("memory_edit", "ok", output)).toBeNull();
  });
});
