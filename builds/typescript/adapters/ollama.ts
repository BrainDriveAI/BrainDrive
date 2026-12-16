import { readContextLimit } from "../context-budget.js";
import { OpenAICompatibleAdapter } from "./openai-compatible.js";

type RunningModel = { model?: unknown; name?: unknown; context_length?: unknown };

const METADATA_TIMEOUT_MS = 1_500;
const PRELOAD_TIMEOUT_MS = 60_000;

export class OllamaAdapter extends OpenAICompatibleAdapter {
  async resolveContextLimit(signal: AbortSignal): Promise<number | undefined> {
    const running = await this.runningModels(signal);
    let selected = this.selectedModel(running);
    if (running && !selected) {
      // An empty chat loads the selected model with Ollama's normal runtime settings.
      const response = await this.requestNative("chat", signal, PRELOAD_TIMEOUT_MS, {
        model: this.config.model,
        messages: [],
        stream: false,
      });
      await response.body?.cancel();
      if (response.ok) {
        selected = this.selectedModel(await this.runningModels(signal));
      }
    }

    const allocated = typeof selected?.context_length === "number" ? readContextLimit(selected.context_length) : undefined;
    if (allocated !== undefined) return allocated;

    // Some proxies expose the OpenAI-compatible API and omit Ollama's native routes.
    const catalog = await this.listModels(AbortSignal.any([signal, AbortSignal.timeout(METADATA_TIMEOUT_MS)]));
    const selectedId = withDefaultTag(this.config.model);
    return readContextLimit(catalog.find(({ id }) => withDefaultTag(id) === selectedId)?.context_length);
  }

  private selectedModel(models?: RunningModel[]): RunningModel | undefined {
    const selectedId = withDefaultTag(this.config.model);
    return models?.find(({ model, name }) => [model, name].some((id) =>
      typeof id === "string" && withDefaultTag(id) === selectedId,
    ));
  }

  private async runningModels(signal: AbortSignal): Promise<RunningModel[] | undefined> {
    const response = await this.requestNative("ps", signal, METADATA_TIMEOUT_MS);
    if (!response.ok) {
      await response.body?.cancel();
      return undefined;
    }
    const payload = await response.json().catch(() => undefined) as { models?: unknown } | undefined;
    return Array.isArray(payload?.models)
      ? payload.models.filter((model): model is RunningModel => typeof model === "object" && model !== null)
      : undefined;
  }

  private requestNative(route: "ps" | "chat", signal: AbortSignal, timeout: number, body?: object): Promise<Response> {
    const url = new URL(this.config.base_url);
    const prefix = url.pathname.replace(/\/+$/u, "").replace(/\/v1$/u, "");
    url.pathname = `${prefix}/api/${route}`;
    url.search = "";
    url.hash = "";
    const apiKey = this.providerApiKey();
    return fetch(url, {
      method: body ? "POST" : "GET",
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
      headers: {
        ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }
}

function withDefaultTag(name: string): string {
  return name.lastIndexOf(":") > name.lastIndexOf("/") ? name : `${name}:latest`;
}
