import { describe, expect, it } from "vitest";
import { pageWorkNotice, storedPageWorkNotice } from "./page-work-notice";

describe("Journal change notice", () => {
  it("shows Journal access after a confirmed first-plan snapshot, including on replay", () => {
    const name = "memory_save_first_plan";
    const output = { status: "saved", snapshot_saved: true };
    const notice = "Starting snapshot saved. You can read or edit Your Journal anytime in Your Files.";
    expect(pageWorkNotice(name, "ok", output)).toBe(notice);
    expect(storedPageWorkNotice(JSON.stringify({ call: { name }, status: "ok", output }))).toBe(notice);
    expect(pageWorkNotice(name, "error", output)).toBeNull();
    expect(pageWorkNotice(name, "ok", { status: "already_saved" })).toBeNull();
    expect(pageWorkNotice(name, "ok", { status: "saved", snapshot_saved: false })).toBeNull();
  });

  it("uses the saved destination in both the stream and restored history", () => {
    const name = "memory_append_page_journal";
    const output = { page_change: { page: "Clay Inventory", document: "Your Journal", change: "Counted fourteen pots." } };
    const notice = "Clay Inventory · Your Journal: Counted fourteen pots.";
    expect(pageWorkNotice(name, "ok", output)).toBe(notice);
    expect(storedPageWorkNotice(JSON.stringify({ call: { name }, status: "ok", output }))).toBe(notice);
    expect(pageWorkNotice(name, "error", output)).toBeNull();
    expect(pageWorkNotice("memory_edit", "ok", output)).toBeNull();
    const quiet = { path: "documents/clay-inventory/journal.md", status: "saved" };
    expect(pageWorkNotice(name, "ok", quiet)).toBeNull();
    expect(storedPageWorkNotice(JSON.stringify({ call: { name }, status: "ok", output: quiet }))).toBeNull();
  });

  it("shows the exact recovery file only when the pending check-in was saved", () => {
    const name = "memory_repair_page_journal";
    const output = { recovery_path: "documents/finance/journal-recovery-2026-12-10-a1b2.md", pending_entry_saved: true };
    const notice = `Check-in saved in ${output.recovery_path}. The original Journal was preserved.`;
    expect(pageWorkNotice(name, "ok", output)).toBe(notice);
    expect(storedPageWorkNotice(JSON.stringify({ call: { name }, status: "ok", output }))).toBe(notice);
    expect(pageWorkNotice(name, "ok", { recovery_path: output.recovery_path })).toBeNull();
    expect(pageWorkNotice(name, "error", output)).toBeNull();
  });
});
