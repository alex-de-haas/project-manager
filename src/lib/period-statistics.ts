import type { TaskWithTimeEntries } from "@/types";

const COMPLETED_STATUSES = new Set(["closed", "resolved", "done", "completed"]);

export function isCompletedWorkItem(status?: string | null): boolean {
  return COMPLETED_STATUSES.has((status ?? "").toLowerCase());
}

type TrackedWorkItem = Pick<TaskWithTimeEntries, "type" | "timeEntries"> & {
  status?: string | null;
};

interface WorkItemStatistics {
  count: number;
  percentage: number;
  averageHours: number | null;
}

export function getPeriodStatistics(
  items: readonly TrackedWorkItem[],
  periodDateKeys: ReadonlySet<string>
): { task: WorkItemStatistics; bug: WorkItemStatistics } {
  const task = { count: 0, completedCount: 0, completedHours: 0 };
  const bug = { count: 0, completedCount: 0, completedHours: 0 };
  const totals = { task, bug };

  for (const item of items) {
    let trackedHours = 0;
    for (const [date, hours] of Object.entries(item.timeEntries)) {
      if (periodDateKeys.has(date) && Number.isFinite(hours) && hours > 0) {
        trackedHours += hours;
      }
    }

    if (trackedHours === 0) continue;

    const total = totals[item.type];
    total.count++;
    if (isCompletedWorkItem(item.status)) {
      total.completedCount++;
      total.completedHours += trackedHours;
    }
  }

  const count = task.count + bug.count;
  const taskPercentage = count > 0 ? Math.round((task.count / count) * 100) : 0;

  return {
    task: {
      count: task.count,
      percentage: taskPercentage,
      averageHours: task.completedCount > 0 ? task.completedHours / task.completedCount : null,
    },
    bug: {
      count: bug.count,
      percentage: count > 0 ? 100 - taskPercentage : 0,
      averageHours: bug.completedCount > 0 ? bug.completedHours / bug.completedCount : null,
    },
  };
}
