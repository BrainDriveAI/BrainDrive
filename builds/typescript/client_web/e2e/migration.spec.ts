import { expect, test } from "@playwright/test";

import { loginAsLocalUser } from "./helpers";

test("confirms replacement and recovers newer Career files after signing in again", async ({ page, isMobile }, testInfo) => {
  test.setTimeout(60_000);
  const document = page.getByRole("article", { name: "Document content" });
  const priorRevision = "Original workshop agenda.";
  const newerRevision = "Updated workshop agenda with the revised arrival time.";
  const addedNote = "Pack the blue folder on Saturday.";
  let imports = 0;
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/migration/import" && request.method() === "POST") imports += 1;
  });

  async function openNavigation() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  }

  async function openCareerFiles() {
    await openNavigation();
    await page.getByRole("button", { name: "Career", exact: true }).click();
    await openNavigation();
    await page.getByRole("navigation", { name: "Page navigation" }).getByRole("button", { name: "Your Files" }).click();
  }

  async function createNote(name: string, content: string) {
    await page.getByRole("button", { name: "New file", exact: true }).click();
    await page.getByLabel("File name", { exact: true }).fill(name);
    await page.getByLabel("Paste or type your text").fill(content);
    await page.getByRole("button", { name: "Save file", exact: true }).click();
  }

  async function openMigrate() {
    await openNavigation();
    await page.getByRole("button", { name: "Open profile menu", exact: true }).click();
    await page.getByRole("button", { name: "BrainDrive Settings", exact: true }).click();
    await page.getByRole("button", { name: "Migrate", exact: true }).click();
  }

  async function download(name: string, fileName: string) {
    const event = page.waitForEvent("download");
    await page.getByRole("button", { name, exact: true }).click();
    const archive = await event;
    const path = testInfo.outputPath(fileName);
    await archive.saveAs(path);
    return path;
  }

  async function reviewImport(path: string) {
    const file = page.getByLabel("Choose file", { exact: true }).filter({ visible: true });
    await file.setInputFiles(path);
    await page.getByRole("button", { name: "Import", exact: true }).click();
    const review = page.getByRole("alertdialog", { name: "Replace your current Memory?" });
    await expect(review).toContainText("work added since the export");
    await expect(review.getByRole("button", { name: "Cancel", exact: true })).toBeFocused();
    return review;
  }

  async function confirmImport() {
    const completion = page.waitForEvent("dialog").then(async (dialog) => {
      const message = dialog.message();
      await dialog.accept();
      return message;
    });
    await page.getByRole("button", { name: "Replace Memory", exact: true }).click();
    expect(await completion).toContain("Sign in again");
    await expect(page.locator("#identifier")).toBeVisible();
    await loginAsLocalUser(page);
  }

  await loginAsLocalUser(page);
  await openCareerFiles();
  await createNote("Workshop agenda", priorRevision);
  await openMigrate();
  await expect(page.getByRole("button", { name: "Download recovery copy" })).toHaveCount(0);
  const earlierArchive = await download("Download", "earlier-export.tar.gz");
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.getByRole("button", { name: "Workshop Agenda", exact: true }).click();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Document content" }).fill(newerRevision);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(document).toHaveText(newerRevision);
  await page.getByRole("button", { name: "Back to Your Files" }).click();
  await createNote("Saturday Prep", addedNote);

  await openMigrate();
  const review = await reviewImport(earlierArchive);
  await review.getByRole("button", { name: "Cancel", exact: true }).click();
  expect(imports).toBe(0);
  await page.getByRole("button", { name: "Close settings" }).click();
  await page.getByRole("button", { name: "Saturday Prep", exact: true }).click();
  await expect(document).toHaveText(addedNote);

  await openMigrate();
  await reviewImport(earlierArchive);
  await confirmImport();
  await openCareerFiles();
  await expect(page.getByRole("button", { name: "Saturday Prep", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Workshop Agenda", exact: true }).click();
  await expect(document).toHaveText(priorRevision);

  await openMigrate();
  const recoveryArchive = await download("Download recovery copy", "recovery.tar.gz");
  await reviewImport(recoveryArchive);
  await confirmImport();
  await openCareerFiles();
  await page.getByRole("button", { name: "Workshop Agenda", exact: true }).click();
  await expect(document).toHaveText(newerRevision);
  await page.getByRole("button", { name: "Back to Your Files" }).click();
  await page.getByRole("button", { name: "Saturday Prep", exact: true }).click();
  await expect(document).toHaveText(addedNote);
  expect(imports).toBe(2);
});
