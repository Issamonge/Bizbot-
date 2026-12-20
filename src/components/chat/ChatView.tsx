import { Button } from "@/components/ui/button";
import { Markdown } from "@/components/chat/Markdown";
import { SKILLS, SKILL_GROUPS, getSkill } from "@/lib/skills";
import { Files, ListTree, Wrench } from "lucide-react";
import type { Doc } from "@/convex/_generated/dataModel";
import {
  ArrowUp,
  Brain,
  CalendarClock,
  ChevronDown,
  Flame,
  Loader2,
  Sparkles,
} from "lucide-react";
import { motion } from "framer-motion";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/utils";

type Chat = Doc<"chats">;
type Message = Doc<"messages">;

interface CustomSkillLite {
  _id: string;
  name: string;
  tagline: string;
  emoji?: string;
  version?: number;
}

interface ChatViewProps {
  chat: Chat | null;
  messages: Message[] | undefined;
  pending: boolean;
  /** Live step the builder agent is on: plan | build | test | review | repair. */
  stage?: string | null;
  customSkills: CustomSkillLite[];
  onSend: (text: string) => void;
  onPickSkill: (skillId: string) => void;
  onOpenArtifact: (artifactId: string) => void;
  onOpenProject: (projectId: string) => void;
  onOpenMemory: () => void;
  onOpenSchedules: () => void;
  onImproveSkill?: (id: string) => void;
}

/**
 * The builder agent's working trace. While a tool, site or app is being built
 * the user sees the same plan → build → test → review → fix loop the agent runs,
 * so a long build reads as progress instead of a frozen spinner.
 */
const AGENT_STEPS: Array<{ key: string; label: string; icon: string }> = [
  { key: "plan", label: "Planning the build", icon: "🧭" },
  { key: "build", label: "Building it", icon: "🛠️" },
  { key: "test", label: "Writing and running its tests", icon: "🧪" },
  { key: "review", label: "Reviewing against the plan", icon: "🔍" },
  { key: "repair", label: "Fixing what failed", icon: "🛠️" },
];

