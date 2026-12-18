import { expect, test } from "@playwright/test";

import { loginAsLocalUser, visibleComposer } from "./helpers";

test("keeps each Pot Check response on three lines in live chat and after reopening", async ({ page, isMobile }, testInfo) => {
  test.setTimeout(60_000);
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
  const expertName = `Balcony Pot Care ${testInfo.retry + 1}`;
  const checks = [
    { prompt: "Pot Check: parsley dry, chives damp.", lines: ["Balcony check.", "Parsley: WATER.", "Chives: WAIT."] },
    { prompt: "Pot Check: parsley damp, chives dry.", lines: ["Balcony check.", "Parsley: WAIT.", "Chives: WATER."] },
  ];

  async function openNavigation() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  }

  async function reopenExpert() {
    await page.reload();
    await expect(page.getByLabel("Current place")).toHaveText("Your Agent");
    await openNavigation();
    await page.getByRole("button", { name: expertName, exact: true }).click();
    await expect(page.getByLabel("Current place")).toHaveText(expertName);
  }

  async function expectLines(lines: string[]) {
    const paragraph = page.locator("article p").filter({ hasText: lines[1] });
    await expect(paragraph).toBeVisible();
    await expect(paragraph.locator("br")).toHaveCount(2);
    expect(await paragraph.innerText()).toBe(lines.join("\n"));
    await expect.poll(() => paragraph.evaluate((element) => {
      const rowTops = Array.from(element.childNodes).flatMap((node) => {
        const first = node.textContent?.search(/\S/u) ?? -1;
        if (node.nodeType !== Node.TEXT_NODE || first < 0) return [];
        const range = document.createRange();
        range.setStart(node, first);
        range.setEnd(node, first + 1);
        return [range.getBoundingClientRect().top];
      });
      return rowTops.length === 3 && rowTops[0]! < rowTops[1]! && rowTops[1]! < rowTops[2]!;
    })).toBe(true);
  }

  await loginAsLocalUser(page);
  await openNavigation();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Enter a draft", exact: true }).click();
  const draft = page.getByRole("region", { name: "Enter an Expert draft" });
  await draft.getByRole("textbox", { name: "Expert name" }).fill(expertName);
  await draft.getByRole("textbox", { name: "What it helps with" }).fill("Help care for two potted herbs.");
  await draft.getByRole("textbox", { name: "Instructions", exact: true }).fill("Use the owner's soil readings to suggest the next action for each pot.");
  await draft.getByRole("button", { name: "Review draft", exact: true }).click();
  await expect(draft.getByText("This Expert can work from its instructions alone. After saving, you can add a skill in Page Settings.", { exact: true })).toBeVisible();
  await draft.getByRole("button", { name: "Save Expert", exact: true }).click();
  await page.getByRole("button", { name: "Open Expert Settings", exact: true }).click();
  await page.getByRole("button", { name: "Add skill", exact: true }).click();
  await page.getByRole("textbox", { name: "Skill name", exact: true }).fill("Pot Check");
  await page.getByRole("textbox", { name: "Description", exact: true }).fill("Summarize a soil check for parsley and chives.");
  await page.getByRole("textbox", { name: "Skill instructions", exact: true })
    .fill("Write exactly three short lines. Start with Balcony check. Then write one action per plant. Use WATER for dry soil and WAIT for damp soil.");
  await page.getByRole("button", { name: "Save skill", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Edit Pot check", exact: true })).toHaveValue(/Write exactly three short lines/u);

  await reopenExpert();
  for (const check of checks) {
    const composer = visibleComposer(page);
    await composer.fill(check.prompt);
    await composer.press("Enter");
    await expectLines(check.lines);
    await expect(composer).toBeEnabled();
  }

  const transcript = page.waitForResponse((response) =>
    /^\/api\/conversations\/[^/]+$/u.test(new URL(response.url()).pathname) && response.request().method() === "GET");
  await reopenExpert();
  const history = await (await transcript).json() as { messages: { role: string; content: string }[] };
  expect(history.messages.filter(({ role }) => role === "assistant").map(({ content }) => content))
    .toEqual(checks.map(({ lines }) => lines.join("\n")));
  for (const { lines } of checks) await expectLines(lines);

  const composer = visibleComposer(page);
  await composer.fill("Show a plant care formatting example.");
  await composer.press("Enter");
  const paragraph = page.locator("p").filter({ hasText: "Check the soil near the roots before deciding" });
  const sample = page.locator("article").filter({ has: paragraph });
  const prose = sample.locator("p").filter({ hasText: "Check the soil near the roots before deciding" });
  await expect(sample.getByRole("table")).toBeVisible();
  await expect(sample.getByRole("listitem")).toHaveCount(2);
  await expect(sample.locator("pre code")).toHaveJSProperty("textContent", "dry\ndamp\n");
  await expect(prose.locator("br")).toHaveCount(0);
  await expect.poll(() => prose.evaluate((element) => {
    const range = document.createRange();
    range.selectNodeContents(element);
    return range.getClientRects().length;
  })).toBeGreaterThan(1);
});
