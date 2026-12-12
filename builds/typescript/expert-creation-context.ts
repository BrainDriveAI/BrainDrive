import { z } from "zod";

export const expertCreationContext = z.object({
  stage: z.enum(["describe", "shape", "review"]),
  action: z.enum(["continue", "draft", "revise"]),
  available_actions: z.array(z.enum(["continue", "draft", "add_source", "revise"])).max(4),
}).strict();
