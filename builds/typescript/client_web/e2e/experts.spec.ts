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
  for (const [name, welcome, question] of [
    ["Finance", "Let's get your finances organized", "What would you most like your money to make possible right now?"],
    ["Fitness", "Let's build a plan for your health", "What would you like to change about how you move, eat, train, or feel?"],
    ["Career", "Let's map out your career", "What are you trying to change or decide about your work?"],
    ["Relationships", "Let's invest in the people who matter", "What would you like to change in a relationship or conversation?"],
    ["Start a Business", "Let's find a business idea worth testing", "What brought you here to explore starting a business?"],
  ]) {
    await openNavigation();
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page.getByLabel("Current place")).toHaveText(name);
    await expect(page.getByRole("heading", { name: welcome, exact: true })).toBeVisible();
    await expect(page.getByText(question, { exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Let's get started", exact: true })).toBeVisible();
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

for (const [name, questionText, answer, followUp] of [
  ["Finance", "What would you most like your money to make possible right now?",
    "I want to save enough to cover one month of rent.", "How much would one month of rent cost?"],
  ["Career", "What are you trying to change or decide about your work?",
    "I want to decide whether to change careers.", "What would you want a new direction to give you?"],
  ["Fitness", "What would you like to change about how you move, eat, train, or feel?",
    "I want to get back to walking regularly.", "What does walking look like for you right now?"],
  ["Relationships", "What would you like to change in a relationship or conversation?",
    "I want to reconnect with an old friend.", "What would reconnecting look like to you?"],
  ["Start a Business", "What brought you here to explore starting a business?",
    "I want to test whether people would pay for bike tune-ups.", "Who would be the first people you would ask?"],
]) test(`starts the ${name} interview from its authored question and the owner's answer`, async ({ page, isMobile }) => {
  const requests: unknown[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/message") {
      requests.push(request.postDataJSON());
    }
  });
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name, exact: true }).click();
  const question = page.getByText(questionText, { exact: true });
  const opener = page.getByRole("article", { name: "Expert opening question" });
  await expect(question).toHaveCount(0);
  const start = page.getByRole("button", { name: "Let's get started", exact: true });
  await start.click();
  const composer = visibleComposer(page);
  await expect(composer).toBeFocused();
  await expect(start).toHaveCount(0);
  await expect(question).toHaveCount(1);
  await expect(opener).toContainText(questionText);
  await expect(question).toBeInViewport();
  expect(requests).toHaveLength(0);

  await composer.fill(answer);
  await composer.press("Enter");
  const nextQuestion = page.getByText(followUp, { exact: true });
  await expect(nextQuestion).toBeVisible();
  await expect(opener).toHaveCount(1);
  expect(requests).toEqual([{
    content: answer,
    metadata: expect.objectContaining({
      expert_opening: true,
      project: expect.any(String),
      interface_context: expect.objectContaining({
        location: "page",
        screen: "conversation",
        page: expect.objectContaining({ name: expect.stringMatching(new RegExp(name, "i")) }),
      }),
    }),
  }]);

  await page.reload();
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name, exact: true }).click();
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  await expect(nextQuestion).toBeVisible();
  await expect(opener).toContainText(questionText);
  await expect(question).toHaveCount(1);
  await expect(start).toHaveCount(0);
});

test("backs out of a Settings file one level at a time and protects draft edits", async ({ page, isMobile }) => {
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "Finance", exact: true }).click();
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("navigation", { name: "Page navigation" }).getByRole("button", { name: "Settings", exact: true }).click();

  const settingsList = page.getByRole("region", { name: "What Finance comes with", exact: true });
  const instructions = settingsList.getByRole("button", { name: "Instructions", exact: true });
  const editor = page.getByRole("textbox", { name: "Edit Instructions", exact: true });
  const backToSettings = page.getByRole("button", { name: "Back to Page Settings", exact: true });
  await instructions.click();
  await expect(editor).toBeVisible();
  const original = await editor.inputValue();
  await backToSettings.click({ timeout: 10_000 });
  await expect(settingsList).toBeVisible();

  await instructions.click();
  await editor.fill(original + "\n\nTemporary unsaved text.");
  await backToSettings.click();
  const leave = page.getByRole("dialog", { name: "Keep your unsaved changes?" });
  await leave.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(editor).toHaveValue(original + "\n\nTemporary unsaved text.");
  await backToSettings.click();
  await leave.getByRole("button", { name: "Discard and continue", exact: true }).click();
  await expect(settingsList).toBeVisible();

  await instructions.click();
  await expect(editor).toHaveValue(original);
  await backToSettings.click();
  await page.getByRole("button", { name: "Back to Your Expert", exact: true }).click();
  await expect(page.getByLabel("Current place")).toHaveText("Finance");
  await expect(visibleComposer(page)).toBeVisible();
  await expect(page.getByRole("heading", { name: "Page Settings", exact: true })).toHaveCount(0);
});

