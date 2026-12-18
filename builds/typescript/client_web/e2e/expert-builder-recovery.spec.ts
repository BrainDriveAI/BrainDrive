import { expect, test } from "@playwright/test";

import { loginAsLocalUser } from "./helpers";

test("recovers a first Expert builder request in place after reopening the draft", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
  const login = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/auth/login");
  await loginAsLocalUser(page);
  const { access_token } = await (await login).json();
  const headers = { authorization: `Bearer ${access_token}` };
  const settingsResponse = await page.request.get("/api/settings", { headers });
  expect(settingsResponse.ok()).toBe(true);
  const initialSettings = await settingsResponse.json();
  const activeOllama = initialSettings.provider_profiles.find(({ id }: { id: string }) =>
    id === initialSettings.active_provider_profile);
  expect(activeOllama).toMatchObject({ id: "ollama", base_url: expect.any(String) });
  const unknownModel = "builder-recovery-no-context";
  const model = await page.request.put("/api/settings", { headers, data: { default_model: unknownModel } });
  expect(model.ok()).toBe(true);
  const original = "Help me turn workshop notes into a short plan.";
  const creator = page.getByRole("region", { name: "Create an Expert", exact: true });
  const message = creator.getByText(/could not determine a safe context size/u);
  const retry = creator.getByRole("button", { name: "Try Again", exact: true });
  const settings = creator.getByRole("button", { name: "Open AI Models", exact: true });
  const turns: Array<{ content: string; retry_failure_id?: string; metadata?: { expert_creation?: { stage: string; action: string } } }> = [];
  page.on("request", (request) => {
    if (new URL(request.url()).pathname === "/api/message" && request.method() === "POST") turns.push(request.postDataJSON());
  });

  async function openNavigation() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  }

  async function expectRecovery() {
    await expect(message).toBeInViewport({ ratio: 1 });
    await expect(message).toBeFocused();
    await expect(retry).toBeInViewport({ ratio: 1 });
    await expect(settings).toBeInViewport({ ratio: 1 });
    await expect(creator.getByRole("button", { name: "Dismiss", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(creator.getByText(original, { exact: true })).toBeVisible();
    await expect(creator.getByRole("textbox", { name: "Your answer" })).toHaveCount(0);
  }

  try {
    await openNavigation();
    const drafts = page.getByRole("group", { name: "Drafts" }).getByRole("button", { name: "Draft page", exact: true });
    const draft = drafts.nth(await drafts.count());
    await page.getByRole("button", { name: "New page", exact: true }).click();
    await page.getByRole("button", { name: "Create an Expert", exact: true }).click();
    await creator.getByRole("textbox", { name: "What should this Expert help you do?" }).fill(original);
    const failedResponse = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/message");
    await creator.getByRole("button", { name: "Continue with BrainDrive" }).click();
    const failureResponse = await failedResponse;
    const conversationId = failureResponse.headers()["x-conversation-id"];
    expect(conversationId).toBeTruthy();
    const failureStream = await failureResponse.text();
    expect(failureStream).toContain('"code":"context_limit_unknown"');
    const failureId = JSON.parse(failureStream.match(/^event: error\ndata: (.+)$/mu)![1]!).failure.id;
    await expectRecovery();

    await page.reload();
    await expect(page.getByLabel("Current place")).toHaveText("Your Agent");
    await openNavigation();
    await draft.click();
    await expectRecovery();
    expect(turns).toHaveLength(1);

    await settings.click();
    const input = page.getByRole("textbox", { name: "Context window (tokens)", exact: true });
    await input.fill("32768");
    const saved = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/settings" && response.request().method() === "PUT");
    await page.getByRole("button", { name: "Save context window", exact: true }).click();
    expect((await saved).ok()).toBe(true);
    await page.getByRole("button", { name: "Close settings", exact: true }).click();

    await retry.click();
    await expect(creator.getByText("What should each plan include?", { exact: true })).toBeVisible();
    await expect(creator.getByRole("textbox", { name: "Your answer" })).toBeVisible();
    await expect(message).toHaveCount(0);
    expect(turns).toHaveLength(2);
    expect(turns[1]).toMatchObject({
      content: original, retry_failure_id: failureId, metadata: { expert_creation: { stage: "describe", action: "continue" } },
    });
    const history = await page.request.get(`/api/conversations/${conversationId}`, { headers });
    expect(history.ok()).toBe(true);
    const { messages } = (await history.json()) as { messages: { role: string; content: string }[] };
    expect(messages.filter(({ role }) => role === "user").map(({ content }) => content)).toEqual([original]);
  } finally {
    await page.request.put("/api/settings", {
      headers,
      data: { ollama_context_window: {
        provider_profile: activeOllama.id, base_url: activeOllama.base_url, model: unknownModel, tokens: null,
      } },
    });
    await page.request.put("/api/settings", { headers, data: { default_model: initialSettings.default_model } });
  }
});
