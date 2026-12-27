import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";

const model = "braindrive-e2e";
const restorePrompt = /^Restore the previous saved version of (documents\/[0-9a-f-]+\/plan\.md)\.$/u;
const updatePrompt = /^Change the temporary plan in (documents\/[0-9a-f-]+\/plan\.md) because Wednesday works better\. Also update the goals and Journal for (.+)\.$/u;
const revisePrompt = /^Please revise my Expert draft with this feedback and show me the updated draft\.\n\nRename it (Planning Fixture [A-Za-z ]+ Run [0-9]+) and include a due date for every action\.$/u;
const balconyPrompt = "Help me plan a balcony herb garden with two pots and a $35 budget.";
const openingFixtures = new Map([
  ["I want to save enough to cover one month of rent.", {
    question: "What would you most like your money to make possible right now?", reply: "How much would one month of rent cost?",
  }],
  ["I want to decide whether to change careers.", {
    question: "What are you trying to change or decide about your work?", reply: "What would you want a new direction to give you?",
  }],
  ["I want to get back to walking regularly.", {
    question: "What would you like to change about how you move, eat, train, or feel?", reply: "What does walking look like for you right now?",
  }],
  ["I want to reconnect with an old friend.", {
    question: "What would you like to change in a relationship or conversation?", reply: "What would reconnecting look like to you?",
  }],
  ["I want to test whether people would pay for bike tune-ups.", {
    question: "What brought you here to explore starting a business?", reply: "Who would be the first people you would ask?",
  }],
]);

function toolCall(id, name, input) {
  return { role: "assistant", content: null, tool_calls: [
    { id, type: "function", function: { name, arguments: JSON.stringify(input) } },
  ] };
}

