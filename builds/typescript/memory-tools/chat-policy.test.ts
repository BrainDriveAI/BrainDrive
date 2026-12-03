import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { expect, it } from "vitest";
import { createChatMemoryGuard } from "./chat-policy.js";

it("reserves steering writes for owner actions while allowing ordinary Memory work and reads", async () => {
  const root = await mkdtemp(path.join(tmpdir(), "bd-chat-memory-policy-"));
  try {
    const guard = createChatMemoryGuard(root);
    for (const file of ["AGENT-user.md", "documents/finance/run-journal.md", "plugins/finance/SKILL.md", "preferences/settings.json", "documents/finance"]) {
      expect(guard("memory_write", { path: file })).toMatchObject({ status: "denied", output: { code: "owner_action_required" } });
      expect(guard("memory_delete", { path: file })).toMatchObject({ status: "denied" });
      expect(guard("memory_read", { path: file })).toBeNull();
    }
    expect(guard("memory_edit", { path: "me/profile.md" })).toBeNull();
    expect(guard("memory_write", { path: "documents/finance/journal.md" })).toBeNull();
    expect(guard("memory_update_page_work", { path: "documents/finance/plan.md" })).toBeNull();
  } finally {
    await rm(root, { recursive: true });
  }
});
