import { expect, test } from "@playwright/test";

import { loginAsLocalUser, visibleComposer } from "./helpers";

test("opens all five included Experts on first sign-in", async ({ page, isMobile }) => {
  let chatRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/message")) chatRequests += 1;
  });
  await loginAsLocalUser(page);
  async function openNavigation() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  }
  async function visit(destination: "Your Files" | "Settings") {
    await openNavigation();
    await page.getByRole("navigation", { name: "Page navigation" }).getByRole("button", { name: destination, exact: true }).click();
  }
  for (const [name, welcome] of [
    ["Finance", "Let's get your finances organized"],
    ["Fitness", "Let's build a plan for your health"],
    ["Career", "Let's map out your career"],
    ["Relationships", "Let's invest in the people who matter"],
    ["Start a Business", "Let's find a business idea worth testing"],
  ]) {
    await openNavigation();
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page.getByLabel("Current place")).toHaveText(name);
    await expect(page.getByRole("heading", { name: welcome, exact: true })).toBeVisible();
    if (name === "Finance") {
      await expect(page.getByText("What would you most like your money to make possible right now?", { exact: true })).toBeVisible();
      await expect(page.getByRole("button", { name: "Let's get started", exact: true })).toHaveCount(0);
    }
    await visit("Your Files");
    const shortcuts = page.getByRole("region", { name: "Goals, Plan and Journal" });
    for (const document of ["Your Goals", "Your Plan", "Your Journal"]) {
      await expect(shortcuts.getByRole("button", { name: document, exact: true })).toBeVisible();
    }
    await visit("Settings");
    await expect(page.getByRole("region", { name: "About this Expert" }).getByText("Included with BrainDrive", { exact: true })).toBeVisible();
    await openNavigation();
    await page.getByRole("button", { name: "Home", exact: true }).click();
  }
  expect(chatRequests).toBe(0);
});

test("starts the Create interview from the first typed request", async ({ page, isMobile }) => {
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create an Expert", exact: true })).toBeVisible();
  const request = "Help me turn workshop notes into a short plan.";
  await visibleComposer(page).fill(request);
  await visibleComposer(page).press("Enter");
  const intro = page.getByRole("region", { name: "Create an Expert", exact: true });
  await expect(intro).toContainText("Got it. Here's what an Expert can do today:");
  await expect(intro.getByText("What would you like it to help with?")).toHaveCount(0);
  await expect(page.getByText("What should each plan include?", { exact: true })).toBeVisible();
  const transcriptEntries = page.locator("main article, main section[aria-label='Create an Expert']");
  await expect(transcriptEntries).toHaveText([
    request,
    /Got it\. Here's what an Expert can do today:/u,
    "What should each plan include?",
  ]);
});

