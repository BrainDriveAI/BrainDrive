import { expect, test, type Response } from "@playwright/test";

import { loginAsLocalUser, visibleComposer } from "./helpers";

const weekOne = "# Week One\n\n- Check the soil before watering.\n- Move the chives into morning light.";
const makeAndSave = "Make my first week care checklist and save it as a file called Week One in Your Files.";

test("keeps a named Expert reply as private page work", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
  const expertName = "Balcony Care Checklist";
  const readFileResponse = (response: Response) =>
    new URL(response.url()).pathname.endsWith("/file-content")
    && new URL(response.url()).searchParams.get("path")?.endsWith("/added/week-one.md") === true;
  const fileWrites: string[] = [];
  let chatRequests = 0;
  page.on("request", (request) => {
    const route = new URL(request.url()).pathname;
    if (request.method() === "POST" && route.endsWith("/work-file")) fileWrites.push(request.postDataJSON().name);
    if (request.method() === "POST" && route === "/api/message") chatRequests++;
  });

  async function nav() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
    return page.getByRole("navigation", { name: "Page navigation" });
  }
  async function send(text: string) {
    const composer = visibleComposer(page);
    await composer.fill(text);
    await composer.press("Enter");
  }

  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Enter a draft", exact: true }).click();
  const manual = page.getByRole("region", { name: "Enter an Expert draft" });
  await manual.getByRole("textbox", { name: "Expert name" }).fill(expertName);
  await manual.getByRole("textbox", { name: "What it helps with" }).fill("Help care for two balcony herbs.");
  await manual.getByRole("textbox", { name: "Instructions", exact: true }).fill("Use what the owner reports to make a short checklist.");
  await manual.getByRole("button", { name: "Review draft", exact: true }).click();
  const creationResponse = page.waitForResponse((response) =>
    /\/api\/experts\/pages\/[^/]+\/create$/u.test(new URL(response.url()).pathname));
  await manual.getByRole("button", { name: "Save Expert", exact: true }).click();
  const creation = await creationResponse;
  expect(creation.ok()).toBe(true);
  const gateway = new URL(creation.url());
  const pageId = gateway.pathname.split("/").at(-2)!;
  const authorization = await creation.request().headerValue("authorization");
  const headers = authorization ? { authorization } : {};

  async function snapshot() {
    const files = await Promise.all(["goals.md", "plan.md", "journal.md"].map(async (name) => {
      const url = new URL(`/api/projects/${pageId}/file-content`, gateway);
      url.searchParams.set("path", `documents/${pageId}/${name}`);
      const response = await page.request.get(url.href, { headers });
      expect([200, 404]).toContain(response.status());
      return response.ok() ? (await response.json()).content : null;
    }));
    const exportReview = await page.request.post(new URL(`/api/experts/pages/${pageId}/export-review`, gateway).href, { headers, data: {} });
    expect(exportReview.ok()).toBe(true);
    return { files, packageFiles: (await exportReview.json()).files };
  }
  const before = await snapshot();

  await send(makeAndSave);
  const dialog = page.getByRole("dialog", { name: "Save to Your Files" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText(expertName, { exact: false })).toBeVisible();
  await expect(dialog.getByRole("textbox", { name: "File name" })).toHaveValue("Week One");
  await expect(dialog.getByRole("textbox", { name: "File contents" })).toHaveValue(weekOne);
  expect(fileWrites).toEqual([]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(dialog).toHaveCount(0);

  await (await nav()).getByRole("button", { name: "Your Files", exact: true }).click();
  const work = page.getByRole("region", { name: "Your work", exact: true });
  await expect(work.getByText(/No outputs saved yet/u)).toBeVisible();
  await (await nav()).getByRole("button", { name: "Your Expert", exact: true }).click();
  const reply = page.locator("article").filter({ has: page.getByRole("heading", { name: "Week One", exact: true }) });
  await reply.getByRole("button", { name: "Save to Your Files", exact: true }).click();
  await expect(dialog.getByRole("textbox", { name: "File name" })).toHaveValue("Week One");
  await expect(dialog.getByRole("textbox", { name: "File contents" })).toHaveValue(weekOne);
  const savedText = `${weekOne}\n\nSupplies budget: $25.`;
  await dialog.getByRole("textbox", { name: "File contents" }).fill(savedText);
  await dialog.getByRole("button", { name: "Save file" }).click();
  await expect(dialog.getByRole("status")).toHaveText("Week One saved to Your Files.");
  const fileResponse = page.waitForResponse(readFileResponse);
  await dialog.getByRole("button", { name: "Open", exact: true }).click();
  expect((await (await fileResponse).json()).content).toBe(savedText);
  await expect(page.getByRole("article", { name: "Document content" })).toContainText("Supplies budget: $25.");

  await (await nav()).getByRole("button", { name: "Your Expert", exact: true }).click();
  await send("Save this reply as a file called Week One in Your Files.");
  await expect(dialog.getByRole("textbox", { name: "File contents" })).toHaveValue(weekOne);
  expect(chatRequests).toBe(1);
  await dialog.getByRole("button", { name: "Save file" }).click();
  await expect(dialog.getByRole("alert")).toContainText("A file with this name already exists.");
  await expect(dialog.getByRole("textbox", { name: "File contents" })).toHaveValue(weekOne);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  expect(fileWrites).toEqual(["week-one.md", "week-one.md"]);
  expect(await snapshot()).toEqual(before);

  await page.reload();
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: expertName, exact: true }).click();
  await (await nav()).getByRole("button", { name: "Your Files", exact: true }).click();
  await expect(work.getByRole("button", { name: "Week One", exact: true })).toHaveCount(1);
  const reopened = page.waitForResponse(readFileResponse);
  await work.getByRole("button", { name: "Week One", exact: true }).click();
  expect((await (await reopened).json()).content).toBe(savedText);
});
