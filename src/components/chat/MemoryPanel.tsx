import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useMutation, useQuery } from "convex/react";
import { Brain, Loader2, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

const KIND_LABELS: Record<string, string> = {
  identity: "About you",
  business: "Business",
  brand: "Brand",
  client: "Clients",
  preference: "Preferences",
};

/**
 * Client memory, made visible and editable.
 *
 * Forje remembers facts the user stated (their name, their business, their
 * brand, how they like answers) and reuses them in every later answer and
 * build. Anything remembered must be reviewable and deletable — memory the
 * user cannot see or remove is not acceptable, so this panel lists every fact
 * with its kind and a delete button.
 */
export function MemoryPanel({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const memories = useQuery(api.memory.list, {});
  const forget = useMutation(api.memory.forget);
  const clearAll = useMutation(api.memory.clear);
  const [busy, setBusy] = useState(false);

  const handleForget = async (id: Id<"memories">): Promise<void> => {
    try {
      await forget({ memoryId: id });
    } catch {
      toast.error("Could not forget that.");
    }
  };

  const handleClear = async (): Promise<void> => {
    setBusy(true);
    try {
      await clearAll({});
      toast("Forgotten. Forje starts fresh.");
    } catch {
      toast.error("Could not clear memory.");
    } finally {
      setBusy(false);
    }
  };

  const groups = Object.keys(KIND_LABELS)
    .map((kind) => ({
      kind,
      items: (memories ?? []).filter((m) => m.kind === kind),
    }))
    .filter((g) => g.items.length > 0);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogTitle className="flex items-center gap-2 text-base">
          <Brain className="size-4 text-primary" />
          What Forje remembers
        </DialogTitle>
        <p className="text-xs leading-relaxed text-muted-foreground">
          These are the facts you told Forje — your name, business, brand and
          how you like things done. They are used in every future answer and
          build, so you never have to repeat yourself.
        </p>

        {!memories && (
          <p className="flex items-center gap-2 py-4 text-xs text-muted-foreground">
            <Loader2 className="size-3.5 animate-spin" /> Loading…
          </p>
        )}

        {memories && !memories.length && (
          <p className="rounded-lg border border-dashed border-border px-3 py-6 text-center text-xs text-muted-foreground">
            Nothing remembered yet. Say things like “my business is Bloom Bakery”
            or “always use British English” and Forje will keep them.
          </p>
        )}

        <div className="max-h-[46vh] space-y-3 overflow-y-auto pr-1">
          {groups.map((group) => (
            <div key={group.kind}>
              <Badge variant="secondary" className="mb-1.5">
                {KIND_LABELS[group.kind]}
              </Badge>
              <ul className="space-y-1">
                {group.items.map((memory) => (
                  <li
                    key={memory._id}
                    className="flex items-start justify-between gap-2 rounded-lg border border-border/60 bg-card px-3 py-2"
                  >
                    <span className="min-w-0 text-xs leading-relaxed">
                      {memory.content}
                    </span>
                    <Button
                      variant="ghost"
                      size="icon"
                      className="size-6 shrink-0 cursor-pointer"
                      title="Forget this"
                      onClick={() => void handleForget(memory._id)}
                    >
                      <Trash2 className="size-3.5 text-muted-foreground" />
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        {!!memories?.length && (
          <Button
            variant="outline"
            size="sm"
            className="w-full cursor-pointer"
            disabled={busy}
            onClick={() => void handleClear()}
          >
            {busy ? <Loader2 className="size-3.5 animate-spin" /> : null}
            Forget everything
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}