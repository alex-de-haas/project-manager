import { format } from "date-fns";
import { describe, expect, it } from "vitest";
import { getDayOffCalendar } from "./calendar";

describe("team days off calendar", () => {
  it.each([
    [new Date(2026, 11, 18), "2026-11-30", "2027-01-03"],
    [new Date(2027, 0, 1), "2026-12-28", "2027-01-31"],
    [new Date(2026, 3, 15), "2026-03-30", "2026-05-03"],
    [new Date(2027, 1, 28), "2027-02-01", "2027-02-28"],
  ])("loads the full visible weeks for %s", (month, start, end) => {
    const { days, teamUrl } = getDayOffCalendar(month);
    expect(format(days[0], "yyyy-MM-dd")).toBe(start);
    expect(format(days[days.length - 1], "yyyy-MM-dd")).toBe(end);
    expect(teamUrl).toBe(`/api/day-offs?allUsers=true&startDate=${start}&endDate=${end}`);
  });

  it("keeps the personal list and entry count within the selected month", () => {
    const december = getDayOffCalendar(new Date(2026, 11, 18));
    const january = getDayOffCalendar(new Date(2027, 0, 1));
    const entries = [
      { date: "2026-12-28" },
      { date: "2026-12-31" },
      { date: "2027-01-01" },
    ];

    expect(december.userUrl).toBe("/api/day-offs?startDate=2026-12-01&endDate=2026-12-31");
    expect(january.userUrl).toBe("/api/day-offs?startDate=2027-01-01&endDate=2027-01-31");
    expect(entries.filter(december.inMonth)).toHaveLength(2);
    expect(entries.filter(january.inMonth)).toHaveLength(1);
  });
});