function AgentProgress({ stage }: { stage?: string | null }) {
  const activeIndex = AGENT_STEPS.findIndex((s) => s.key === stage);
  // No stage yet (routing / research / plain chat): show the generic trace so
  // the wait still feels alive.
  const current = activeIndex >= 0 ? activeIndex : 0;
  const building = stage !== null && stage !== undefined;

  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="my-3 flex justify-start"
    >
      <div className="flex max-w-[92%] gap-3">
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/15">
          <Loader2 className="size-4 animate-spin text-primary" />
        </div>
        <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-border/60 bg-card px-4 py-3">
          <p className="text-xs font-medium">
            {building
              ? `Building agent · ${AGENT_STEPS[current]!.label}…`
              : "Forje is working on it…"}
          </p>
          <ol className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
            {AGENT_STEPS.map((step, i) => (
              <li
                key={step.key}
                className={cn(
                  "flex items-center gap-1 text-[11px] transition-colors",
                  i === current
                    ? "font-medium text-primary"
                    : i < current
                      ? "text-muted-foreground line-through opacity-70"
                      : "text-muted-foreground/50",
                )}
              >
                <span aria-hidden>{step.icon}</span>
                {step.label}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </motion.div>
  );
}

export function ChatView({
  chat,
  messages,
  pending,
  stage,
  customSkills,
  onSend,
  onPickSkill,
  onOpenArtifact,
  onOpenProject,
  onOpenMemory,
  onOpenSchedules,
  onImproveSkill,
}: ChatViewProps) {
  const [draft, setDraft] = useState("");
  const [pickerOpen, setPickerOpen] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  const msgs = messages ?? [];
  const customActive = customSkills.find((s) => s._id === chat?.skill);
  const activeSkill = getSkill(chat?.skill);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [msgs.length, pending]);

  const submit = () => {
    const text = draft.trim();
    if (!text || pending) return;
    onSend(text);
    setDraft("");
  };

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      {/* Header */}
      <header className="flex h-12 shrink-0 items-center justify-between border-b border-border/60 px-3 md:px-4">
        <div className="flex min-w-0 items-center gap-2">
          <span className="text-base">{customActive?.emoji ?? activeSkill.emoji}</span>
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold tracking-tight">
              {chat?.title ?? "New chat"}
            </p>
          </div>
        </div>
        {/* Client memory — see and edit everything Forje remembers */}
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 cursor-pointer"
          title="What Forje remembers about you"
          onClick={onOpenMemory}
        >
          <Brain className="size-4 text-muted-foreground" />
        </Button>
        {/* Scheduled routines — see, pause, resume or delete them */}
        <Button
          variant="ghost"
          size="icon"
          className="size-8 shrink-0 cursor-pointer"
          title="Scheduled routines"
          onClick={onOpenSchedules}
        >
          <CalendarClock className="size-4 text-muted-foreground" />
        </Button>
        {/* Skill picker */}
        <div className="relative">
          <Button
            variant="outline"
            size="sm"
            className="cursor-pointer gap-1.5"
            onClick={() => setPickerOpen((v) => !v)}
          >
            <Sparkles className="size-3.5 text-primary" />
            <span className="hidden sm:inline">
              {customActive
                ? `${customActive.emoji ?? "🌐"} ${customActive.name}`
                : activeSkill.name}
            </span>
            <ChevronDown className="size-3" />
          </Button>
          {pickerOpen && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setPickerOpen(false)}
              />
              <div className="absolute right-0 top-9 z-50 w-72 rounded-xl border border-border bg-popover p-2 text-popover-foreground shadow-lg max-h-[70vh] overflow-y-auto">
                {SKILL_GROUPS.map((group) => (
                  <div key={group} className="mb-1">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                      {group}
                    </p>
                    {SKILLS.filter((s) => s.group === group).map((s) => (
                      <button
                        key={s.id}
                        className={cn(
                          "flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left cursor-pointer hover:bg-accent hover:text-accent-foreground",
                          !customActive && s.id === activeSkill.id && "bg-accent/60",
                        )}
                        onClick={() => {
                          onPickSkill(s.id);
                          setPickerOpen(false);
                        }}
                      >
                        <span>{s.emoji}</span>
                        <span className="min-w-0">
                          <span className="block text-xs font-medium">
                            {s.name}
                          </span>
                          <span className="block text-[11px] text-muted-foreground">
                            {s.tagline}
                          </span>
                        </span>
                      </button>
                    ))}
                  </div>
                ))}
                {customSkills.length > 0 && (
                  <div className="mb-1">
                    <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-primary">
                      Learned from the web
                    </p>
                    {customSkills.map((s) => (
                      <button
                        key={s._id}
                        className={cn(
                          "flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left cursor-pointer hover:bg-accent hover:text-accent-foreground",
                          customActive?._id === s._id && "bg-accent/60",
                        )}
                        onClick={() => {
                          onPickSkill(s._id);
                          setPickerOpen(false);
                        }}
                      >
                        <span>{s.emoji ?? "🌐"}</span>
                        <span className="min-w-0 flex-1">
                          <span className="block text-xs font-medium">
                            {s.name}
                            {s.version ? (
                              <span className="ml-1 text-[10px] text-muted-foreground">
                                v{s.version}
                              </span>
                            ) : null}
                          </span>
                          <span className="block text-[11px] text-muted-foreground">
                            {s.tagline}
                          </span>
                        </span>
                        {onImproveSkill && (
                          <span
                            role="button"
                            tabIndex={0}
                            className="shrink-0 cursor-pointer rounded p-1 text-muted-foreground hover:text-foreground"
                            title="Improve this skill"
                            onClick={(e) => {
                              e.stopPropagation();
                              onImproveSkill(s._id);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.stopPropagation();
                                onImproveSkill(s._id);
                              }
                            }}
                          >
                            ✨
                          </span>
                        )}
                      </button>
                    ))}
                  </div>
                )}
                <div className="border-t border-border/60 px-2 py-2">
                  <p className="text-[11px] leading-relaxed text-muted-foreground">
                    Need something new? Just ask — e.g. “act as my YouTube growth
                    strategist” — and Forje will research the web and learn it.
                  </p>
                </div>
              </div>
            </>
          )}
        </div>
      </header>

      {/* Messages */}
      <div className="flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-3xl px-3 py-4 md:px-6">
          {msgs.length === 0 && !pending && (
            <EmptyState
              skillName={activeSkill.name}
              skillEmoji={activeSkill.emoji}
              examples={activeSkill.examples}
              onExample={(ex) => onSend(ex)}
            />
          )}
          {msgs.map((m) => (
            <MessageBubble
              key={m._id}
              message={m}
              onOpenArtifact={onOpenArtifact}
              onOpenProject={onOpenProject}
            />
          ))}
          {pending && <AgentProgress stage={stage} />}
          <div ref={bottomRef} />
        </div>
      </div>

      {/* Composer */}
      <div className="shrink-0 border-t border-border/60 bg-background/80 p-3 md:p-4">
        <div className="mx-auto w-full max-w-3xl">
          <div className="relative">
            <textarea
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  submit();
                }
              }}
              placeholder={`Message Forje — ${
                customActive
                  ? customActive.tagline.toLowerCase()
                  : activeSkill.tagline.toLowerCase()
              }`}
              rows={1}
              className="min-h-[52px] w-full resize-none rounded-xl border border-input bg-card px-4 py-3 pr-12 text-sm outline-none ring-ring placeholder:text-muted-foreground focus-visible:ring-2"
            />
            <Button
              size="icon"
              className="absolute bottom-2 right-2 size-8 cursor-pointer"
              onClick={submit}
              disabled={!draft.trim() || pending}
            >
              <ArrowUp className="size-4" />
            </Button>
          </div>
          <p className="mt-1.5 text-center text-[10px] text-muted-foreground">
            Ask for a tool, app, website or chatbot — Forje builds it and verifies
            it works. It can make mistakes; check important info.
          </p>
        </div>
      </div>
    </div>
  );
}

