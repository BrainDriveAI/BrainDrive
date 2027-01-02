import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { GatewayExpertService } from "../gateway/experts.js";
import { GatewayProjectService } from "../gateway/projects.js";
import { ensureGitReady } from "../git.js";
import { configureAuditFileSink, disableAuditFileSink } from "../logger.js";
import { initializeMemoryLayout } from "../memory/init.js";

it("installs all three portable dinner archives as separate Experts with only the reviewed files", async () => {
  const memory = await mkdtemp(path.join(tmpdir(), "dinner-archives-"));
  try {
    await initializeMemoryLayout(process.cwd(), memory);
    await ensureGitReady(memory);
    configureAuditFileSink(memory);
    const projects = new GatewayProjectService(memory);
    const experts = new GatewayExpertService(memory, projects);
    const instances = new Set<string>();
    for (const name of ["weekly-dinner", "weekly-dinner-activepieces", "weekly-dinner-planner"]) {
      const { id } = await projects.createBlankExpertPage();
      const zip = await readFile(path.join("examples/dinner-packages", name + ".zip"));
      const review = await experts.reviewInstall(id, zip, "elsewhere");
      if (review.install_blocked) throw Error("Unexpected install block");
      expect(review.metadata.name).toBe(name);
      const expected = ["plugin.json", "skills/" + name + "/SKILL.md"];
      expect(review.files.map(file => file.path).sort()).toEqual(expected);
      for (const file of review.files) {
        expect(file.content).toBe(await readFile(path.join("examples", name, file.path), "utf8"));
      }
      const saved = await experts.install(id, zip, "elsewhere", review.review_token);
      expect(saved.expert_instance_id).toBeTruthy();
      instances.add(saved.expert_instance_id!);
    }
    expect(instances.size).toBe(3);
  } finally {
    disableAuditFileSink();
    await rm(memory, { recursive: true, force: true });
  }
});