test("restores the Expert chat reading position and keeps Finance open after context compaction", async ({ page, isMobile }) => {
  test.setTimeout(60_000);
  await loginAsLocalUser(page);
  const chat = page.locator(".overflow-y-auto.overscroll-contain");

  async function openNavigation() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  }
  async function openExpert(name: string, fromExpert = false) {
    if (fromExpert) {
      await openNavigation();
      await page.getByRole("button", { name: "Home", exact: true }).click();
      await expect(page.getByLabel("Current place")).toHaveText("Your Agent");
    }
    await openNavigation();
    await page.getByRole("button", { name, exact: true }).click();
    await expect(page.getByLabel("Current place")).toHaveText(name);
  }
  async function sendReadingExample(name: string) {
    await visibleComposer(page).fill(`Show the ${name} reading example.`);
    await visibleComposer(page).press("Enter");
    await expect(page.getByRole("heading", { name: `${name} reading item 26`, exact: true })).toBeVisible();
  }
  async function visitGoals() {
    await openNavigation();
    await page.getByRole("navigation", { name: "Page navigation" }).getByRole("button", { name: "Your Files", exact: true }).click();
    await page.getByRole("button", { name: "Your Goals", exact: true }).click();
    await expect(page.getByRole("article", { name: "Document content" })).toContainText("Your Goals");
    await page.getByRole("button", { name: "Back to Your Files", exact: true }).click();
    await page.getByRole("button", { name: "Back to Your Expert", exact: true }).click();
  }
  function expectPosition(top: number) {
    return expect.poll(() => chat.evaluate((element) => element.scrollTop)).toBe(top);
  }
  function expectLatest() {
    return expect.poll(() => chat.evaluate((element) => element.scrollHeight - element.clientHeight - element.scrollTop))
      .toBeLessThanOrEqual(2);
  }

  await openExpert("Finance");
  await sendReadingExample("Finance");
  await page.reload();
  await expect(page.getByLabel("Current place")).toHaveText("Your Agent");
  await openExpert("Finance");
  await expect(page.getByRole("heading", { name: "Finance reading item 26", exact: true })).toBeInViewport();
  await expectLatest();

  await chat.evaluate((element) => { element.scrollTop = 360; });
  await expectPosition(360);
  await visitGoals();
  await expectPosition(360);

  await openExpert("Career", true);
  await sendReadingExample("Career");
  await chat.evaluate((element) => { element.scrollTop = 660; });
  await expectPosition(660);
  await openExpert("Finance", true);
  await expectPosition(360);
  await openExpert("Career", true);
  await expectPosition(660);

  await openExpert("Finance", true);
  await expect(page.getByRole("heading", { name: "Finance reading item 26", exact: true })).toBeVisible();
  await chat.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await visitGoals();
  await expectLatest();

  let conversationId: string | undefined;
  async function sendFinanceDetail(turn: number) {
    const sent = page.waitForResponse((response) =>
      new URL(response.url()).pathname === "/api/message" && response.request().method() === "POST");
    const composer = visibleComposer(page);
    await composer.fill("Synthetic Finance detail " + turn + ". " + "worksheet note ".repeat(900));
    await composer.press("Enter");
    const response = await sent;
    const stream = await response.text();
    const id = response.headers()["x-conversation-id"];
    expect(id).toBeTruthy();
    conversationId ??= id;
    expect(id).toBe(conversationId);
    expect(stream).toContain("event: done");
    expect(stream).not.toContain("event: error");
    expect(response.headers()["x-context-window-warning"]).toBeUndefined();
    return stream.includes('"action":"summarized"');
  }

  let summarizedAt: number | undefined;
  for (let turn = 1; turn <= 9 && summarizedAt === undefined; turn++) {
    if (await sendFinanceDetail(turn)) summarizedAt = turn;
  }
  expect(summarizedAt).toBeDefined();
  const notice = chat.getByRole("status").filter({ hasText: "BrainDrive summarized earlier messages for this reply." });
  await expect(notice).toHaveCount(1);
  const noticePrompt = notice.locator("xpath=preceding-sibling::article[1]");
  await expect(noticePrompt).toContainText(`Synthetic Finance detail ${summarizedAt}.`);

  expect(await sendFinanceDetail(summarizedAt! + 1)).toBe(true);
  await expect(notice).toHaveCount(1);
  await expect(noticePrompt).toContainText(`Synthetic Finance detail ${summarizedAt}.`);
  await expect(notice).not.toBeInViewport();
  await expect(page.getByText(/Start a new conversation|current prompt budget/u)).toHaveCount(0);
  await expect(visibleComposer(page)).toBeEnabled();

  await page.reload();
  await openExpert("Finance");
  await expect(page.getByText(/Synthetic Finance detail 1\./u).first()).toBeAttached();
  await expect(visibleComposer(page)).toBeEnabled();
});

test("starts the Create interview from the first typed request", async ({ page, isMobile }) => {
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await expect(page.getByRole("button", { name: "Create an Expert", exact: true })).toBeVisible();
  const request = "Help me turn workshop notes into a short plan.";
  await page.emulateMedia({ reducedMotion: "reduce" });
  const pendingResponse = Promise.withResolvers<void>();
  await page.route("**/api/message", async (route) => {
    await pendingResponse.promise;
    await route.continue();
  }, { times: 1 });
  await visibleComposer(page).fill(request);
  await visibleComposer(page).press("Enter");
  const creator = page.getByRole("region", { name: "Create an Expert", exact: true });
  const waiting = creator.getByRole("status").filter({ hasText: "BrainDrive is preparing the next step" });
  try {
    const dots = waiting.locator('span[aria-hidden="true"]');
    await expect(dots).toHaveCSS("animation-name", "none");
    const steps = await dots.evaluate((element) => new Promise<string[]>((resolve) => {
      const sequence: string[] = [];
      const observer = new MutationObserver(collect);
      const deadline = window.setTimeout(finish, 5_000);
      function finish() {
        observer.disconnect();
        window.clearTimeout(deadline);
        resolve(sequence);
      }
      function collect() {
        const value = element.textContent ?? "";
        if ((sequence.length > 0 || value === ".") && sequence.at(-1) !== value) sequence.push(value);
        if (sequence.length === 6) finish();
      }
      observer.observe(element, { childList: true, characterData: true, subtree: true });
      collect();
    }));
    expect(steps).toEqual([".", "..", "...", "....", ".....", "."]);
  } finally {
    pendingResponse.resolve();
  }
  await expect(creator.getByText("What should each plan include?", { exact: true })).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(creator.getByRole("textbox", { name: "Your answer" })).toBeVisible();
  await creator.getByText("Previous answers", { exact: true }).click();
  await expect(creator.getByText(request, { exact: true })).toBeVisible();
  await creator.getByRole("textbox", { name: "Your answer" }).fill("Draft it now.");
  await creator.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(creator.getByText("Choose Draft Expert to review your plan.", { exact: true })).toBeVisible();
  await expect(creator.getByRole("button", { name: "Save Expert" })).toHaveCount(0);
  await expect(creator.getByRole("button", { name: "Draft Expert", exact: true })).toBeEnabled();
});

test("keeps unfinished Create an Expert interviews on their own pages", async ({ page, isMobile }) => {
  const workshop = "Help me turn workshop notes into a short plan.";
  const previousReply = "What should each plan include?";
  const newPage = page.getByRole("button", { name: "New page", exact: true });
  const create = page.getByRole("button", { name: "Create an Expert", exact: true });
  const creator = page.getByRole("region", { name: "Create an Expert", exact: true });
  const purpose = creator.getByRole("textbox", { name: "What should this Expert help you do?" });

  async function openNavigation() {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  }
  async function openHome() {
    await openNavigation();
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect(page.getByLabel("Current place")).toHaveText("Your Agent");
  }

  await loginAsLocalUser(page);
  await openNavigation();
  const drafts = page.getByRole("group", { name: "Drafts" }).getByRole("button", { name: "Draft page", exact: true });
  const firstDraft = drafts.nth(await drafts.count());
  await newPage.click();
  await create.click();
  await purpose.fill(workshop);
  await creator.getByRole("button", { name: "Continue with BrainDrive" }).click();
  await expect(creator.getByText(previousReply, { exact: true })).toBeVisible();
  await creator.getByRole("textbox", { name: "Your answer" }).fill("Never submitted");
  await openHome();
  await openNavigation();
  await page.getByRole("button", { name: "Fitness", exact: true }).click();
  await expect(page.getByLabel("Current place")).toHaveText("Fitness");
  await openHome();
  await openNavigation();
  await newPage.click();
  await create.click();
  await expect(purpose).toHaveValue("");
  await expect(creator.getByText(previousReply, { exact: true })).toHaveCount(0);
  await expect(creator.getByText("Previous answers", { exact: true })).toHaveCount(0);
  await expect(creator.getByRole("button", { name: "Draft Expert", exact: true })).toHaveCount(0);
  await purpose.fill("Help me organize inventory photos.");
  await creator.getByRole("button", { name: "Continue with BrainDrive" }).click();
  await expect(creator.getByText("How would you like to group the photos?", { exact: true })).toBeVisible();

  await openHome();
  await openNavigation();
  await firstDraft.click();
  await expect(creator.getByText(previousReply, { exact: true })).toBeVisible();
  await creator.getByText("Previous answers", { exact: true }).click();
  await expect(creator.getByText(workshop, { exact: true })).toBeVisible();
});

