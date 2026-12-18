import { expect, test } from "@playwright/test";

import { loginAsLocalUser } from "./helpers";

test("wraps both Your Agent previews without horizontal scrolling", async ({ page, isMobile }) => {
  const longPath = "documents/" + "longfilename".repeat(40) + ".md";
  const body = [
    "  Keep the original indentation and line breaks.",
    "",
    "Read the relevant files before answering. ".repeat(12).trimEnd(),
    longPath,
    ...Array.from({ length: 24 }, (_, index) => "- Instruction " + (index + 1)),
  ].join("\n");
  const managedContent = "# Managed instructions\n" + body;
  const pagesIndex = "# Pages index\n" + body;

  await page.route("**/api/agent", (route) => route.fulfill({
    json: { managed_content: managedContent, pages_index: pagesIndex },
  }));
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "Open profile menu", exact: true }).click();
  await page.getByRole("button", { name: "BrainDrive Settings", exact: true }).click();
  await page.getByRole("button", { name: "Your Agent", exact: true }).click();
  await page.getByRole("button", { name: /Managed Default/ }).click();
  await page.getByText("Advanced", { exact: true }).filter({ visible: true }).click();
  await page.getByText("me/pages.md", { exact: true }).filter({ visible: true }).click();

  for (const [heading, content] of [["Managed instructions", managedContent], ["Pages index", pagesIndex]]) {
    const preview = page.locator("pre").filter({ hasText: heading, visible: true });
    await expect(preview).toBeVisible();
    expect(await preview.locator("code").textContent()).toBe(content);
    const { horizontal, vertical } = await preview.evaluate((element) => ({
      horizontal: element.scrollWidth - element.clientWidth,
      vertical: element.scrollHeight - element.clientHeight,
    }));
    expect.soft(horizontal, heading).toBe(0);
    expect(vertical, heading).toBeGreaterThan(0);
  }
});
