import { ChatSidebar } from "@/components/chat/ChatSidebar";
import { ChatView } from "@/components/chat/ChatView";
import { ArtifactPanel } from "@/components/chat/ArtifactPanel";
import { ProjectPanel } from "@/components/chat/ProjectPanel";
import { MemoryPanel } from "@/components/chat/MemoryPanel";
import { SchedulesPanel } from "@/components/chat/SchedulesPanel";
import { Button } from "@/components/ui/button";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useAction, useMutation, useQuery } from "convex/react";
import { Flame, PanelLeft } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";

export default function Dashboard() {
  const chats = useQuery(api.chats.list, {});
  const customSkills = useQuery(api.customSkills.list, {});
  const createChat = useMutation(api.chats.create);
  const renameChat = useMutation(api.chats.rename);
  const setSkill = useMutation(api.chats.setSkill);
  const deleteChat = useMutation(api.chats.remove);
  const appendUser = useMutation(api.chats.appendUserMessage);
  const runAi = useAction(api.ai.reply);

  const [activeChatId, setActiveChatId] = useState<Id<"chats"> | null>(null);
  const [pending, setPending] = useState(false);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [openArtifactId, setOpenArtifactId] = useState<string | null>(null);
  const [openProjectId, setOpenProjectId] = useState<string | null>(null);
  const [memoryOpen, setMemoryOpen] = useState(false);
  const [schedulesOpen, setSchedulesOpen] = useState(false);
  const clearStage = useMutation(api.chats.setStage);

  const messages = useQuery(
    api.chats.listMessages,
    activeChatId ? { chatId: activeChatId } : "skip",
  );
  const artifacts = useQuery(
    api.artifacts.listByChat,
    activeChatId ? { chatId: activeChatId } : "skip",
  );
  const projects = useQuery(
    api.projects.listByChat,
    activeChatId ? { chatId: activeChatId } : "skip",
  );

  const activeChat = chats?.find((c) => c._id === activeChatId) ?? null;

  const handleNewChat = async () => {
    try {
      const id = await createChat({ title: "New chat"});
      setActiveChatId(id);
      setSidebarOpen(false);
    } catch {
      toast.error("Could not create a new chat. Try again.");
    }
  };

  const handleSend = async (text: string) => {
    let chatId = activeChatId;
    try {
      if (!chatId) {
        chatId = await createChat({ title: "New chat" });
        setActiveChatId(chatId);
      }
      setPending(true);
      await appendUser({ chatId, content: text });
      const result = await runAi({ chatId });
      const learned = (result as { learnedSkillName?: string | null } | null)
        ?.learnedSkillName;
      if (learned) {
        toast.success(`🧠 Learned new skill: ${learned}`, {
          description: "It's now in your skill picker for future chats.",
        });
      }
      const builtId = (result as { builtArtifactId?: string | null } | null)
        ?.builtArtifactId;
      const builtProject = (
        result as { builtProjectId?: string | null } | null
      )?.builtProjectId;
      if (builtProject) {
        setOpenProjectId(builtProject);
      } else if (builtId) {
        setOpenArtifactId(builtId);
      }
    } catch {
      toast.error("Something went wrong. Please try again.");
    } finally {
      setPending(false);
      // The action clears its own stage on success; do it here too so a failed
      // request never leaves the progress trace stuck on screen.
      if (chatId) {
        void clearStage({ chatId }).catch(() => {});
      }
    }
  };

  const handleRename = async (id: Id<"chats">, title: string) => {
    try {
      await renameChat({ chatId: id, title });
    } catch {
      toast.error("Rename failed.");
    }
  };

  const handlePickSkill = async (skillId: string) => {
    if (!activeChatId) {
      try {
        const id = await createChat({ title: "New chat", skill: skillId });
        setActiveChatId(id);
      } catch {
        toast.error("Could not start a chat with that skill.");
      }
      return;
    }
    try {
      await setSkill({ chatId: activeChatId, skill: skillId });
    } catch {
      toast.error("Could not switch skill.");
    }
  };

  const handleDelete = async (id: Id<"chats">) => {
    try {
      await deleteChat({ chatId: id });
      if (activeChatId === id) {
        const rest = (chats ?? []).filter((c) => c._id !== id);
        setActiveChatId(rest[0]?._id ?? null);
  }
      toast("Chat deleted");
    } catch {
      toast.error("Delete failed.");
    }
  };

  return (
    <div className="flex h-screen overflow-hidden bg-background text-foreground">
      <ChatSidebar
        chats={chats}
        activeChatId={activeChatId}
        onSelect={(id) => {
          setActiveChatId(id);
          setSidebarOpen(false);
        }}
        onNewChat={handleNewChat}
        onRename={handleRename}
        onDelete={handleDelete}
        open={sidebarOpen}
        onOpenChange={setSidebarOpen}
      />

      <div className="flex min-w-0 flex-1 flex-col">
        {/* Mobile top bar */}
        <div className="flex h-12 items-center gap-2 border-b border-border/60 px-3 md:hidden">
          <Button
            variant="ghost"
            size="icon"
            className="size-8 cursor-pointer"
            onClick={() => setSidebarOpen(true)}
          >
            <PanelLeft className="size-4" />
          </Button>
          <div className="flex items-center gap-2">
            <Flame className="size-4 text-primary" />
            <span className="text-sm font-bold tracking-tight">Forje</span>
          </div>
          </div>

        <div className="flex min-h-0 flex-1">
          <ChatView
            chat={activeChat}
            messages={messages}
            pending={pending}
            stage={activeChat?.stage ?? null}
            customSkills={customSkills ?? []}
            onSend={(text) => void handleSend(text)}
            onPickSkill={(skillId) => void handlePickSkill(skillId)}
            onOpenArtifact={setOpenArtifactId}
            onOpenProject={setOpenProjectId}
            onOpenMemory={() => setMemoryOpen(true)}
            onOpenSchedules={() => setSchedulesOpen(true)}
          />
          {/* Built app (multi-file, with a backend) — wins over the tool panel */}
          {openProjectId ? (
            <>
              <div className="hidden w-[46%] max-w-2xl min-w-[380px] shrink-0 lg:block">
                <ProjectPanel
                  project={projects?.find((p) => p._id === openProjectId) ?? null}
                  onClose={() => setOpenProjectId(null)}
                  onOpenProject={(id) => setOpenProjectId(id)}
                  className="h-full"
                />
              </div>
              <div className="fixed inset-0 z-50 lg:hidden">
                <div
                  className="absolute inset-0 bg-background/80 backdrop-blur-sm"
                  onClick={() => setOpenProjectId(null)}
                />
                <div className="absolute inset-y-0 right-0 w-full max-w-md">
                  <ProjectPanel
                    project={projects?.find((p) => p._id === openProjectId) ?? null}
                    onClose={() => setOpenProjectId(null)}
                    onOpenProject={(id) => setOpenProjectId(id)}
                    className="h-full"
                  />
                </div>
              </div>
            </>
          ) : openArtifactId ? (
            <>
              <div className="hidden w-[46%] max-w-2xl min-w-[380px] shrink-0 lg:block">
                <ArtifactPanel
                  artifact={artifacts?.find((a) => a._id === openArtifactId) ?? null}
                  onClose={() => setOpenArtifactId(null)}
                  className="h-full"
                />
              </div>
              <div className="fixed inset-0 z-50 lg:hidden">
                <div
                  className="absolute inset-0 bg-background/80 backdrop-blur-sm"
                  onClick={() => setOpenArtifactId(null)}
                />
                <div className="absolute inset-y-0 right-0 w-full max-w-md">
                  <ArtifactPanel
                    artifact={artifacts?.find((a) => a._id === openArtifactId) ?? null}
                    onClose={() => setOpenArtifactId(null)}
                    className="h-full"
                  />
                </div>
              </div>
            </>
          ) : null}
        </div>
      </div>

      <MemoryPanel open={memoryOpen} onOpenChange={setMemoryOpen} />
      <SchedulesPanel
        open={schedulesOpen}
        onOpenChange={setSchedulesOpen}
        onOpenChat={(chatId) => {
          setActiveChatId(chatId);
          setSchedulesOpen(false);
          setSidebarOpen(false);
        }}
      />
    </div>
  );
}