function MessageBubble({
  message,
  onOpenArtifact,
  onOpenProject,
}: {
  message: Message;
  onOpenArtifact: (artifactId: string) => void;
  onOpenProject: (projectId: string) => void;
}) {
  if (message.role === "user") {
    return (
      <motion.div
        initial={{ opacity: 0, y: 6 }}
        animate={{ opacity: 1, y: 0 }}
        className="my-3 flex justify-end"
      >
        <div className="max-w-[85%] rounded-2xl rounded-br-md bg-primary px-4 py-2.5 text-sm leading-relaxed text-primary-foreground whitespace-pre-wrap">
          {message.content}
        </div>
      </motion.div>
    );
  }
  return (
    <motion.div
      initial={{ opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      className="my-3 flex justify-start"
    >
      <div
        className={cn(
          "flex max-w-[92%] gap-3",
          message.error && "text-destructive",
        )}
      >
        <div className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-md bg-primary/15">
          <Flame className="size-4 text-primary" />
        </div>
        <div className="min-w-0 flex-1 rounded-2xl rounded-tl-md border border-border/60 bg-card px-4 py-3">
          <Markdown content={message.content} />
          {message.trace && message.trace.length > 0 && (
            <TraceTimeline trace={message.trace} />
          )}
          {message.projectId && (
            <Button
              size="sm"
              className="mt-3 mr-2 cursor-pointer gap-2"
              onClick={() => onOpenProject(message.projectId!)}
            >
              <Files className="size-3.5" />
              Open app
            </Button>
          )}
          {message.artifactId && (
            <Button
              size="sm"
              className="mt-3 cursor-pointer gap-2"
              onClick={() => onOpenArtifact(message.artifactId!)}
            >
              <Wrench className="size-3.5" />
              Open tool
            </Button>
          )}
        </div>
      </div>
    </motion.div>
  );
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

/**
 * Step timeline of an acting run: every tool call, its input, its output and
 * how long it took. Parallel calls sit under one step.
 */
function TraceTimeline({
  trace,
}: {
  trace: NonNullable<Message["trace"]>;
}) {
  const totalMs = trace.reduce((sum, s) => sum + s.durationMs, 0);
  return (
    <details className="mt-3 rounded-xl border border-border/60 bg-background/40">
      <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-[11px] font-medium text-muted-foreground">
        <ListTree className="size-3.5" />
        Run trace · {trace.length} step{trace.length === 1 ? "" : "s"} ·{" "}
        {formatDuration(totalMs)}
      </summary>
      <ol className="space-y-2 border-t border-border/60 px-3 py-2">
        {trace.map((s, i) => (
          <li key={`${s.step}-${i}`} className="flex gap-2">
            <span
              className={cn(
                "mt-1.5 size-1.5 shrink-0 rounded-full",
                s.status === "ok" ? "bg-emerald-500" : "bg-destructive",
              )}
            />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px]">
                <span className="font-medium">Step {s.step}</span>
                <span className="text-muted-foreground">{s.label}</span>
                <span className="ml-auto tabular-nums text-[10px] text-muted-foreground">
                  {formatDuration(s.durationMs)}
                </span>
              </div>
              {s.detail && (
                <p className="mt-0.5 break-words text-[10px] text-muted-foreground">
                  {s.detail}
                </p>
              )}
              {s.calls && s.calls.length > 0 && (
                <ul className="mt-1 space-y-1">
                  {s.calls.map((c, ci) => (
                    <li
                      key={`${c.tool}-${ci}`}
                      className="rounded-md border border-border/50 px-2 py-1 text-[10px]"
                    >
                      <div className="flex items-center gap-1.5">
                        <span
                          className={cn(
                            "font-medium",
                            c.ok ? "text-foreground" : "text-destructive",
                          )}
                        >
                          {c.tool}
                        </span>
                        <span className="min-w-0 truncate text-muted-foreground">
                          {c.input}
                        </span>
                        <span className="ml-auto shrink-0 tabular-nums text-muted-foreground">
                          {formatDuration(c.durationMs)}
                        </span>
                      </div>
                      <p className="mt-0.5 break-words text-muted-foreground/90">
                        {c.output.slice(0, 240)}
                        {c.output.length > 240 ? "…" : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </li>
        ))}
      </ol>
    </details>
  );
}

function EmptyState({
  skillName,
  skillEmoji,
  examples,
  onExample,
}: {
  skillName: string;
  skillEmoji: string;
  examples: string[];
  onExample: (text: string) => void;
}) {
  return (
    <div className="flex flex-col items-center py-10 text-center">
      <div className="forje-flicker flex size-14 items-center justify-center rounded-2xl bg-primary/15 text-3xl">
        {skillEmoji}
      </div>
      <h2 className="mt-4 text-xl font-bold tracking-tight">
        {skillName} at your service
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        Pick a starter or type anything below.
      </p>
      <div className="mt-6 grid w-full gap-2 sm:grid-cols-2">
        {examples.map((ex) => (
          <button
            key={ex}
            className="cursor-pointer rounded-xl border border-border/70 bg-card px-4 py-3 text-left text-xs leading-relaxed transition-colors hover:border-primary/50 hover:bg-accent/40"
            onClick={() => onExample(ex)}
          >
            {ex}
          </button>
        ))}
      </div>
    </div>
  );
}