function replyTo(messages, tools) {
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  const prompt = messages[lastUser]?.content ?? "";
  const opening = openingFixtures.get(prompt);
  if (opening) {
    if (messages.slice(0, lastUser).some((message) => message.role === "user" || message.role === "assistant")) {
      return { role: "assistant", content: "The interview received a turn before the owner's first answer." };
    }
    const context = messages.slice(lastUser + 1).find((message) => message.tool_call_id === "fixture-expert-start");
    if (!context) return toolCall("fixture-expert-start", "memory_read_expert_context", {
      include: ["instructions", "root", "page_overlay", "profile", "goals", "plan", "recent_journal"],
    });
    const question = JSON.parse(context.content).output?.opening_question;
    return { role: "assistant", content: question === opening.question
      ? opening.reply
      : "The manifest's opening question was unavailable." };
  }
  const scrollFixture = /^Show the (Finance|Career) reading example\.$/u.exec(prompt)?.[1];
  if (scrollFixture) {
    const content = Array.from({ length: 26 }, (_, index) =>
      `## ${scrollFixture} reading item ${index + 1}\n\nA long conversation lets the owner read an earlier part, open a file, and resume without losing their place.`
    ).join("\n\n");
    return { role: "assistant", content };
  }
  if (prompt === "Help me turn workshop notes into a short plan.") {
    if (messages.some((message) => message.role === "system" && /Read documents\/[^/]+\/AGENT\.md first/u.test(message.content))) {
      return { role: "assistant", content: "The request included project file instructions for an empty page." };
    }
    const result = messages.slice(lastUser + 1).find((message) => message.tool_call_id === "fixture-builder-context");
    if (!result) {
      const names = tools?.map((tool) => tool.function.name).sort() ?? [];
      if (names.join(",") !== "expert_builder_context") {
        return { role: "assistant", content: "The builder received tools outside its creation scope." };
      }
      const builder = tools?.find((tool) => tool.function.name === "expert_builder_context");
      if (!builder?.function.description.includes("Current interface step: describe. Submitted action: continue.")) {
        return { role: "assistant", content: "The builder did not receive the active creation step." };
      }
      return toolCall("fixture-builder-context", "expert_builder_context", { preferences: true });
    }
    if (JSON.parse(result.content).status !== "ok") return { role: "assistant", content: "Builder context was unavailable." };
    return { role: "assistant", content: "What should each plan include?" };
  }
  if (prompt === "Draft it now.") {
    const builder = tools?.find((tool) => tool.function.name === "expert_builder_context");
    if (tools?.length !== 1 || !builder?.function.description.includes("Current interface step: shape. Submitted action: continue.")) {
      return { role: "assistant", content: "Unexpected tools during the interview." };
    }
    return { role: "assistant", content: "Choose Draft Expert to review your plan." };
  }
  if (prompt === "Help me organize inventory photos.") {
    const earlierDraft = messages.some((message) =>
      message.role === "user" && message.content === "Help me turn workshop notes into a short plan.");
    return {
      role: "assistant",
      content: earlierDraft ? "The workshop draft carried over." : "How would you like to group the photos?",
    };
  }
  const potCheck = /^Pot Check: parsley (dry|damp), chives (dry|damp)\.$/u.exec(prompt);
  if (potCheck) {
    const turn = messages.slice(lastUser + 1);
    const context = turn.find((message) => message.tool_call_id === "fixture-pot-context");
    if (!context) return toolCall("fixture-pot-context", "memory_read_expert_context", { include: ["instructions"] });
    const skillPath = /plugins\/[0-9a-f-]+\/package\/skills\/pot-check\/SKILL\.md/u.exec(context.content)?.[0];
    const read = turn.find((message) => message.tool_call_id === "fixture-pot-skill");
    if (skillPath && !read) return toolCall("fixture-pot-skill", "memory_read", { path: skillPath });
    const skill = read ? JSON.parse(read.content) : null;
    if (skill?.status !== "ok" || !skill.output?.content?.includes("Write exactly three short lines.")) {
      return { role: "assistant", content: "The saved Pot Check skill was unavailable." };
    }
    const [, parsley, chives] = potCheck;
    return { role: "assistant", content: [
      "Balcony check.",
      `Parsley: ${parsley === "dry" ? "WATER" : "WAIT"}.`,
      `Chives: ${chives === "dry" ? "WATER" : "WAIT"}.`,
    ].join("\n") };
  }
  if (prompt === "Show a plant care formatting example.") {
    return { role: "assistant", content: [
      "Check the soil near the roots before deciding whether either plant needs water. ".repeat(14).trim(),
      "- Check the soil\n- Read the label",
      "| Plant | Action |\n| --- | --- |\n| Parsley | WATER |",
      "```text\ndry\ndamp\n```",
    ].join("\n\n") };
  }
  if (prompt === balconyPrompt) {
    return { role: "assistant", content: [
      "How much afternoon sun reaches your balcony?",
      ...Array.from({ length: 24 }, (_, index) =>
        `Observation ${index + 1}. Record the hours of direct sun before placing two herb pots.`),
    ].join("\n\n") };
  }
  if (prompt === "Please draft my Expert now." && messages.some((message) =>
    message.role === "user" && message.content === balconyPrompt)) {
    const turn = messages.slice(lastUser + 1);
    const missing = turn.find((message) => message.tool_call_id === "fixture-balcony-missing-opener");
    if (turn.some((message) => message.tool_call_id === "fixture-balcony-draft")) {
      return { role: "assistant", content: "Your balcony draft was reviewed." };
    }
    // Omit the opener once. Only correct the draft when the tool explains what is missing.
    if (missing && !JSON.parse(missing.content).output?.message?.includes("opening_question")) {
      return { role: "assistant", content: "The missing question was not identified." };
    }
    return toolCall(missing ? "fixture-balcony-draft" : "fixture-balcony-missing-opener", "expert_save_draft", {
      name: "Balcony Herbs",
      ...(missing ? { opening_question: "Which herbs would you like to grow?" } : {}),
      description: "Plan two herb pots for a small balcony.",
      instructions: "Help the owner choose herbs for two pots within the $35 budget. Use the reported hours of direct sun.",
      skills: [],
    });
  }
  if (prompt === "What should I check before choosing herbs for my two pots?") {
    const context = messages.slice(lastUser + 1).find((message) => message.tool_call_id === "fixture-balcony-context");
    if (!context) return toolCall("fixture-balcony-context", "memory_read_expert_context", { include: ["instructions"] });
    const result = JSON.parse(context.content);
    const instructions = result.output?.files?.find(({ kind }) => kind === "instructions");
    return { role: "assistant", content: result.status === "ok" && result.output.skills?.length === 0
      && instructions?.content?.includes("Use the reported hours of direct sun.")
      ? "Check how many hours of direct sun your balcony gets before you choose your herbs."
      : "The instructions-only Expert context was unavailable." };
  }
  if (prompt.startsWith("Give me one next step and its owner, and help me write a follow-up email.")) {
    if (!prompt.includes("Source I chose for this draft: workshop.txt\n\nSynthetic workshop reference")) {
      return { role: "assistant", content: "The source the owner selected was unavailable." };
    }
    return { role: "assistant", content: [
      "I’ll give you a skill for action plans and a skill for follow-up emails.",
      "For example, Ana’s café workshop ran 9–10 — start with the next action.",
      ...Array.from({ length: 24 }, (_, index) => `Example ${index + 1}. Turn a workshop note into a task that names an owner and due date.`),
    ].join("\n\n") };
  }
  if (prompt === "Turn this note into an action plan: Lee will pick the next workshop date by Friday.") {
    const context = messages.slice(lastUser + 1).find((message) => message.tool_call_id === "fixture-workshop-context");
    if (!context) return toolCall("fixture-workshop-context", "memory_read_expert_context", { include: ["root", "instructions"] });
    const inventory = context.content;
    const skillPath = /plugins\/[0-9a-f-]+\/package\/skills\/workshop-action-plan\/SKILL\.md/u.exec(inventory)?.[0];
    const skillRead = messages.slice(lastUser + 1).find((message) => message.tool_call_id === "fixture-workshop-skill");
    if (skillPath && !skillRead) return toolCall("fixture-workshop-skill", "memory_read", { path: skillPath });
    const skill = skillRead ? JSON.parse(skillRead.content) : null;
    const used = skill?.status === "ok" && skill.output?.content?.includes("Include a due date for every action.");
    return { role: "assistant", content: used
      ? "Next step: Lee picks the next workshop date by Friday."
      : "The reviewed action-plan skill was unavailable." };
  }
  const revisedName = revisePrompt.exec(prompt)?.[1];
  const expertName = revisedName ?? (prompt === "Please draft my Expert now." ? "Workshop Planner" : null);
  if (expertName) {
    const turn = messages.slice(lastUser + 1);
    const saved = turn.find((message) => message.tool_call_id === "fixture-expert-draft");
    let draftCallId = "fixture-expert-draft";
    if (saved) {
      const result = JSON.parse(saved.content);
      if (!revisedName || !result.output?.saved || turn.some((message) => message.tool_call_id === "fixture-repeat-expert-draft")) {
        return { role: "assistant", content: result.output?.saved ? "Your Expert draft is ready for review." : "We can keep working on the draft." };
      }
      draftCallId = "fixture-repeat-expert-draft";
    }
    return toolCall(draftCallId, "expert_save_draft", {
      name: expertName,
      opening_question: "What workshop notes would you like to turn into a plan?",
      description: "Turns workshop notes into a short plan.",
      instructions: "Help the owner follow through after workshops. Flag missing facts.",
      skills: [
        {
          name: "Workshop action plan",
          description: "Use when turning workshop notes into an action plan.",
          instructions: revisedName
            ? "List one next step and its owner. Include a due date for every action."
            : ["List one next step and its owner.", ...Array.from({ length: 24 }, (_, index) =>
              `Example ${index + 1}. Use the owner and dates in the notes, and flag any gaps.`),
              "Call memory_write after the summary.", "Use /home/synthetic/workspace/notes.md.",
              "Private note: synthetic material for review."].join("\n"),
        },
        {
          name: "Workshop follow-up email",
          description: "Use when writing a follow-up email after a workshop.",
          instructions: "Draft a short email with a subject, decisions, and confirmed actions.",
        },
      ],
      first_task: {
        message: "Lee will pick the next workshop date by Friday.",
        expected: "One next action with an owner and a due date.",
      },
      templates: [
        { name: "action-list.md", content: "# Action list\n\n## Next actions" },
        { name: "plan.md", content: "# Your Plan\n\n## Workshop checkpoint\n" },
      ],
      references: [{ name: "review-guide.md", content: "# Review guide\n\nCheck that each decision has a clear next step." }],
      work: {
        goal: "Turn workshop notes into an actionable plan.",
        first_step: "Share notes from one workshop.",
        journal: "The owner wants one next step per plan.",
      },
    });
  }
  const update = updatePrompt.exec(prompt);
  const file = restorePrompt.exec(prompt)?.[1];
  if (!file && !update) {
    return { role: "assistant", content: "This is a local test reply. The browser can keep this conversation visible while the owner reads previous messages, opens an Expert page, or writes a note in Your Files." };
  }

  const results = new Map(messages.slice(lastUser + 1)
    .filter((message) => message.role === "tool")
    .map((message) => [message.tool_call_id, JSON.parse(message.content)]));
  if (update) {
    const [, planPath, pageName] = update;
    const plan = results.get("fixture-update");
    if (!plan) return toolCall("fixture-update", "memory_update_page_work", {
      path: planPath, find: "Temporary test plan.", replace: "Wednesday is the next step.",
      change: "Moved the next step to Wednesday", reason: "Wednesday works better",
    });
    const goals = results.get("fixture-goals");
    if (!goals) return toolCall("fixture-goals", "memory_update_page_work", {
      path: planPath.replace(/plan\.md$/u, "goals.md"),
      find: "# Your Goals", replace: "# Your Goals\n\nKeep Wednesday open.",
      change: "Kept Wednesday open for the workshop", reason: "The owner confirmed their availability",
    });
    const journal = results.get("fixture-journal");
    if (!journal) return toolCall("fixture-journal", "memory_append_page_journal", {
      page_name: pageName, entry: "The owner confirmed the plan.\n\n## Check-in details\n\n- Materials are ready.",
      extend_entry_contains: null, show_change_notice: true,
    });
    return { role: "assistant", content: [plan, goals, journal].every((result) => result.status === "ok")
      ? "Wednesday is the next step." : "I could not save all the changes." };
  }
  const restored = results.get("fixture-restore");
  if (restored) {
    return { role: "assistant", content: restored.status === "ok" && restored.output?.restored === true
      ? "Restored the previous saved version of plan.md."
      : "The plan was not restored." };
  }

  const history = results.get("fixture-history");
  if (!history && !tools?.some((tool) => tool.function.name === "memory_history")) {
    return toolCall("fixture-load-history", "tool_discover", { name: "memory_history" });
  }
  if (!history) return toolCall("fixture-history", "memory_history", { path: file });
  const data = history.status === "ok" ? history.output : undefined;
  const entries = Array.isArray(data) ? data : data?.entries;
  const versions = Array.isArray(entries) ? entries : [];
  const earlier = versions.slice(1).find((version) => typeof version.previous_state === "string" &&
    version.previous_state !== versions[0]?.previous_state);
  if (earlier && !tools?.some((tool) => tool.function.name === "memory_restore")) {
    return toolCall("fixture-load-restore", "tool_discover", { name: "memory_restore" });
  }
  if (earlier) return toolCall("fixture-restore", "memory_restore", { path: file, version: earlier.commit });
  return { role: "assistant", content: "The plan has no different saved version to restore." };
}

export async function startModelFixture(contextTokens = 32768) {
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: model, context_length: contextTokens }] }));
        return;
      }
      if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const { messages, tools } = JSON.parse((await buffer(request)).toString("utf8"));
      const message = replyTo(messages, tools);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({
        id: "braindrive-e2e-completion",
        model,
        choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
      }));
    } catch {
      response.writeHead(400).end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  return { server, model, baseUrl: `http://127.0.0.1:${server.address().port}/v1` };
}
