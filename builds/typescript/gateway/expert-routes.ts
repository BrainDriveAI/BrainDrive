import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";

import type { ToolDefinition } from "../contracts.js";
import { authorize } from "../auth/authorize.js";
import { EXPERT_ARCHIVE_LIMIT, ExpertPackageError } from "../memory/expert-package.js";
import type { GatewayExpertService } from "./experts.js";
import { ExpertPageFileError, type GatewayProjectService } from "./projects.js";

const pageParams = z.object({ id: z.uuid() });
const createRequest = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().trim().min(1).max(1024),
  instructions: z.string().trim().min(1).max(240_000),
});
const token = z.string().regex(/^[a-f0-9]{64}$/u);
const encodedLimit = 4 * Math.ceil(EXPERT_ARCHIVE_LIMIT / 3);
const archiveRequest = z.object({
  archive: z.base64().max(encodedLimit),
  source: z.enum(["forum", "elsewhere"]),
});
const confirmInstall = archiveRequest.extend({ review_token: token });
const archiveOptions = { bodyLimit: encodedLimit + 1024 };

export function expertDraftTool(experts: GatewayExpertService, pageId: string): ToolDefinition {
  return {
    name: "expert_save_draft",
    description: "Propose the first save of a new Expert. Use only when the owner wants to save or asks to write it now.",
    readOnly: false,
    requiresApproval: true,
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 120 },
        description: { type: "string", maxLength: 1024 },
        instructions: { type: "string", maxLength: 12000 },
      },
      required: ["name", "description", "instructions"],
    },
    approvalSummary: (input) => {
      const parsed = createRequest.safeParse(input);
      return parsed.success
        ? `${parsed.data.name}\n${parsed.data.description}\n\n${parsed.data.instructions}`
        : "The proposed draft is incomplete.";
    },
    execute: async (context, input) => {
      authorize(context.auth, "administration");
      authorize(context.auth, "memory_access");
      const draft = createRequest.parse(input);
      const page = await experts.create(pageId, draft.name, draft.description, draft.instructions);
      return { page_id: page.id, name: page.name, saved: true };
    },
  };
}

export async function registerExpertRoutes(
  app: FastifyInstance,
  { experts, projects }: { experts: GatewayExpertService; projects: GatewayProjectService },
): Promise<void> {
  app.addHook("preHandler", async (request) => {
    authorize(request.authContext, "administration");
    authorize(request.authContext, "memory_access");
  });

  app.setErrorHandler((error, request, reply) => {
    if (error instanceof z.ZodError) {
      return reply.code(400).send({ error: "The Expert request has invalid or missing information." });
    }
    if (error instanceof ExpertPackageError) {
      return reply.code(400).send({ error: error.message });
    }
    if (error instanceof ExpertPageFileError) {
      return reply.code(error.statusCode).send({ error: error.message });
    }
    if (error instanceof Error && "statusCode" in error && typeof error.statusCode === "number" && error.statusCode < 500) {
      return reply.send(error);
    }
    request.log.error(error);
    return reply.code(500).send({ error: "BrainDrive couldn't complete the Expert action." });
  });

  app.post("/pages", async (_request, reply) => reply.code(201).send(await projects.createBlankExpertPage()));

  app.post("/pages/:id/create", async (request, reply) => {
    const { id } = pageParams.parse(request.params);
    const details = createRequest.parse(request.body);
    return reply.code(201).send(await experts.create(id, details.name, details.description, details.instructions));
  });

  app.post("/pages/:id/install-review", archiveOptions, async (request) => {
    const { id } = pageParams.parse(request.params);
    const review = archiveRequest.parse(request.body);
    return experts.reviewInstall(id, Buffer.from(review.archive, "base64"), review.source);
  });

  app.post("/pages/:id/install", archiveOptions, async (request, reply) => {
    const { id } = pageParams.parse(request.params);
    const review = confirmInstall.parse(request.body);
    return reply.code(201).send(await experts.install(id, Buffer.from(review.archive, "base64"), review.source, review.review_token));
  });

  app.get("/pages/:id/settings", async (request) => experts.settings(pageParams.parse(request.params).id));

  app.put("/pages/:id/file", async (request, reply) => {
    const { id } = pageParams.parse(request.params);
    const file = z.object({ path: z.string().min(1), content: z.string().max(256 * 1024) }).parse(request.body);
    await experts.saveFile(id, file.path, file.content);
    return reply.code(204).send();
  });

  const workFilePath = z.object({ path: z.string().min(1).max(2048) });

  app.post("/pages/:id/work-file", async (request, reply) => {
    const { id } = pageParams.parse(request.params);
    const { name, content } = z.object({ name: z.string().min(1).max(124), content: z.string().max(200_000) }).parse(request.body);
    await projects.createExpertWorkFile(id, name, content);
    return reply.code(201).send({ ok: true });
  });

  app.delete("/pages/:id/work-file", async (request, reply) => {
    const { id } = pageParams.parse(request.params);
    await projects.deleteExpertWorkFile(id, workFilePath.parse(request.body).path);
    return reply.code(204).send();
  });

  app.get("/pages/:id/work-file-history", async (request) => {
    const { id } = pageParams.parse(request.params);
    const query = workFilePath.extend({ version: z.string().regex(/^[a-f0-9]{40}$/u).optional() }).parse(request.query);
    return projects.expertPageFileHistory(id, query.path, query.version);
  });

  app.post("/pages/:id/copy-reference", async (request, reply) => {
    const { id } = pageParams.parse(request.params);
    const file = workFilePath.extend({ content: z.string().max(256 * 1024) }).parse(request.body);
    await experts.copyWorkFileAsReference(id, file.path, file.content);
    return reply.code(204).send();
  });

  app.post("/pages/:id/export-review", async (request) => {
    const { id } = pageParams.parse(request.params);
    const review = await experts.reviewExport(id);
    return { files: review.expert.files, review_token: review.review_token };
  });

  app.post("/pages/:id/export", async (request, reply: FastifyReply) => {
    const { id } = pageParams.parse(request.params);
    const parsed = z.object({ review_token: token }).parse(request.body);
    const exported = await experts.export(id, parsed.review_token);
    return reply
      .type("application/zip")
      .header("content-disposition", `attachment; filename="${exported.name}.zip"`)
      .send(exported.archive);
  });
}
