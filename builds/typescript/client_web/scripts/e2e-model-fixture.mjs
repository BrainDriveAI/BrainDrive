import { createServer } from "node:http";
import { buffer } from "node:stream/consumers";

const model = "braindrive-e2e";
const restorePrompt = /^Restore the previous saved version of (documents\/[0-9a-f-]+\/plan\.md)\.$/u;
const updatePrompt = /^Change the temporary plan in (documents\/[0-9a-f-]+\/plan\.md) because Wednesday works better\.$/u;
const createPrompt = /^Write it now\. Name it (Planning Fixture [A-Za-z ]+ Run [0-9]+) and give me a single next step\.$/u;

function toolCall(id, name, input) {
  return { role: "assistant", content: null, tool_calls: [
    { id, type: "function", function: { name, arguments: JSON.stringify(input) } },
  ] };
}

function replyTo(messages) {
  const lastUser = messages.findLastIndex((message) => message.role === "user");
  const prompt = messages[lastUser]?.content ?? "";
  if (prompt === "Help me turn workshop notes into a short plan.") {
    return { role: "assistant", content: "What should each plan include?" };
  }
  const expertName = createPrompt.exec(prompt)?.[1];
  if (expertName) {
    const saved = messages.slice(lastUser + 1).find((message) => message.tool_call_id === "fixture-expert-draft");
    if (saved) {
      const result = JSON.parse(saved.content);
      return { role: "assistant", content: result.output?.saved ? "You can give it some workshop notes to try it out." : "We can keep working on the draft." };
    }
    return toolCall("fixture-expert-draft", "expert_save_draft", {
      name: expertName,
      description: "Turns workshop notes into a short plan.",
      instructions: "Turn the owner's workshop notes into a short plan with one concrete next step.",
      work: {
        goal: "Turn workshop notes into an actionable plan.",
        first_step: "Share notes from one workshop.",
        journal: "The owner wants one next step per plan.",
      },
    });
  }
  const updateFile = updatePrompt.exec(prompt)?.[1];
  const file = restorePrompt.exec(prompt)?.[1];
  if (!file && !updateFile) {
    return { role: "assistant", content: "This is a local test reply. The browser can keep this conversation visible while the owner reads previous messages, opens an Expert page, or writes a note in Your Files." };
  }

  const results = new Map(messages.slice(lastUser + 1)
    .filter((message) => message.role === "tool")
    .map((message) => [message.tool_call_id, JSON.parse(message.content)]));
  if (updateFile) {
    const saved = results.get("fixture-update");
    if (saved) return { role: "assistant", content: saved.status === "ok" ? "Wednesday is the next step." : "I could not update the plan." };
    return toolCall("fixture-update", "memory_update_page_work", {
      path: updateFile, find: "Temporary test plan.", replace: "Wednesday is the next step.",
      change: "Moved the next step to Wednesday", reason: "Wednesday works better",
    });
  }
  const restored = results.get("fixture-restore");
  if (restored) {
    return { role: "assistant", content: restored.status === "ok" && restored.output?.restored === true
      ? "Restored the previous saved version of plan.md."
      : "The plan was not restored." };
  }

  const history = results.get("fixture-history");
  if (!history) return toolCall("fixture-history", "memory_history", { path: file });
  const data = history.status === "ok" ? history.output : undefined;
  const entries = Array.isArray(data) ? data : data?.entries;
  const versions = Array.isArray(entries) ? entries : [];
  const earlier = versions.slice(1).find((version) => typeof version.previous_state === "string" &&
    version.previous_state !== versions[0]?.previous_state);
  if (earlier) return toolCall("fixture-restore", "memory_restore", { path: file, version: earlier.commit });
  return { role: "assistant", content: "The plan has no different saved version to restore." };
}

export async function startModelFixture() {
  const server = createServer(async (request, response) => {
    try {
      if (request.method === "GET" && request.url === "/v1/models") {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ data: [{ id: model, context_length: 32768 }] }));
        return;
      }
      if (request.method !== "POST" || request.url !== "/v1/chat/completions") {
        response.writeHead(404).end();
        return;
      }
      const { messages } = JSON.parse((await buffer(request)).toString("utf8"));
      const message = replyTo(messages);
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