test("round-trips an Expert and approves a restore using a local model fixture", async ({ page, isMobile }, testInfo) => {
  const browser = testInfo.project.name.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  const expertName = `Planning Fixture ${browser} Run ${testInfo.retry + 1}`;
  const installedName = `${expertName} 2`;
  await loginAsLocalUser(page);
  async function openNavigation() {
    if (isMobile) {
      await page.getByRole("button", { name: "Open navigation menu" }).click();
    }
  }
  async function openPage(fromExpert = false) {
    if (fromExpert) {
      await openNavigation();
      await page.getByRole("button", { name: "Home", exact: true }).click();
    }
    await openNavigation();
    await page.getByRole("button", { name: "New page", exact: true }).click();
  }
  async function visit(destination: "Your Files" | "Settings") {
    await openNavigation();
    await page.getByRole("navigation", { name: "Page navigation" })
      .getByRole("button", { name: destination, exact: true }).click();
  }

  await openPage();
  await page.getByRole("button", { name: "Create an Expert", exact: true }).click();
  const intro = page.getByRole("region", { name: "Create an Expert", exact: true });
  await expect(intro.getByRole("heading", { name: "Create an Expert", exact: true })).toBeFocused();
  await expect(intro.getByText("What would you like it to help with?", { exact: true })).toBeVisible();
  await visibleComposer(page).fill("Help me turn workshop notes into a short plan.");
  await visibleComposer(page).press("Enter");
  await expect(page.getByText("What should each plan include?", { exact: true })).toBeVisible();
  const transcriptEntries = page.locator("main article, main section[aria-label='Create an Expert']");
  await expect(transcriptEntries).toHaveText([
    /Let's create your Expert/u,
    "Help me turn workshop notes into a short plan.",
    "What should each plan include?",
  ]);
  await visibleComposer(page).fill(`Write it now. Name it ${expertName} and give me a single next step.`);
  await visibleComposer(page).press("Enter");
  const draftReview = page.getByRole("region", { name: "Review Expert draft" });
  await expect(draftReview.getByRole("region", { name: "Expert draft" })).toContainText(expertName);
  await expect(page.getByLabel("Current place")).toHaveText("New page");
  await draftReview.getByRole("button", { name: "Save Expert", exact: true }).click();
  await expect(page.getByLabel("Current place")).toContainText(expertName);

  await visit("Your Files");
  await expect(page.getByRole("region", { name: "Goals, Plan and Journal" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Your work" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Your Goals/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Your Plan/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Your Journal/ })).toBeVisible();

  await page.getByRole("button", { name: "New file", exact: true }).click();
  await page.getByLabel("File name", { exact: true }).fill("Workshop notes");
  await page.getByLabel("Paste or type your text").fill("A reliable checkpoint.");
  await page.getByRole("button", { name: "Save file", exact: true }).click();
  await page.getByRole("button", { name: "Workshop Notes", exact: true }).click();
  await expect(page.getByRole("article", { name: "Document content" })).toHaveText("A reliable checkpoint.");
  await page.getByRole("button", { name: "Put inside the Expert", exact: true }).click();
  await expect(page.getByRole("alertdialog", { name: "Put this file inside the Expert?" })).toContainText("A reliable checkpoint.");
  await page.getByRole("button", { name: "Put inside", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "A copy is now inside this Expert" })).toBeVisible();
  await page.getByRole("button", { name: "Delete file", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Delete this file?" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("article", { name: "Document content" })).toHaveText("A reliable checkpoint.");

  await visit("Settings");
  await expect(page.getByRole("region", { name: "About this Expert" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Instructions", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Workshop notes", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Share this Expert" }).click();
  const share = page.getByRole("region", { name: "From BrainDrive: share this Expert" });
  await expect(share.getByText("BrainDrive pages, Your Memory and BrainDrive's tools don't travel with this Expert.", { exact: true })).toBeVisible();
  await expect(page.locator("main summary").filter({ hasText: /^plugin.json$/ })).toBeVisible();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save as a plugin" }).click();
  const download = await downloadEvent;
  const artifact = await download.path();

  await openPage(true);
  await visit("Settings");
  await expect(page.getByText("This page has no Expert yet.")).toBeVisible();
  await page.getByRole("button", { name: "Install an Expert" }).click();
  await page.getByRole("button", { name: "Install from somewhere else", exact: true }).click();
  await page.getByLabel("I understand. Install at my own risk.").check();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a plugin file", exact: true }).click();
  await (await chooser).setFiles(artifact);
  await expect(page.getByRole("heading", { name: `Review ${installedName}` })).toBeVisible();
  await page.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.getByLabel("Current place")).toContainText(installedName);
  await expect(page.getByRole("heading", { name: "What would you like to work on?", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Let's get started", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: /Your Expert is installed/i })).toHaveCount(0);

  await visit("Settings");
  await expect(page.getByRole("region", { name: "About this Expert" })
    .getByText("Installed from a plugin file", { exact: true })).toBeVisible();

  await visit("Your Files");
  const planFile = page.getByRole("button", { name: "Your Plan", exact: true });
  const planPath = await planFile.getAttribute("title");
  expect(planPath).toMatch(/^documents\/[0-9a-f-]+\/plan\.md$/u);
  await planFile.click();
  await expect(page.getByRole("article", { name: "Document content" })).toHaveText("Your Plan");
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const editor = page.getByRole("textbox", { name: "Document content" });
  await editor.press("ControlOrMeta+End");
  await editor.press("Enter");
  await editor.pressSequentially("Temporary test plan.");
  await expect(editor).toHaveValue(/Temporary test plan\./);
  await page.getByRole("button", { name: "Save", exact: true }).click();
  await expect(page.getByLabel("Document content")).toContainText("Temporary test plan.");
  await expect(page.getByRole("button", { name: "Earlier versions", exact: true })).toHaveCount(0);

  await page.getByRole("button", { name: "Back to Your Files" }).click();
  await expect(page.getByRole("region", { name: "Goals, Plan and Journal" })).toBeVisible();
  await page.getByRole("button", { name: "Back to Your Expert" }).click();
  const composer = visibleComposer(page);
  await composer.fill(`Change the temporary plan in ${planPath} because Wednesday works better.`);
  await composer.press("Enter");
  const notice = page.getByRole("region", { name: "Saved page change" });
  await expect(notice).toContainText("From BrainDrive");
  await expect(notice).toContainText("Your Plan: Moved the next step to Wednesday");
  await expect(page.getByText("Wednesday is the next step.", { exact: true })).toBeVisible();
  await expect(page.getByRole("region", { name: "Review tool action" })).toHaveCount(0);
  await visit("Your Files");
  await page.getByRole("button", { name: "Your Journal", exact: true }).click();
  await expect(page.getByLabel("Document content")).toContainText("Wednesday works better");
  await page.getByRole("button", { name: "Back to Your Files" }).click();
  await page.getByRole("button", { name: "Back to Your Expert" }).click();
  await expect(notice).toContainText("Moved the next step to Wednesday");
  await composer.fill(`Restore the previous saved version of ${planPath}.`);
  await composer.press("Enter");
  const review = page.getByRole("region", { name: "Review tool action" });
  await expect(review).toContainText(`Restore ${planPath} to saved version`);
  await review.getByRole("button", { name: "Approve", exact: true }).click();
  await expect(page.getByText("Restored the previous saved version of plan.md.")).toBeVisible();
  await visit("Your Files");
  await page.getByRole("button", { name: /Your Plan/ }).click();
  await expect(page.getByLabel("Document content")).toContainText("Temporary test plan.");
});
