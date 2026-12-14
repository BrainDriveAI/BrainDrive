import { describe, expect, it } from "vitest";

import { projectDisplayLabel, rootProjectDisplayLabel, sidebarFileLabel } from "./sidebar-labels";

describe("sidebar labels", () => {
  it("translates canonical files into owner-facing labels", () => {
    expect(projectDisplayLabel("finance", "Finance")).toBe("Your Finance");
    expect(projectDisplayLabel("career", "Career")).toBe("Your Career");
    expect(projectDisplayLabel("custom-id", "Fitness")).toBe("Your Fitness");
    expect(projectDisplayLabel("new-project", "Your New Project")).toBe("Your New Project");
    expect(rootProjectDisplayLabel("career", "Career")).toBe("Career");
    expect(rootProjectDisplayLabel("relationships", "Relationships")).toBe("Relationships");
    expect(rootProjectDisplayLabel("fitness", "Fitness")).toBe("Fitness");
    expect(rootProjectDisplayLabel("finance", "Finance")).toBe("Finance");
    expect(rootProjectDisplayLabel("new-project", "Your New Project")).toBe("Your New Project");
    expect(sidebarFileLabel({ name: "spec.md", path: "documents/finance/spec.md" }, "finance")).toBe("Your Goals");
    expect(sidebarFileLabel({ name: "plan.md", path: "documents/finance/plan.md" }, "finance")).toBe("Your Plan");
    expect(sidebarFileLabel({ name: "journal.md", path: "documents/finance/journal.md" }, "finance")).toBe("Your Journal");
    expect(sidebarFileLabel({ name: "run-journal.md", path: "documents/finance/run-journal.md" }, "finance")).toBe("Journal");
    expect(sidebarFileLabel({ name: "2026-05-capital-one.md", path: "documents/finance/2026-05-capital-one.md" }, "finance")).toBe("2026 05 Capital One");
    expect(sidebarFileLabel({ name: "garden.md", path: "documents/home/garden/garden.md" }, "home")).toBe("Garden");
  });
});
