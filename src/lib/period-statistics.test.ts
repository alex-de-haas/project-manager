import { describe, expect, it } from "vitest";
import { getPeriodStatistics } from "./period-statistics";

const period = new Set(["2026-11-30", "2026-12-01"]);

describe("getPeriodStatistics", () => {
  it("counts each worked item once and averages only completed effort inside the period", () => {
    const result = getPeriodStatistics([
      { type: "task", status: "Closed", timeEntries: { "2026-11-30": 2, "2026-12-01": 1, "2026-12-02": 8 } },
      { type: "task", status: "Resolved", timeEntries: { "2026-12-01": 2 } },
      { type: "task", status: "Active", timeEntries: { "2026-12-01": 8 } },
      { type: "bug", status: "completed", timeEntries: { "2026-11-30": 1.5 } },
      { type: "bug", status: "Closed", timeEntries: { "2026-12-02": 1 } },
      { type: "bug", status: "Closed", timeEntries: { "2026-12-01": 0 } },
    ], period);

    expect(result).toEqual({
      task: { count: 3, percentage: 75, averageHours: 2.5 },
      bug: { count: 1, percentage: 25, averageHours: 1.5 },
    });
  });

  it("handles single-type and empty periods without inventing an average", () => {
    const empty = { count: 0, percentage: 0, averageHours: null };
    expect(getPeriodStatistics([], period)).toEqual({ task: empty, bug: empty });
    expect(getPeriodStatistics([
      { type: "bug", status: "New", timeEntries: { "2026-12-01": 1 } },
    ], period)).toEqual({
      task: empty,
      bug: { count: 1, percentage: 100, averageHours: null },
    });
  });

  it("keeps rounded shares at 100 percent", () => {
    const result = getPeriodStatistics([
      { type: "task", timeEntries: { "2026-12-01": 1 } },
      ...Array.from({ length: 7 }, () => ({
        type: "bug" as const,
        timeEntries: { "2026-12-01": 1 },
      })),
    ], period);

    expect([result.task.percentage, result.bug.percentage]).toEqual([13, 87]);
  });
});
