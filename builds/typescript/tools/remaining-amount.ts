import { z } from "zod";
import type { ToolDefinition } from "../contracts.js";
import { ToolExecutionFailure } from "../tool-error.js";

const limit = 1_000_000_000_000;
const precision = 100;
const allocationLimit = 20;
const hasTwoDecimalsOrFewer = (value: number) => /^-?\d+(?:\.\d{1,2})?$/u.test(String(value));
const toMinorUnits = (amount: number) => Math.round(amount * precision);
const label = z.string().trim().min(1).max(100);
const amount = z.number().min(-limit).max(limit).refine(hasTwoDecimalsOrFewer);
const allocation = z.object({
  label,
  amount: z.number().min(0).max(limit).refine(hasTwoDecimalsOrFewer),
}).strict();
const schema = z.object({
  available_amount: amount,
  allocations: z.array(allocation).max(allocationLimit),
  proposed_allocation: allocation.optional(),
}).strict().refine(({ allocations, proposed_allocation }) => allocations.length > 0 || proposed_allocation !== undefined);

const totalAmountSchema = z.object({
  starting_amount: amount,
  changes: z.array(z.object({
    label,
    amount,
    count: z.number().int().min(1),
  }).strict()).min(1).max(allocationLimit),
}).strict();

export function remainingAmountTool(): ToolDefinition {
  const allocationInput = {
    type: "object",
    additionalProperties: false,
    properties: {
      label: { type: "string", minLength: 1, maxLength: 100 },
      amount: {
        type: "number", minimum: 0, maximum: limit,
        description: "Amount to subtract, with up to two decimal places.",
      },
    },
    required: ["label", "amount"],
  };
  return {
    name: "calculate_remaining_amount",
    description: "Subtract labeled allocations from an available amount using the same units and period. When checking how much one proposed allocation can be, put fixed commitments in allocations and the one proposal in proposed_allocation. Returns the room after fixed commitments and the result of including the proposal.",
    readOnly: true,
    requiresApproval: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        available_amount: {
          type: "number", minimum: -limit, maximum: limit,
          description: "Available amount, with up to two decimal places.",
        },
        allocations: {
          type: "array", maxItems: allocationLimit,
          description: "Fixed commitments only. Use an empty list when checking a proposal with no other commitments.",
          items: allocationInput,
        },
        proposed_allocation: { ...allocationInput, description: "One amount to test separately. Leave it out of allocations." },
      },
      required: ["available_amount", "allocations"],
    },
    execute: async (_, input) => {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        throw new ToolExecutionFailure("invalid_input", "Provide an available amount and at least one commitment or a proposal. Use up to 20 commitments and at most two decimal places per amount.");
      }
      const { available_amount, allocations, proposed_allocation } = parsed.data;
      const allocated = allocations.reduce((sum, { amount }) => sum + toMinorUnits(amount), 0);
      const remaining = toMinorUnits(available_amount) - allocated;
      const afterProposal = proposed_allocation ? remaining - toMinorUnits(proposed_allocation.amount) : null;
      return {
        available_amount,
        allocations,
        total_allocated: allocated / precision,
        remaining_amount: remaining / precision,
        fits: remaining >= 0,
        ...(afterProposal !== null ? {
          proposed_allocation,
          remaining_after_proposed: afterProposal / precision,
          proposed_fits: afterProposal >= 0,
        } : {}),
      };
    },
  };
}

export function totalAmountTool(): ToolDefinition {
  return {
    name: "calculate_total_amount",
    description: "Calculate a total from a starting amount and labeled changes. The total is the starting amount plus each change's signed amount multiplied by its count. Use count 1 for a one-time change. Supply only changes that are separate from the starting amount.",
    readOnly: true,
    requiresApproval: false,
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        starting_amount: { type: "number", minimum: -limit, maximum: limit, description: "Starting amount, with up to two decimal places." },
        changes: {
          type: "array", minItems: 1, maxItems: allocationLimit,
          items: {
            type: "object", additionalProperties: false,
            properties: {
              label: { type: "string", minLength: 1, maxLength: 100 },
              amount: { type: "number", minimum: -limit, maximum: limit, description: "Signed change per occurrence, with up to two decimal places." },
              count: { type: "integer", minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: "Number of occurrences represented by this change." },
            },
            required: ["label", "amount", "count"],
          },
        },
      },
      required: ["starting_amount", "changes"],
    },
    execute: async (_, input) => {
      const parsed = totalAmountSchema.safeParse(input);
      if (!parsed.success) {
        throw new ToolExecutionFailure("invalid_input", "Provide a starting amount and labeled changes with a whole count per change. Use at most two decimal places per amount.");
      }
      const { starting_amount, changes } = parsed.data;
      const total = changes.reduce((sum, change) => sum + BigInt(toMinorUnits(change.amount)) * BigInt(change.count),
        BigInt(toMinorUnits(starting_amount)));
      const minorLimit = BigInt(limit * precision);
      if (total < -minorLimit || total > minorLimit) {
        throw new ToolExecutionFailure("invalid_input", "The calculated total is outside the supported amount range.");
      }
      return { starting_amount, changes, total_amount: Number(total) / precision };
    },
  };
}
