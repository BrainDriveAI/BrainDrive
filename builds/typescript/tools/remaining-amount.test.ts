import { describe, expect, it } from "vitest";
import { discoverTools } from "../tools.js";
import type { ToolContext } from "../contracts.js";

describe("calculate_remaining_amount", () => {
  async function check(available_amount: number, allocations: { label: string; amount: number }[], proposed_allocation?: { label: string; amount: number }) {
    const tools = await discoverTools(".", ".", ["builtin/remaining-amount"]);
    const tool = tools.find(({ name }) => name === "calculate_remaining_amount")!;
    expect(tool).toMatchObject({ readOnly: true, requiresApproval: false });
    return tool.execute({} as ToolContext, { available_amount, allocations, ...(proposed_allocation ? { proposed_allocation } : {}) });
  }

  it("subtracts both the planned transfer and bill reserve before reporting remaining cash", async () => {
    const allocations = [{ label: "Savings", amount: 250 }, { label: "Registration", amount: 53.34 }];
    await expect(check(350, allocations)).resolves.toEqual({
      available_amount: 350, allocations, total_allocated: 303.34, remaining_amount: 46.66, fits: true,
    });
    allocations[0] = { label: "Savings", amount: 300 };
    await expect(check(350, allocations)).resolves.toMatchObject({ remaining_amount: -3.34, fits: false });
  });

  it("checks the remaining amount exactly to two decimals and rejects finer precision", async () => {
    await expect(check(0.3, [{ label: "One", amount: 0.1 }, { label: "Two", amount: 0.2 }]))
      .resolves.toMatchObject({ remaining_amount: 0, fits: true });
    await expect(check(1, [{ label: "Amount", amount: 0.005 }])).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("checks the requested amount and returns the room left after the current commitments", async () => {
    const allocations = [{ label: "Registration", amount: 80 }, { label: "New bill", amount: 90 }];
    const proposed = { label: "Emergency transfer", amount: 400 };
    await expect(check(550, allocations, proposed)).resolves.toEqual({
      available_amount: 550, allocations, proposed_allocation: proposed,
      total_allocated: 170, remaining_amount: 380, fits: true,
      remaining_after_proposed: -20, proposed_fits: false,
    });
    await expect(check(550, [{ label: "New bill", amount: 90 }, { label: "Cushion", amount: 90 }], proposed))
      .resolves.toMatchObject({ remaining_amount: 370, remaining_after_proposed: -30, proposed_fits: false });
    await expect(check(550, allocations.slice(0, 1), proposed))
      .resolves.toMatchObject({ remaining_after_proposed: 70, proposed_fits: true });
    await expect(check(500, allocations.slice(0, 1), proposed))
      .resolves.toMatchObject({ remaining_after_proposed: 20, proposed_fits: true });
  });

  it("checks a proposed allocation when no other amounts are committed", async () => {
    await expect(check(550, [], { label: "Emergency transfer", amount: 400 }))
      .resolves.toMatchObject({ remaining_amount: 550, remaining_after_proposed: 150, proposed_fits: true });
    await expect(check(550, [])).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("calculate_total_amount", () => {
  async function calculate(starting_amount: number, changes: { label: string; amount: number; count: number }[]) {
    const tools = await discoverTools(".", ".", ["builtin/remaining-amount"]);
    const tool = tools.find(({ name }) => name === "calculate_total_amount")!;
    expect(tool).toMatchObject({ readOnly: true, requiresApproval: false });
    return tool.execute({} as ToolContext, { starting_amount, changes });
  }

  it("counts a completed contribution once and applies the remaining contributions to the original balance", async () => {
    const changes = [
      { label: "Completed contribution", amount: 400, count: 1 },
      { label: "Remaining contributions", amount: 200, count: 5 },
    ];
    await expect(calculate(600, changes)).resolves.toEqual({ starting_amount: 600, changes, total_amount: 2000 });
  });

  it("handles signed changes exactly and rejects fractional counts and finer precision", async () => {
    await expect(calculate(0.3, [{ label: "Payments", amount: -0.1, count: 3 }]))
      .resolves.toMatchObject({ total_amount: 0 });
    await expect(calculate(1, [{ label: "Contribution", amount: 2, count: 1.5 }]))
      .rejects.toMatchObject({ code: "invalid_input" });
    await expect(calculate(1, [{ label: "Contribution", amount: 0.005, count: 1 }]))
      .rejects.toMatchObject({ code: "invalid_input" });
    await expect(calculate(1, [{ label: "Contribution", amount: 1_000_000_000_000, count: 2 }]))
      .rejects.toMatchObject({ code: "invalid_input" });
  });
});
