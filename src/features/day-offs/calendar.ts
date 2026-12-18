import {
  eachDayOfInterval,
  endOfMonth,
  endOfWeek,
  format,
  startOfMonth,
  startOfWeek,
} from "date-fns";
import type { DayOff } from "@/types";

const WEEK_STARTS_ON_MONDAY = { weekStartsOn: 1 as const };

export function getDayOffCalendar(month: Date) {
  const monthStart = startOfMonth(month);
  const monthEnd = endOfMonth(month);
  const start = startOfWeek(monthStart, WEEK_STARTS_ON_MONDAY);
  const end = endOfWeek(monthEnd, WEEK_STARTS_ON_MONDAY);
  const first = format(monthStart, "yyyy-MM-dd");
  const last = format(monthEnd, "yyyy-MM-dd");

  // Only the team grid spans full weeks. The personal list and total are monthly.
  return {
    days: eachDayOfInterval({ start, end }),
    teamUrl: `/api/day-offs?allUsers=true&startDate=${format(start, "yyyy-MM-dd")}&endDate=${format(end, "yyyy-MM-dd")}`,
    userUrl: `/api/day-offs?startDate=${first}&endDate=${last}`,
    inMonth: ({ date }: Pick<DayOff, "date">) => date >= first && date <= last,
  };
}
