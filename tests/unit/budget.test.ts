import { describe, expect, it } from "vitest";
import { budgetOf, clock } from "../../src/core/budget.js";
import { emptyCall } from "../../src/core/view.js";

const T0 = 1_800_000_000_000;
/** What the server said about the call's profile: the same figures as the daemon's defaults. */
const limits = { maxCallMinutes: 30, maxCallCostUsd: 2, maxDailyCostUsd: 10 };

describe("budgetOf", () => {
  it("is empty before a call starts", () => {
    const budget = budgetOf(emptyCall("main"), T0);
    expect(budget.elapsedSeconds).toBe(0);
    expect(budget.remainingSeconds).toBe(30 * 60);
    expect(budget.warning).toBeNull();
  });

  it("counts wall clock from the start of the call", () => {
    const view = { ...emptyCall("main"), phase: "live" as const, startedAt: T0 };
    const budget = budgetOf(view, T0 + 42_500);
    expect(budget.elapsedSeconds).toBe(42);
    expect(budget.remainingSeconds).toBe(30 * 60 - 42);
    expect(budget.warning).toBeNull();
  });

  it("warns two minutes before the time cap", () => {
    const view = { ...emptyCall("main"), phase: "live" as const, startedAt: T0, limits };
    expect(budgetOf(view, T0 + (28 * 60 - 1) * 1000).warning).toBeNull();
    expect(budgetOf(view, T0 + 28 * 60 * 1000).warning).toBe("time");
    expect(budgetOf(view, T0 + 31 * 60 * 1000).remainingSeconds).toBe(0);
  });

  it("warns when the cost cap is close", () => {
    const view = {
      ...emptyCall("main"),
      phase: "live" as const,
      startedAt: T0,
      limits,
      usage: { engineSeconds: 900, costUsd: 1.7 },
    };
    expect(budgetOf(view, T0 + 60_000).warning).toBe("cost");
  });

  it("uses the profile's limits when the server sent them", () => {
    const view = {
      ...emptyCall("main"),
      phase: "live" as const,
      startedAt: T0,
      limits: { maxCallMinutes: 10, maxCallCostUsd: 0.5, maxDailyCostUsd: 3 },
    };
    const budget = budgetOf(view, T0 + 9 * 60 * 1000);
    expect(budget.limitSeconds).toBe(600);
    expect(budget.remainingSeconds).toBe(60);
    expect(budget.warning).toBe("time");
  });

  it("does not pass the daemon's defaults for this call's limits while the server has not said them", () => {
    // The profile cuts at 10 minutes and the request for its limits failed.
    const view = { ...emptyCall("main"), phase: "live" as const, startedAt: T0, callId: "call_1" };
    const unknown = budgetOf(view, T0 + 9.5 * 60 * 1000);
    expect(unknown.limitsKnown).toBe(false);
    expect(unknown.elapsedSeconds).toBe(570);
    // Nor a warning counted from a cap that is only a guess.
    expect(budgetOf(view, T0 + 29 * 60 * 1000).warning).toBeNull();
    expect(budgetOf({ ...view, usage: { engineSeconds: 900, costUsd: 1.9 } }, T0 + 60_000).warning).toBeNull();

    const known = budgetOf(
      { ...view, limits: { maxCallMinutes: 10, maxCallCostUsd: 1, maxDailyCostUsd: 5 } },
      T0 + 9.5 * 60 * 1000,
    );
    expect(known.limitsKnown).toBe(true);
    expect(known.remainingSeconds).toBe(30);
    expect(known.warning).toBe("time");
  });

  it("does not run a clock, or warn, for a call that failed after the server opened it", () => {
    const view = { ...emptyCall("main"), phase: "failed" as const, startedAt: T0 };
    const budget = budgetOf(view, T0 + 29 * 60 * 1000);
    expect(budget.elapsedSeconds).toBe(0);
    expect(budget.warning).toBeNull();
  });

  it("freezes when the call has ended and stops warning", () => {
    const view = { ...emptyCall("main"), phase: "ended" as const, startedAt: T0, endedAt: T0 + 29 * 60 * 1000 };
    const budget = budgetOf(view, T0 + 99 * 60 * 1000);
    expect(budget.elapsedSeconds).toBe(29 * 60);
    expect(budget.warning).toBeNull();
  });
});

describe("clock", () => {
  it("formats minutes and hours", () => {
    expect(clock(0)).toBe("0:00");
    expect(clock(42)).toBe("0:42");
    expect(clock(75)).toBe("1:15");
    expect(clock(3725)).toBe("1:02:05");
    expect(clock(-5)).toBe("0:00");
  });
});