test("saves a manually entered Expert with the owner's instructions", async ({ page, isMobile }, testInfo) => {
  let modelRequests = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname.endsWith("/message")) modelRequests += 1;
  });
  const name = `Written Draft ${testInfo.project.name} ${testInfo.retry + 1}`;
  const instructions = "List each decision before suggesting a single next step.";
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Enter a draft" }).click();
  const form = page.getByRole("region", { name: "Enter an Expert draft" });
  await expect(form.getByRole("heading")).toBeFocused();
  await expect(form.getByRole("button", { name: "Review draft", exact: true })).toBeDisabled();
  await form.getByRole("textbox", { name: "Expert name" }).fill(name);
  await form.getByRole("textbox", { name: "What it helps with" }).fill("Turn workshop decisions into next steps.");
  await form.getByRole("textbox", { name: "Instructions", exact: true }).fill(instructions);
  await form.getByRole("textbox", { name: "First question" }).fill("What decision should we start with?");
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("navigation", { name: "Page navigation" }).getByRole("button", { name: "Your Files", exact: true }).click();
  const discard = page.getByRole("dialog", { name: "Keep your unsaved changes?" });
  await discard.getByRole("button", { name: "Keep editing" }).click();
  await expect(form.getByRole("textbox", { name: "Instructions", exact: true })).toHaveValue(instructions);
  const editor = form.getByRole("textbox", { name: "Instructions", exact: true });
  await editor.fill(instructions + "\nCall memory_write.\nUse /home/synthetic/workspace/notes.md.\nPrivate note: synthetic material.");
  await form.getByRole("button", { name: "Review draft" }).click();
  const shareable = form.getByRole("region", { name: "What you can share" });
  await expect(shareable.getByText("Change required")).toHaveCount(2);
  await expect(shareable.getByText("Check before sharing")).toHaveCount(1);
  await expect(form.getByRole("button", { name: "Save Expert", exact: true })).toBeDisabled();
  await form.getByRole("button", { name: "Keep editing" }).click();
  await editor.fill(instructions);
  await form.getByRole("button", { name: "Add a blank template" }).click();
  await form.getByRole("textbox", { name: "Template filename" }).fill("decision.md");
  await form.getByRole("textbox", { name: "Blank template" }).fill("# Decision\n\n## Next step");
  await form.getByRole("button", { name: "Review draft" }).click();
  await expect(shareable).toContainText("decision.md");
  await expect(form.getByRole("region", { name: "What stays in Your Files" })).toContainText("No starting work");
  await form.getByRole("button", { name: "Save Expert", exact: true }).click();
  await expect(page.getByLabel("Current place")).toHaveText(name);
  await expect(page.getByRole("heading", { name: "Your Expert is saved.", exact: true })).toBeVisible();
  const opener = page.getByRole("article", { name: "Expert opening question" });
  await expect(opener).toHaveText("What decision should we start with?");
  await expect(opener).toBeInViewport();
  await expect(page.getByRole("button", { name: "Let's get started", exact: true })).toHaveCount(0);
  const composer = visibleComposer(page);
  if (!isMobile) await expect(composer).toBeFocused();
  expect(modelRequests).toBe(0);

  const answer = "We need to pick a date for the next workshop.";
  await composer.fill(answer);
  await composer.press("Enter");
  await expect(page.getByText(/^This is a local test reply\./u)).toBeVisible();
  await expect(opener).toHaveCount(1);
  expect(modelRequests).toBe(1);
  await page.getByRole("button", { name: "Open Expert Settings", exact: true }).click();
  await expect(page.getByRole("region", { name: `What ${name} comes with`, exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Instructions", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Edit Instructions" })).toHaveValue(/List each decision before suggesting a single next step\./u);

  await page.reload();
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: new RegExp(`^${name.replaceAll("-", " ")}$`, "iu") }).click();
  await expect(opener).toHaveText("What decision should we start with?");
  await expect(page.getByText(answer, { exact: true })).toBeVisible();
  expect(modelRequests).toBe(1);
});

