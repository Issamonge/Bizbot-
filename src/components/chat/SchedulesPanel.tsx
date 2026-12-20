import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { formatIntervalMs } from "@/lib/openclaw";
import { useMutation, useQuery } from "convex/react";
import {
  CalendarClock,
  ExternalLink,
  Loader2,
  Pause,
  Play,
  Trash2,
} from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

/**
 * Scheduled routines, made visible and controllable.
 *
 * Each routine runs in the background from a Convex timer and posts its reply
 * into its chat. The owner can see the next run, pause or resume the timer, or
 * delete the routine.
 */
export function SchedulesPanel({
  open,
  onOpenChange,
  onOpenChat,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpenChat?: (chatId: Id<"chats">) => void;
}) {
  const schedules = useQuery(api.schedules.list, {});
  const setEnabled = useMutation(api.schedules.setEnabled);
  const removeSchedule = useMutation(api.schedules.remove);
  const [busyId, setBusyId] = useState<Id<"schedules"> | null>(null);

  const handleToggle = async (
    scheduleId: Id<"schedules">,
    enabled: boolean,
  ): Promise<void> => {
    setBusyId(scheduleId);
    try {
      await setEnabled({ scheduleId, enabled });
      toast(enabled ? "Routine resumed." : "Routine paused.");
    } catch {
      toast.error("Could not change that routine.");
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (scheduleId: Id<"schedules">): Promise<void> => {
    setBusyId(scheduleId);
    try {
      await removeSchedule({ scheduleId });
      toast("Routine deleted.");
    } catch {
      toast.error("Could not delete that routine.");
    } finally {
      setBusyId(null);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle className="flex items-center gap-2 text-base">
          <CalendarClock className="size-4 text-primary" />
          Scheduled routines
        </DialogTitle>
        <p className="text-xs leading-relaxed text-muted-foreground">
          Ask Forje in a chat to “schedule a daily summary” and it appears here.
          A routine runs in the background and posts its reply into its chat.
        </p>

        {!schedules && (
          <p className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Loading…
          </p>
        )}

        {schedules && schedules.length === 0 && (
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            No routines yet. Try: “automate: schedule a daily market summary”.
          </p>
        )}

        <ul className="max-h-[46vh] space-y-2 overflow-y-auto pr-1">
          {(schedules ?? []).map((schedule) => (
            <li
              key={schedule._id}
              className="rounded-lg border border-border/60 bg-card px-3 py-2.5"
            >
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-medium">{schedule.name}</p>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">
                    {formatIntervalMs(schedule.intervalMs)}
                    {schedule.enabled
                      ? ` · next run ${new Date(schedule.nextRunAt).toLocaleString()}`
                      : " · paused"}
                  </p>
                  {schedule.description !== schedule.name && (
                    <p className="mt-1 break-words text-[11px] leading-relaxed text-muted-foreground">
                      {schedule.description}
                    </p>
                  )}
                </div>
                <Badge
                  variant={schedule.enabled ? "secondary" : "outline"}
                  className="shrink-0 text-[10px]"
                >
                  {schedule.enabled ? "Active" : "Paused"}
                </Badge>
              </div>
              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <Button
                  variant="outline"
                  size="sm"
                  className="h-7 cursor-pointer gap-1 px-2 text-[11px]"
                  disabled={busyId === schedule._id}
                  onClick={() =>
                    void handleToggle(schedule._id, !schedule.enabled)
                  }
                >
                  {busyId === schedule._id ? (
                    <Loader2 className="size-3 animate-spin" />
                  ) : schedule.enabled ? (
                    <Pause className="size-3" />
                  ) : (
                    <Play className="size-3" />
                  )}
                  {schedule.enabled ? "Pause" : "Resume"}
                </Button>
                {onOpenChat && (
                  <Button
                    variant="ghost"
                    size="sm"
                    className="h-7 cursor-pointer gap-1 px-2 text-[11px]"
                    onClick={() => onOpenChat(schedule.chatId)}
                  >
                    <ExternalLink className="size-3" />
                    Open chat
                  </Button>
                )}
                <Button
                  variant="ghost"
                  size="icon"
                  className="ml-auto size-7 cursor-pointer"
                  title="Delete routine"
                  disabled={busyId === schedule._id}
                  onClick={() => void handleDelete(schedule._id)}
                >
                  <Trash2 className="size-3.5 text-muted-foreground" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      </DialogContent>
    </Dialog>
  );
}
