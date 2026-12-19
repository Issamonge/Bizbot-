import { Avatar, AvatarFallback } from "@/components/ui/avatar";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import { getSkill, SKILLS } from "@/lib/skills";
import { useAuth } from "@/hooks/use-auth";
import { Flame, KeyRound, LogOut, Pencil, Plus, Search, Trash2, X } from "lucide-react";
import { useMemo, useState } from "react";
import { Link } from "react-router";
import { cn } from "@/lib/utils";
import type { Doc, Id } from "@/convex/_generated/dataModel";

interface ChatSidebarProps {
  chats: Doc<"chats">[] | undefined;
  activeChatId: Id<"chats"> | null;
  onSelect: (id: Id<"chats">) => void;
  onNewChat: () => void;
  onRename: (id: Id<"chats">, title: string) => void;
  onDelete: (id: Id<"chats">) => void;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ChatSidebar({
  chats,
  activeChatId,
  onSelect,
  onNewChat,
  onRename,
  onDelete,
  open,
  onOpenChange,
}: ChatSidebarProps) {
  const { user, signOut } = useAuth();
  const [query, setQuery] = useState("");
  const [editingId, setEditingId] = useState<Id<"chats"> | null>(null);
  const [editValue, setEditValue] = useState("");
  const setOpen = onOpenChange;

  const filtered = useMemo(() => {
    if (!chats) return [];
    if (!query.trim()) return chats;
    const q = query.toLowerCase();
    return chats.filter((c) => c.title.toLowerCase().includes(q));
  }, [chats, query]);

  const startRename = (chat: Doc<"chats">) => {
    setEditingId(chat._id);
    setEditValue(chat.title);
  };

  const submitRename = () => {
    if (editingId && editValue.trim()) {
      onRename(editingId, editValue.trim());
    }
    setEditingId(null);
  };

  const content = (
    <div className="flex h-full flex-col gap-2 p-3">
      <div className="flex items-center justify-between px-1 pt-1">
        <div className="flex items-center gap-2">
          <div className="flex size-7 items-center justify-center rounded-md bg-primary/15 text-primary">
            <Flame className="size-4" />
          </div>
          <span className="font-bold tracking-tight">Forje</span>
        </div>
        <Button
          variant="ghost"
          size="icon"
          className="size-7 md:hidden"
          onClick={() => setOpen(false)}
        >
          <X className="size-4" />
        </Button>
      </div>

      <Button className="cursor-pointer" onClick={onNewChat}>
        <Plus className="size-4" />
        New chat
      </Button>

      <div className="relative">
        <Search className="absolute left-2.5 top-2.5 size-4 text-muted-foreground" />
        <Input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          placeholder="Search chats"
          className="pl-8"
        />
      </div>

      <ScrollArea className="-mx-1 flex-1 px-1">
        <div className="space-y-0.5 pb-2">
          {filtered.length === 0 && (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              {query ? "No chats found" : "No chats yet — start one!"}
            </p>
          )}
          {filtered.map((chat) => {
            const isCustom = !SKILLS.some((s) => s.id === chat.skill);
            const skill = getSkill(chat.skill);
            return (
              <div
                key={chat._id}
                className={cn(
                  "group flex items-center gap-2 rounded-lg px-2 py-1.5 cursor-pointer transition-colors",
                  chat._id === activeChatId
                    ? "bg-accent text-accent-foreground"
                    : "hover:bg-accent/50",
                )}
                onClick={() => {
                  if (editingId !== chat._id) {
                    onSelect(chat._id);
                    setOpen(false);
                  }
                }}
              >
                <span className="text-sm shrink-0">
                  {isCustom ? "🌐" : skill.emoji}
                </span>
                {editingId === chat._id ? (
                  <Input
                    autoFocus
                    value={editValue}
                    onChange={(e) => setEditValue(e.target.value)}
                    onBlur={submitRename}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") submitRename();
                      if (e.key === "Escape") setEditingId(null);
                    }}
                    className="h-6 px-1 text-xs"
                    onClick={(e) => e.stopPropagation()}
                  />
                ) : (
                  <>
                    <span className="flex-1 truncate text-xs">{chat.title}</span>
                    <span className="hidden shrink-0 gap-0.5 group-hover:flex">
                      <button
                        className="cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                        onClick={(e) => {
                          e.stopPropagation();
                          startRename(chat);
                        }}
                      >
                        <Pencil className="size-3" />
                      </button>
                      <button
                        className="cursor-pointer rounded p-1 text-muted-foreground hover:text-destructive"
                        onClick={(e) => {
                          e.stopPropagation();
                          onDelete(chat._id);
                        }}
                      >
                        <Trash2 className="size-3" />
                      </button>
                    </span>
                  </>
                )}
              </div>
            );
          })}
        </div>
      </ScrollArea>

      <div className="border-t border-border/60 pt-2">
        <Link
          to="/api-keys"
          onClick={() => setOpen(false)}
          className="mb-1 flex items-center gap-2 rounded-lg px-2 py-1.5 text-xs text-muted-foreground transition-colors hover:bg-accent/50 hover:text-foreground"
        >
          <KeyRound className="size-3.5" />
          API keys
        </Link>
        <div className="flex items-center gap-2 px-1 py-1">
          <Avatar className="size-7">
            <AvatarFallback className="bg-primary/15 text-xs text-primary">
              {(user?.name ?? user?.email ?? "U").slice(0, 1).toUpperCase()}
            </AvatarFallback>
          </Avatar>
          <div className="min-w-0 flex-1">
            <p className="truncate text-xs font-medium">
              {user?.name ?? user?.email ?? "Signed in"}
            </p>
          </div>
          <button
            className="cursor-pointer rounded p-1.5 text-muted-foreground hover:text-foreground"
            onClick={() => void signOut()}
            title="Sign out"
          >
            <LogOut className="size-3.5" />
          </button>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop sidebar */}
      <aside className="hidden md:flex w-64 shrink-0 flex-col border-r border-border/60 bg-sidebar">
        {content}
      </aside>

      {/* Mobile drawer */}
      {open && (
        <div className="fixed inset-0 z-50 md:hidden">
          <div
            className="absolute inset-0 bg-background/80 backdrop-blur-sm"
            onClick={() => setOpen(false)}
          />
          <div className="absolute inset-y-0 left-0 w-72 bg-sidebar border-r border-border">
            {content}
          </div>
        </div>
      )}
    </>
  );
}
