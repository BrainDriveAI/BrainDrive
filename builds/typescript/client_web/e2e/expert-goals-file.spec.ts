import { readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "@playwright/test";

import { loginAsLocalUser } from "./helpers";

test("uses Your Goals for fresh and legacy pages and exposes duplicate files", async ({ page, isMobile }) => {
  test.skip(process.env.BRAINDRIVE_E2E_ISOLATED !== "1", "Requires disposable local Memory.");
  test.setTimeout(60_000);
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
  const expertName = "Desk Plant Diary";
  const work = page.getByRole("region", { name: "Goals, Plan and Journal", exact: true });
  const document = page.getByRole("article", { name: "Document content" });

  async function openNavigation() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  }

  async function openFiles() {
    await openNavigation();
    await page.getByRole("navigation", { name: "Page navigation" })
      .getByRole("button", { name: "Your Files", exact: true }).click();
  }

  async function reopenFiles() {
    await page.reload();
    await openNavigation();
    await page.getByRole("button", { name: expertName, exact: true }).click();
    await openFiles();
  }

  await loginAsLocalUser(page);
  await openNavigation();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Enter a draft", exact: true }).click();
  const draft = page.getByRole("region", { name: "Enter an Expert draft" });
  await draft.getByRole("textbox", { name: "Expert name" }).fill(expertName);
  await draft.getByRole("textbox", { name: "What it helps with" }).fill("Keep track of desk plant care.");
  await draft.getByRole("textbox", { name: "Instructions", exact: true }).fill("Record observations the owner reports.");
  await draft.getByRole("button", { name: "Review draft", exact: true }).click();
  const creationResponse = page.waitForResponse((response) =>
    /\/api\/experts\/pages\/[^/]+\/create$/u.test(new URL(response.url()).pathname));
  await draft.getByRole("button", { name: "Save Expert", exact: true }).click();
  const creation = await creationResponse;
  expect(creation.ok()).toBe(true);
  const pageId = new URL(creation.url()).pathname.split("/").at(-2)!;
  const folder = path.join(process.env.PAA_MEMORY_ROOT!, "documents", pageId);
  const goals = path.join(folder, "goals.md");
  const legacy = path.join(folder, "spec.md");

  await openFiles();
  await work.getByRole("button", { name: "Your Goals", exact: true }).click();
  await expect(document).toContainText("Your Goals");
  await expect(readFile(goals, "utf8")).resolves.toContain("# Your Goals");
  await expect(readFile(legacy)).rejects.toHaveProperty("code", "ENOENT");

  await rename(goals, legacy);
  await writeFile(legacy, "# Your Goals\n\nCheck the desk fern on Friday.\n");
  await reopenFiles();
  await work.getByRole("button", { name: "Your Goals", exact: true }).click();
  await expect(document).toContainText("Check the desk fern on Friday.");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const revised = "# Your Goals\n\nCheck the desk fern on Monday.";
  await page.getByRole("textbox", { name: "Document content" }).fill(revised);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(document).toContainText("Check the desk fern on Monday.");
  await expect(readFile(legacy, "utf8")).resolves.toBe(revised);
  await expect(readFile(goals)).rejects.toHaveProperty("code", "ENOENT");

  await reopenFiles();
  await work.getByRole("button", { name: "Your Goals", exact: true }).click();
  await expect(document).toContainText("Check the desk fern on Monday.");
  await writeFile(goals, "# Your Goals\n\nCheck the cactus in the afternoon.\n");
  await reopenFiles();
  await expect(work.getByRole("alert")).toContainText("This page has both goals.md and spec.md.");
  await work.getByRole("button", { name: "goals.md", exact: true }).click();
  await expect(document).toContainText("Check the cactus in the afternoon.");
  await openFiles();
  await work.getByRole("button", { name: "spec.md", exact: true }).click();
  await expect(document).toContainText("Check the desk fern on Monday.");
});