test("edits a guided Expert draft by hand and saves the reviewed wording", async ({ page, isMobile }, testInfo) => {
  const chatRequests: { content: string }[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && new URL(request.url()).pathname === "/api/message") {
      chatRequests.push(request.postDataJSON());
    }
  });
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Create an Expert", exact: true }).click();
  const creator = page.getByRole("region", { name: "Create an Expert", exact: true });
  await creator.getByRole("textbox", { name: "What should this Expert help you do?" }).fill("Help me turn workshop notes into a short plan.");
  await creator.getByRole("button", { name: "Continue with BrainDrive" }).click();
  await expect(creator.getByText("What should each plan include?")).toBeVisible();
  await creator.getByRole("button", { name: "Draft Expert", exact: true }).click();
  const review = creator.getByRole("region", { name: "Review Expert draft" });
  await expect(review.getByRole("heading", { name: "Review your draft" })).toBeVisible();
  const edit = review.getByRole("form", { name: "Expert draft", exact: true });
  const instructions = edit.getByRole("textbox", { name: "Instructions", exact: true });
  await expect(edit.getByRole("textbox").first()).toHaveAccessibleName("Instructions");
  await expect(instructions).toHaveValue("Help the owner follow through after workshops. Flag missing facts.");
  await instructions.click();
  await expect(instructions).toBeFocused();
  await instructions.fill(Array.from({ length: 45 }, (_, index) => `Line ${index + 1}. Use the owner’s workshop notes.`).join("\n"));
  const scrolling = await instructions.evaluate((textarea: HTMLTextAreaElement) => {
    const scrollContainer = textarea.closest("main")!;
    textarea.scrollTop = textarea.scrollHeight;
    const bounds = textarea.getBoundingClientRect();
    const buttons = textarea.closest("form")!.querySelector('button[type="submit"]')!.getBoundingClientRect();
    return {
      canScroll: textarea.scrollTop > 0,
      fitsPanel: scrollContainer.scrollWidth === scrollContainer.clientWidth,
      fieldAboveActions: bounds.bottom <= buttons.top,
    };
  });
  expect(scrolling).toEqual({ canScroll: true, fitsPanel: true, fieldAboveActions: true });
  await expect(page.getByRole("button", { name: "Jump to bottom" })).toHaveCount(0);
  const name = `Direct Workshop ${testInfo.project.name}`;
  await edit.getByRole("textbox", { name: "Expert name" }).fill(name);
  const question = "Which workshop decision needs a follow-up?";
  await edit.getByRole("textbox", { name: "First question" }).fill(question);
  await instructions.fill("Give one clear action and name its owner.");
  await edit.getByRole("button", { name: "Request changes", exact: true }).click();
  await expect(edit.getByText("Requesting changes will discard your unsaved edits.")).toBeVisible();
  await edit.getByRole("button", { name: "Keep editing", exact: true }).click();
  await expect(instructions).toHaveValue("Give one clear action and name its owner.");
  await edit.getByRole("button", { name: "Review edits", exact: true }).click();
  await expect(edit.getByRole("button", { name: "Save Expert", exact: true })).toBeDisabled();
  await expect(edit.getByText("Change required").first()).toBeVisible();
  const skill = edit.locator("details").filter({ hasText: "Workshop action plan" });
  const skillInstructions = skill.getByRole("textbox", { name: "Skill instructions" });
  await expect(skillInstructions).toBeVisible();
  await skillInstructions.fill("Put the most urgent task first.");
  await edit.getByRole("button", { name: "Review edits", exact: true }).click();
  await expect(edit.getByText("Edits checked. Save Expert when you’re ready.")).toBeVisible();
  await expect(instructions).toBeEditable();
  await expect(instructions).toHaveValue("Give one clear action and name its owner.");
  await expect(edit.getByText("Reference · review-guide.md")).toBeVisible();
  await expect(edit.getByRole("textbox", { name: "Your Plan" })).toHaveValue("Share notes from one workshop.");
  await expect(skillInstructions).toHaveValue("Put the most urgent task first.");
  await instructions.fill("Give one clear action, its owner, and a deadline.");
  await expect(edit.getByRole("button", { name: "Save Expert", exact: true })).toHaveCount(0);
  await edit.getByRole("button", { name: "Review edits", exact: true }).click();
  const requestsBeforeSave = chatRequests.length;
  await edit.getByRole("button", { name: "Save Expert", exact: true }).click();
  await expect(page.getByLabel("Current place")).toHaveText(name);
  const receipt = page.getByRole("heading", { name: "Your Expert is saved." });
  const opener = page.getByRole("article", { name: "Expert opening question" });
  const composer = visibleComposer(page);
  await expect(receipt).toBeInViewport();
  await expect(opener).toHaveText(question);
  await expect(opener).toBeInViewport();
  if (!isMobile) await expect(composer).toBeFocused();
  await expect(page.getByRole("heading", { name: "Save this Expert?" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Let's get started", exact: true })).toHaveCount(0);
  expect(chatRequests).toHaveLength(requestsBeforeSave);

  async function reopenSavedExpert() {
    await page.reload();
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
    await page.getByRole("button", { name: new RegExp(`^${name.replaceAll("-", " ")}$`, "iu") }).click();
    await expect(receipt).toHaveCount(1);
    await expect(opener).toHaveText(question);
  }
  await reopenSavedExpert();

  const answer = "Ada will put the next workshop on the calendar by Friday.";
  await composer.fill(answer);
  await composer.press("Enter");
  await expect(page.getByText(/^This is a local test reply\./u)).toBeVisible();
  expect(chatRequests.slice(requestsBeforeSave).map(({ content }) => content)).toEqual([answer]);
  await expect(opener).toHaveCount(1);
  await reopenSavedExpert();
  await expect(opener.locator("xpath=following-sibling::article[1]")).toHaveText(answer);
  await page.getByRole("button", { name: "Open Expert Settings", exact: true }).click();
  await page.getByRole("button", { name: "Instructions", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Edit Instructions" })).toHaveValue(/Give one clear action, its owner, and a deadline\./u);
});

test("opens and edits an older plain-text Expert review", async ({ page, isMobile }, testInfo) => {
  const requestId = "00000000-0000-4000-8000-000000000001";
  const name = `Observation Fixture ${testInfo.project.name}`;
  const shared = "Compare only observations the owner reports.\n\nKeep guesses separate.";
  const summary = [
    name,
    "Build a small field guide from daily observations.",
    `Shared instructions: ${shared}`,
    "Skill: Plan an observation\nWhen to use: Before a session.\nSteps: Ask for a time and one measurement.",
    "Skill: Compare observations\nWhen to use: After a session.\nSteps: Note any changed conditions.",
    "Your Goals: Notice one change.",
    "Your Plan: Make one observation next week.",
    "Your Journal: Record the conditions first.",
  ].join("\n\n");
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Create an Expert", exact: true }).click();
  const creator = page.getByRole("region", { name: "Create an Expert", exact: true });
  await creator.getByRole("textbox", { name: "What should this Expert help you do?" }).fill("Help me turn workshop notes into a short plan.");
  await creator.getByRole("button", { name: "Continue with BrainDrive" }).click();
  await expect(creator.getByText("What should each plan include?")).toBeVisible();
  // Older gateways sent the whole proposal as one text block in this event.
  await page.route("**/api/message", async (route) => {
    const conversationId = route.request().postDataJSON().conversation_id;
    await route.fulfill({
      contentType: "text/event-stream",
      body: [
        `event: approval-request\ndata: ${JSON.stringify({ type: "approval-request", request_id: requestId, tool_name: "expert_save_draft", summary })}\n\n`,
        `event: done\ndata: ${JSON.stringify({ type: "done", finish_reason: "stop", conversation_id: conversationId })}\n\n`,
      ].join(""),
    });
  }, { times: 1 });
  await creator.getByRole("button", { name: "Draft Expert", exact: true }).click();
  const review = creator.getByRole("region", { name: "Review Expert draft" });
  const editor = review.getByRole("form", { name: "Expert draft" });
  const instructions = editor.getByRole("textbox", { name: "Instructions", exact: true });
  await expect(instructions).toHaveValue(shared);
  await expect(editor.getByRole("textbox", { name: "Your Plan" })).toHaveValue("Make one observation next week.");
  await expect(editor.getByRole("button", { name: "Request changes", exact: true })).toBeEnabled();
  await instructions.fill("Record what changed and ask for one missing detail.");
  await editor.getByRole("button", { name: "Review edits", exact: true }).click();
  await expect(editor.getByText("Edits checked. Save Expert when you’re ready.")).toBeVisible();
  await editor.getByRole("button", { name: "Save Expert", exact: true }).click();
  await expect(page.getByLabel("Current place")).toHaveText(name);
  await page.getByRole("button", { name: "Open Expert Settings", exact: true }).click();
  await expect(page.getByRole("button", { name: "Plan an observation", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Compare observations", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Instructions", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Edit Instructions" })).toHaveValue(/Record what changed and ask for one missing detail\./u);
});

test("renames an Expert from the sidebar and deletes pages from their own Settings", async ({ page, isMobile }, testInfo) => {
  const browser = testInfo.project.name.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  const name = `Removal Fixture ${browser} ${testInfo.retry + 1}`;
  const renamed = `Renamed ${name}`;
  const home = page.getByLabel("Current place").getByText("Your Agent", { exact: true });
  await loginAsLocalUser(page);
  async function navigate(label: string) {
    if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
    await page.getByRole("button", { name: label, exact: true }).click();
  }
  async function newPage() {
    const created = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/experts/pages"
      && response.request().method() === "POST" && response.status() === 201);
    await navigate("New page");
    const { id } = await (await created).json() as { id: string };
    await expect(page.getByRole("button", { name: "Create an Expert", exact: true })).toBeVisible();
    return id;
  }
  async function confirmDelete(id: string, dialogName: string) {
    const deleted = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/projects/${id}`
      && response.request().method() === "DELETE");
    const refreshed = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/projects"
      && response.request().method() === "GET");
    await page.getByRole("alertdialog", { name: dialogName }).getByRole("button", { name: "Confirm delete page" }).click();
    expect((await deleted).status()).toBe(204);
    const { projects } = await (await refreshed).json() as { projects: { id: string; expert_instance_id?: string | null }[] };
    expect(projects.map((project) => project.id)).not.toContain(id);
    await expect(home).toBeVisible();
    return projects.filter((project) => project.expert_instance_id === null).map((project) => project.id);
  }

  const expertId = await newPage();
  await page.getByRole("button", { name: "Enter a draft" }).click();
  const form = page.getByRole("region", { name: "Enter an Expert draft" });
  await form.getByRole("textbox", { name: "Expert name" }).fill(name);
  await form.getByRole("textbox", { name: "What it helps with" }).fill("Organize task notes.");
  await form.getByRole("textbox", { name: "Instructions", exact: true }).fill("List the next action for each task.");
  await form.getByRole("button", { name: "Review draft" }).click();
  await form.getByRole("button", { name: "Save Expert", exact: true }).click();
  await expect(page.getByLabel("Current place")).toHaveText(name);
  const firstMessage = "List the next action from this fixture: review the status notes.";
  const turn = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/message"
    && response.request().method() === "POST");
  await visibleComposer(page).fill(firstMessage);
  await visibleComposer(page).press("Enter");
  await (await turn).finished();
  await expect(page.getByText(firstMessage, { exact: true })).toBeVisible();
  await navigate("Home");

  const draftId = await newPage();
  await navigate("Home");
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  const draftPages = page.getByRole("group", { name: "Drafts" }).getByRole("button", { name: "Draft page", exact: true });
  const draftCount = await draftPages.count();
  expect(draftCount).toBeGreaterThan(0);
  const options = page.getByRole("button", { name: `Options for ${name}`, exact: true });
  const savedRow = page.getByRole("button", { name, exact: true }).locator("..");
  const homeRow = page.getByRole("button", { name: "Your Agent", exact: true }).locator("..");
  const [savedBounds, homeBounds, menuBounds] = await Promise.all([
    savedRow.boundingBox(),
    homeRow.boundingBox(),
    options.boundingBox(),
  ]);
  expect(savedBounds?.height).toBeCloseTo(homeBounds!.height, 0);
  expect(menuBounds?.height).toBeCloseTo(savedBounds!.height, 0);
  await expect(page.getByRole("button", { name: "Options for Your Agent" })).toHaveCount(0);
  if (isMobile) {
    await expect(options).toHaveCSS("opacity", "1");
    await options.tap();
    await page.getByRole("menuitem", { name: "Rename page" }).tap();
  } else {
    const awayFromSidebar = page.viewportSize()!.width - 8;
    await page.mouse.move(awayFromSidebar, 8);
    await expect(options).toHaveCSS("opacity", "0");
    await savedRow.hover();
    await expect(options).toHaveCSS("opacity", "1");
    await page.mouse.move(awayFromSidebar, 8);
    await expect(options).toHaveCSS("opacity", "0");
    await savedRow.getByRole("button", { name, exact: true }).focus();
    await page.keyboard.press("Tab");
    await expect(options).toBeFocused();
    await expect(options).toHaveCSS("opacity", "1");
    await options.press("Enter");
    await expect(page.getByRole("menuitem", { name: "Rename page" })).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(options).toBeFocused();
    await options.press("Enter");
    await page.keyboard.press("Enter");
  }
  const rename = page.getByRole("dialog", { name: "Rename page" });
  const pageName = rename.getByRole("textbox", { name: "Page name" });
  await expect(pageName).toHaveValue(name);
  if (!isMobile) await expect(pageName).toBeFocused();
  await pageName.fill(" fInAnCe ");
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(rename.getByRole("alert")).toHaveText("A page already uses that name. Choose a different name.");
  await pageName.fill(`  ${renamed}  `);
  await rename.getByRole("button", { name: "Rename", exact: true }).click();
  await expect(rename).toHaveCount(0);
  await expect(home).toBeVisible();
  const renamedOptions = page.getByRole("button", { name: `Options for ${renamed}`, exact: true });
  if (!isMobile) await expect(renamedOptions).toBeFocused();
  await expect(page.getByRole("button", { name: renamed, exact: true })).toBeVisible();
  if (!isMobile) await renamedOptions.hover();
  await renamedOptions.click();
  if (!isMobile) await page.mouse.move(page.viewportSize()!.width - 8, 8);
  await expect(renamedOptions).toHaveCSS("opacity", "1");
  await expect(page.getByRole("menuitem", { name: /Delete|Remove/u })).toHaveCount(0);
  await page.getByRole("menuitem", { name: "Page Settings" }).click();
  await expect(page.getByRole("heading", { name: "Page Settings" })).toBeVisible();
  await expect(page.getByLabel("Current place")).toHaveText(renamed);
  await navigate("Your Expert");
  await expect(page.getByText(firstMessage, { exact: true })).toBeVisible();
  await navigate("Settings");
  await page.getByRole("button", { name: "Delete page", exact: true }).click();
  const draftsAfterExpert = await confirmDelete(expertId, `Delete ${renamed}?`);
  expect(draftsAfterExpert).toHaveLength(draftCount);
  expect(draftsAfterExpert.at(-1)).toBe(draftId);

  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(page.getByRole("button", { name: renamed, exact: true })).toHaveCount(0);
  await expect(draftPages).toHaveCount(draftCount);
  await page.getByRole("group", { name: "Drafts" }).getByRole("button", { name: "Draft page settings" }).last().click();
  const deleteDraft = page.getByRole("button", { name: "Delete draft page", exact: true });
  await deleteDraft.click();
  const draftDialog = page.getByRole("alertdialog", { name: "Delete this draft page?" });
  await draftDialog.getByRole("button", { name: "Keep page" }).click();
  await expect(draftDialog).toHaveCount(0);
  await deleteDraft.click();
  expect(await confirmDelete(draftId, "Delete this draft page?")).toEqual(draftsAfterExpert.slice(0, -1));
  await page.reload();
  await expect(home).toBeVisible();
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await expect(draftPages).toHaveCount(draftCount - 1);
  await expect(page.getByRole("button", { name: renamed, exact: true })).toHaveCount(0);
});

test("reveals the initial Expert save at the bottom of a long creation chat", async ({ page, isMobile }) => {
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
  const approvals: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && /\/approvals\/[^/]+\/decision$/u.test(new URL(request.url()).pathname)) {
      approvals.push(request.postDataJSON().decision);
    }
  });
  await loginAsLocalUser(page);
  if (isMobile) await page.getByRole("button", { name: "Open navigation menu" }).click();
  await page.getByRole("button", { name: "New page", exact: true }).click();
  await page.getByRole("button", { name: "Create an Expert", exact: true }).click();
  const creator = page.getByRole("region", { name: "Create an Expert", exact: true });
  await expect(creator.getByText("Describe what you want help with. You can review and edit your Expert before saving.", { exact: true })).toBeVisible();
  await expect(creator.getByText("Instructions guide how your Expert helps. Skills are optional.", { exact: true })).toBeVisible();
  await creator.getByRole("textbox", { name: "What should this Expert help you do?" })
    .fill("Help me plan a balcony herb garden with two pots and a $35 budget.");
  await creator.getByRole("button", { name: "Continue with BrainDrive" }).click();
  const earlierQuestion = creator.getByText("How much afternoon sun reaches your balcony?", { exact: true });
  await expect(earlierQuestion).toBeVisible();
  await creator.getByRole("button", { name: "Draft Expert", exact: true }).click();
  const review = creator.getByRole("region", { name: "Review Expert draft" });
  await expect(review.getByRole("textbox", { name: "Expert name" })).toHaveValue("Balcony Herbs");
  const openingQuestion = "Which herbs would you like to grow?";
  await expect(review.getByRole("textbox", { name: "First question" })).toHaveValue(openingQuestion);
  await expect(review.getByRole("textbox", { name: "Instructions", exact: true })).toHaveValue(/Use the reported hours of direct sun/u);
  await expect(review.getByText("This Expert can work from its instructions alone. After saving, you can add a skill in Page Settings.", { exact: true })).toBeVisible();
  await expect(review.getByRole("textbox", { name: "Skill name", includeHidden: true })).toHaveCount(0);
  await review.getByRole("button", { name: "Save Expert", exact: true }).click();

  await expect(page.getByLabel("Current place")).toHaveText("Balcony Herbs");
  await expect(page.getByRole("article", { name: "Expert opening question" })).toHaveText(openingQuestion);
  const saved = page.getByRole("heading", { name: "Your Expert is saved.", exact: true });
  await expect(saved).toBeInViewport({ ratio: 1 });
  await expect(saved).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Open Expert Settings", exact: true })).toBeInViewport({ ratio: 1 });
  await expect(visibleComposer(page)).toBeInViewport({ ratio: 1 });
  const earlier = page.getByText("How much afternoon sun reaches your balcony?", { exact: true });
  await expect(earlier).toBeAttached();
  await expect(earlier).not.toBeInViewport();
  expect(approvals).toEqual(["approved"]);

  const composer = visibleComposer(page);
  await composer.fill("What should I check before choosing herbs for my two pots?");
  await composer.press("Enter");
  await expect(page.getByText("Check how many hours of direct sun your balcony gets before you choose your herbs.", { exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Open Expert Settings", exact: true }).click();
  const about = page.getByRole("region", { name: "About this Expert" });
  await expect(about.getByText("None. It works from its instructions.", { exact: true })).toBeVisible();
  const contents = page.getByRole("region", { name: "What Balcony Herbs comes with" });
  await expect(contents.getByRole("button", { name: "Add skill", exact: true })).toBeVisible();
  await contents.getByRole("button", { name: "Instructions", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Edit Instructions" })).toHaveValue(/Use the reported hours of direct sun/u);
});

test("creates, revises, uses, and shares an Expert with task skills", async ({ page, isMobile }, testInfo) => {
  if (!isMobile) await page.setViewportSize({ width: 1280, height: 800 });
  const browser = testInfo.project.name.split("-").map((word) => word[0].toUpperCase() + word.slice(1)).join(" ");
  const expertName = `Planning Fixture ${browser} Run ${testInfo.retry + 1}`;
  const installedName = `${expertName} 2`;
  const draftDecisions: { id: string; decision: string }[] = [];
  page.on("request", (request) => {
    const id = /\/approvals\/([^/]+)\/decision$/u.exec(new URL(request.url()).pathname)?.[1];
    if (request.method() === "POST" && id) {
      draftDecisions.push({ id, decision: request.postDataJSON().decision });
    }
  });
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
  const creator = page.getByRole("region", { name: "Create an Expert", exact: true });
  await expect(creator.getByRole("heading", { name: "Create an Expert", exact: true })).toBeFocused();
  const purpose = creator.getByRole("textbox", { name: "What should this Expert help you do?" });
  await expect(creator.getByRole("button", { name: "Continue with BrainDrive" })).toBeDisabled();
  await purpose.fill("Help me turn workshop notes into a short plan.");
  await creator.getByRole("button", { name: "Continue with BrainDrive" }).click();
  await expect(creator.getByText("What should each plan include?", { exact: true })).toBeVisible();
  await creator.getByRole("textbox", { name: "Your answer" }).fill("Give me one next step and its owner, and help me write a follow-up email.");
  await creator.getByLabel("Add a source").setInputFiles({
    name: "workshop.txt", mimeType: "text/plain", buffer: Buffer.from("Synthetic workshop reference"),
  });
  await expect(creator.getByText("Selected source workshop.txt", { exact: true })).toBeVisible();
  const response = page.waitForResponse((item) => new URL(item.url()).pathname === "/api/message" && item.request().method() === "POST");
  await creator.getByRole("button", { name: "Continue", exact: true }).click();
  const stream = await response;
  expect(stream.headers()["content-type"]).toBe("text/event-stream; charset=utf-8");
  await expect(creator.getByText("For example, Ana’s café workshop ran 9–10 — start with the next action.", { exact: true })).toBeVisible();
  expect(await stream.text()).toContain("Ana’s café workshop ran 9–10 — start");
  await expect(creator.getByText("I’ll give you a skill for action plans and a skill for follow-up emails.", { exact: true })).toBeVisible();
  const draftButton = creator.getByRole("button", { name: "Draft Expert", exact: true });
  await expect(draftButton).toBeInViewport({ ratio: 1 });
  await draftButton.click();
  const draftReview = creator.getByRole("region", { name: "Review Expert draft" });
  const proposedDraft = draftReview.getByRole("form", { name: "Expert draft" });
  await expect(proposedDraft.getByRole("textbox", { name: "Expert name" })).toHaveValue("Workshop Planner");
  await expect(proposedDraft.getByText("2 skills included.", { exact: true })).toBeVisible();
  const firstTask = proposedDraft.getByRole("region", { name: "Try this after saving" });
  await expect(firstTask).toContainText("Lee will pick the next workshop date by Friday.");
  await expect(firstTask).toContainText("One next action with an owner and a due date.");
  await expect(proposedDraft).toContainText("Workshop action plan");
  await expect(proposedDraft).toContainText("Workshop follow-up email");
  await expect(proposedDraft.getByRole("region", { name: "What you can share" })).toContainText("action-list.md");
  await expect(proposedDraft.getByRole("textbox", { name: "Your Plan" })).toHaveValue("Share notes from one workshop.");
  await expect(proposedDraft.getByText("Change required")).toHaveCount(2);
  await expect(proposedDraft.getByText("Check before sharing")).toHaveCount(1);
  await expect(draftReview.getByRole("button", { name: "Save Expert", exact: true })).toBeDisabled();
  await expect(page.getByLabel("Current place")).toHaveText("New page");
  await draftReview.getByRole("button", { name: "Request changes" }).scrollIntoViewIfNeeded();
  await expect(draftReview.getByRole("button", { name: "Save Expert", exact: true })).toBeInViewport({ ratio: 1 });
  await draftReview.getByRole("button", { name: "Request changes" }).click();
  await creator.getByRole("textbox", { name: "What would you like to change?" }).fill(`Rename it ${expertName} and include a due date for every action.`);
  await expect(draftReview.getByRole("button", { name: "Save Expert", exact: true })).toHaveCount(0);
  const revisedTurn = page.waitForResponse((item) => new URL(item.url()).pathname === "/api/message" && item.request().method() === "POST");
  await creator.getByRole("button", { name: "Update draft" }).click();
  const revisedDraft = draftReview.getByRole("form", { name: "Expert draft" });
  await expect(revisedDraft.getByRole("textbox", { name: "Expert name" })).toHaveValue(expertName);
  await expect(revisedDraft.getByText("2 skills included.", { exact: true })).toBeVisible();
  await expect(revisedDraft.getByText("Workshop follow-up email", { exact: true })).toBeVisible();
  const revisedSkill = revisedDraft.locator("details").filter({ hasText: "Workshop action plan" });
  await revisedSkill.locator("summary").click();
  await expect(revisedSkill.getByRole("textbox", { name: "Skill instructions" })).toHaveValue(/Include a due date for every action\./u);
  await expect(page.getByLabel("Current place")).toHaveText("New page");
  expect(draftDecisions.map(({ decision }) => decision)).toEqual(["denied"]);
  await draftReview.getByRole("button", { name: "Save Expert", exact: true }).click();
  await expect(page.getByLabel("Current place")).toContainText(expertName);
  expect(draftDecisions.map(({ decision }) => decision)).toEqual(["denied", "approved"]);
  expect(new Set(draftDecisions.map(({ id }) => id)).size).toBe(2);
  const savedNotice = page.getByRole("heading", { name: "Your Expert is saved.", exact: true });
  await expect(savedNotice).toBeInViewport({ ratio: 1 });
  await expect(visibleComposer(page)).toBeInViewport({ ratio: 1 });
  await expect(page.getByText("For example, Ana’s café workshop ran 9–10 — start with the next action.", { exact: true }))
    .not.toBeInViewport();
  await expect(page.getByRole("heading", { name: "Save this Expert?" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Save Expert", exact: true })).toHaveCount(0);
  const staleDraftReply = "Your Expert draft is ready for review.";
  const revisedStream = await (await revisedTurn).text();
  expect(revisedStream).toContain("fixture-repeat-expert-draft");
  expect(revisedStream.match(/^event: approval-request$/gmu)).toHaveLength(1);
  expect(revisedStream).toContain(staleDraftReply);
  await expect(page.getByRole("heading", { name: "Your Expert is saved." })).toHaveCount(1);
  await expect(page.getByText("BrainDrive couldn’t save this Expert.")).toHaveCount(0);
  await expect(page.getByText(staleDraftReply, { exact: true })).toHaveCount(0);
  const opener = page.getByRole("article", { name: "Expert opening question" });
  await expect(opener).toHaveText("What workshop notes would you like to turn into a plan?");
  await expect(opener).toBeInViewport();
  await expect(page.getByRole("button", { name: "Let's get started", exact: true })).toHaveCount(0);
  if (!isMobile) await expect(visibleComposer(page)).toBeFocused();
  await page.getByRole("button", { name: "Open Expert Settings", exact: true }).click();
  const newExpertSettings = page.getByRole("region", { name: `What ${expertName} comes with`, exact: true });
  await expect(newExpertSettings.getByRole("button", { name: "Workshop action plan", exact: true })).toBeVisible();
  await expect(newExpertSettings.getByRole("button", { name: "Workshop follow up email", exact: true })).toBeVisible();
  await newExpertSettings.getByRole("button", { name: "Instructions", exact: true }).click();
  const sharedInstructions = page.getByRole("textbox", { name: "Edit Instructions" });
  await expect(sharedInstructions).toHaveValue(/Help the owner follow through after workshops\. Flag missing facts\./u);
  await expect(sharedInstructions).not.toHaveValue(/Include a due date for every action\./u);
  await openNavigation();
  await page.getByRole("navigation", { name: "Page navigation" }).getByRole("button", { name: "Your Expert", exact: true }).click();
  const followUp = "Turn this note into an action plan: Lee will pick the next workshop date by Friday.";
  await visibleComposer(page).fill(followUp);
  await visibleComposer(page).press("Enter");
  await expect(page.getByText("Next step: Lee picks the next workshop date by Friday.", { exact: true })).toBeVisible();

  const saveCard = page.getByRole("region", { name: "From BrainDrive", exact: true }).filter({ has: savedNotice });
  const followUpAfterSave = saveCard.locator("xpath=following-sibling::article").getByText(followUp, { exact: true });
  await expect(savedNotice).toHaveCount(1);
  await expect(followUpAfterSave).toBeVisible();
  await expect(opener).toHaveCount(1);
  const chatViewport = page.locator(".overflow-y-auto.overscroll-contain").filter({ has: savedNotice });
  await chatViewport.evaluate((element) => { element.scrollTop = 120; });
  await expect.poll(() => chatViewport.evaluate((element) => element.scrollTop)).toBe(120);
  await visit("Settings");
  await expect(newExpertSettings).toBeVisible();
  await openNavigation();
  await page.getByRole("navigation", { name: "Page navigation" }).getByRole("button", { name: "Your Expert", exact: true }).click();
  await expect.poll(() => chatViewport.evaluate((element) => element.scrollTop)).toBe(120);
  await expect(savedNotice).not.toBeInViewport();
  await page.reload();
  await expect(page.getByLabel("Current place")).toHaveText("Your Agent");
  await openNavigation();
  await page.getByRole("button", { name: expertName, exact: true }).click();
  await expect(savedNotice).toHaveCount(1);
  await expect(followUpAfterSave).toBeVisible();
  await expect(opener).toHaveCount(1);
  await expect(page.getByRole("button", { name: "Open Expert Settings", exact: true })).toBeVisible();
  await expect(page.getByText(staleDraftReply, { exact: true })).toHaveCount(0);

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
  await expect(page.getByRole("button", { name: "Put inside the Expert", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Delete file", exact: true }).click();
  await page.getByRole("alertdialog", { name: "Delete this file?" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("article", { name: "Document content" })).toHaveText("A reliable checkpoint.");

  await visit("Settings");
  await expect(page.getByRole("region", { name: "About this Expert" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Instructions", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Workshop action plan", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Workshop follow up email", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Workshop notes", exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "Share this Expert" }).click();
  const share = page.getByRole("region", { name: "From BrainDrive: share this Expert" });
  await expect(share.getByText("BrainDrive pages, Your Memory and BrainDrive's tools don't travel with this Expert.", { exact: true })).toBeVisible();
  await expect(share.getByText("A reliable checkpoint.", { exact: true })).toHaveCount(0);
  await expect(page.locator("main summary").filter({ hasText: /^plugin.json$/ })).toBeVisible();
  await expect(page.locator("main summary").filter({ hasText: /^skills\/workshop-action-plan\/SKILL\.md$/ })).toBeVisible();
  await expect(page.locator("main summary").filter({ hasText: /^skills\/workshop-follow-up-email\/SKILL\.md$/ })).toBeVisible();
  const downloadEvent = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save as a plugin" }).click();
  const download = await downloadEvent;
  const artifact = await download.path();
  const expertsUrl = "https://community.braindrive.ai/c/experts/37";
  await expect(share.getByRole("status")).toHaveText(
    "Your plugin is saved on your computer. Share what it does in Expert Requests and keep the file local for now.",
  );
  await expect(share.getByRole("link", { name: "Expert Requests" })).toHaveAttribute("href", "https://community.braindrive.ai/t/389");
  await expect(share.getByRole("link", { name: "Share on the forum" })).toHaveAttribute("href", expertsUrl);
  await expect(share.getByText(expertsUrl, { exact: true })).toHaveCSS("user-select", "all");
  await expect(share.getByText("https://community.braindrive.ai/t/389", { exact: true })).toBeVisible();
  await expect(share.getByText(/Attach the downloaded plugin/)).toHaveCount(0);

  await visit("Your Files");
  const workshopNotes = page.getByRole("button", { name: "Workshop Notes", exact: true });
  await workshopNotes.click();
  await page.getByRole("button", { name: "Delete file", exact: true }).click();
  await page.getByRole("button", { name: "Confirm delete file", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your work" })).toBeVisible();
  await expect(workshopNotes).toHaveCount(0);

  await openPage(true);
  await visit("Settings");
  await expect(page.getByText("This page has no Expert yet.")).toBeVisible();
  await page.getByRole("button", { name: "Install an Expert" }).click();
  const browse = page.getByRole("link", { name: "Browse the forum" });
  await expect(browse).toHaveAttribute("href", expertsUrl);
  await expect(browse).toHaveAttribute("rel", "noreferrer");
  await browse.evaluate((link) => link.addEventListener("click", (event) => event.preventDefault(), { once: true }));
  await browse.click();
  await expect(page.getByText(expertsUrl, { exact: true })).toHaveCSS("user-select", "all");
  await expect(page.getByText(/Only install plugin files from a source you trust/)).toBeVisible();
  await expect(page.getByText(/including an AI review/)).toHaveCount(0);
  await page.getByRole("button", { name: "Install from somewhere else", exact: true }).click();
  await page.getByLabel("I understand. Install at my own risk.").check();
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Choose a plugin file", exact: true }).click();
  await (await chooser).setFiles(artifact);
  await expect(page.getByRole("heading", { name: `Review ${installedName}` })).toBeVisible();
  await expect(page.getByText("These templates will start your working files under Your Files. Plan template.")).toBeVisible();
  await page.getByRole("button", { name: "Install", exact: true }).click();
  await expect(page.getByLabel("Current place")).toContainText(installedName);
  await expect(page.getByRole("heading", { name: expertName, exact: true })).toBeVisible();
  await expect(opener).toHaveCount(0);
  await page.getByRole("button", { name: "Let's get started", exact: true }).click();
  await expect(opener).toHaveText("What workshop notes would you like to turn into a plan?");
  await expect(visibleComposer(page)).toBeFocused();
  await expect(page.getByRole("heading", { name: /Your Expert is installed/i })).toHaveCount(0);

  await visit("Settings");
  await expect(page.getByRole("region", { name: "About this Expert" })
    .getByText("Installed from a plugin file", { exact: true })).toBeVisible();

  await visit("Your Files");
  const planFile = page.getByRole("button", { name: "Your Plan", exact: true });
  const planPath = await planFile.getAttribute("title");
  expect(planPath).toMatch(/^documents\/[0-9a-f-]+\/plan\.md$/u);
  await planFile.click();
  await expect(page.getByRole("article", { name: "Document content" })).toContainText("Workshop checkpoint");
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
  await composer.fill(`Change the temporary plan in ${planPath} because Wednesday works better. Also update the goals and Journal for ${installedName}.`);
  await composer.press("Enter");
  const notice = page.getByLabel("Saved page changes", { exact: true });
  const summary = notice.locator("summary");
  const journalDetails = notice.getByRole("region", { name: "Your Journal", exact: true });
  await expect(page.getByText("Wednesday is the next step.", { exact: true })).toBeVisible();
  await expect(notice).toHaveCount(1);
  await expect(summary).toHaveText("Saved: Your Goals, Your Plan, Your Journal");
  await expect(journalDetails.getByRole("heading", { name: "Check-in details" })).toBeHidden();
  await summary.click();
  await expect(notice.getByText("From BrainDrive", { exact: true })).toBeVisible();
  await expect(notice.getByRole("region", { name: "Your Plan" })).toContainText("Moved the next step to Wednesday");
  await expect(journalDetails.getByRole("heading", { name: "Check-in details" })).toBeVisible();
  await expect(journalDetails.getByRole("listitem")).toHaveText("Materials are ready.");
  await expect(page.getByRole("region", { name: "Review tool action" })).toHaveCount(0);
  await visit("Your Files");
  await page.getByRole("button", { name: "Your Journal", exact: true }).click();
  await expect(page.getByLabel("Document content")).toContainText("Wednesday works better");
  await page.getByRole("button", { name: "Back to Your Files" }).click();
  await page.getByRole("button", { name: "Back to Your Expert" }).click();
  await page.reload();
  await expect(page.getByLabel("Current place")).toHaveText("Your Agent");
  await openNavigation();
  await page.getByRole("button", { name: installedName, exact: true }).click();
  await expect(notice).toHaveCount(1);
  await expect(summary).toHaveText("Saved: Your Goals, Your Plan, Your Journal");
  await expect(journalDetails.getByRole("heading", { name: "Check-in details" })).toBeHidden();
  await summary.click();
  await expect(journalDetails.getByRole("listitem")).toHaveText("Materials are ready.");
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
