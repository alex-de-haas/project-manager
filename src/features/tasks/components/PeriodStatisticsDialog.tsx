import { useMemo } from "react";
import { Bug, ChartNoAxesColumn, ListChecks } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog";
import { getPeriodStatistics } from "@/lib/period-statistics";
import type { TaskWithTimeEntries } from "@/types";

const WORK_ITEM_GROUPS = [
  {
    type: "task",
    label: "Tasks",
    averageLabel: "Avg. completion time",
    Icon: ListChecks,
    iconClass: "text-blue-600 dark:text-blue-400",
  },
  {
    type: "bug",
    label: "Bugs",
    averageLabel: "Avg. fix time",
    Icon: Bug,
    iconClass: "text-orange-600 dark:text-orange-400",
  },
] as const;

const hoursFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 2 });

interface PeriodStatisticsDialogProps {
  periodLabel: string;
  periodDateKeys: ReadonlySet<string>;
  tasks: readonly TaskWithTimeEntries[] | null;
  loadFailed: boolean;
}

export function PeriodStatisticsDialog({
  periodLabel,
  periodDateKeys,
  tasks,
  loadFailed,
}: PeriodStatisticsDialogProps) {
  const statistics = useMemo(
    () => tasks && getPeriodStatistics(tasks, periodDateKeys),
    [tasks, periodDateKeys]
  );
  const hasTrackedItems = statistics && statistics.task.count + statistics.bug.count > 0;

  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" className="h-10">
          <ChartNoAxesColumn className="h-4 w-4" aria-hidden="true" />
          Statistics
        </Button>
      </DialogTrigger>
      <DialogContent className="max-h-[calc(100dvh_-_2rem)] w-[calc(100%_-_2rem)] overflow-y-auto rounded-lg">
        <DialogHeader className="pr-5">
          <DialogTitle>Period statistics</DialogTitle>
          <DialogDescription>{periodLabel}</DialogDescription>
        </DialogHeader>
        {statistics ? (
          <>
            <div className="grid gap-3 sm:grid-cols-2">
              {WORK_ITEM_GROUPS.map(({ type, label, averageLabel, Icon, iconClass }) => {
                const { count, percentage, averageHours } = statistics[type];
                return (
                  <section key={type} className="rounded-md border bg-muted/30 p-4">
                    <h3 className="flex items-center gap-2 text-sm font-medium">
                      <Icon className={`h-4 w-4 ${iconClass}`} aria-hidden="true" />
                      {label}
                    </h3>
                    <dl className="mt-2 tabular-nums">
                      <div className="inline-block">
                        <dt className="sr-only">Count</dt>
                        <dd className="text-2xl font-semibold">{count}</dd>
                      </div>
                      <div className="ml-2 inline-block">
                        <dt className="sr-only">Share</dt>
                        <dd className="text-sm text-muted-foreground">{percentage}%</dd>
                      </div>
                      <div className="mt-3 border-t pt-3">
                        <dt className="text-sm text-muted-foreground">{averageLabel}</dt>
                        <dd className="mt-1 font-medium">
                          {averageHours === null ? (
                            <>
                              <span aria-hidden="true">—</span>
                              <span className="sr-only">No completed items with logged time</span>
                            </>
                          ) : (
                            `${hoursFormat.format(averageHours)} h`
                          )}
                        </dd>
                      </div>
                    </dl>
                  </section>
                );
              })}
            </div>
            {hasTrackedItems ? (
              <>
                <div className="flex h-2 overflow-hidden rounded-full bg-orange-500" aria-hidden="true">
                  <div
                    className="bg-blue-600 dark:bg-blue-400"
                    style={{ width: `${statistics.task.percentage}%` }}
                  />
                </div>
                <p className="text-sm text-muted-foreground">
                  Counts include items you logged time on in this period. Averages use hours
                  logged in this period on resolved or closed items.
                </p>
              </>
            ) : (
              <p className="text-sm text-muted-foreground">No time logged in this period.</p>
            )}
          </>
        ) : (
          <p role="status" className="text-sm text-muted-foreground">
            {loadFailed ? "Could not load statistics for this period." : "Loading statistics…"}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
