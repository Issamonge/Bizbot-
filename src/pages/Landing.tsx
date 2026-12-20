import { useAuth } from "@/hooks/use-auth";
import { SKILLS } from "@/lib/skills";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { motion } from "framer-motion";
import {
  ArrowRight,
  Check,
  Flame,
  FlaskConical,
  Menu,
  MessageSquare,
  Sparkles,
  X,
  Zap,
} from "lucide-react";
import { useState } from "react";
import { Link, useNavigate } from "react-router";

const container = {
  hidden: {},
  show: { transition: { staggerChildren: 0.08 } },
};
const item = {
  hidden: { opacity: 0, y: 18 },
  show: { opacity: 1, y: 0, transition: { duration: 0.5, ease: "easeOut" as const } },
};

export default function Landing() {
  const { isAuthenticated } = useAuth();
  const navigate = useNavigate();
  const [menuOpen, setMenuOpen] = useState(false);

  const dashboardHref = isAuthenticated ? "/dashboard" : "/auth";

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Navbar */}
      <header className="sticky top-0 z-50 border-b border-border/60 bg-background/85 backdrop-blur-md">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center justify-between px-4">
          <Link to="/" className="flex items-center gap-2">
            <span className="flex size-8 items-center justify-center rounded-lg bg-primary/15">
              <Flame className="size-5 text-primary" />
            </span>
            <span className="text-lg font-bold tracking-tight">Forje</span>
          </Link>

          <nav className="hidden items-center gap-6 text-sm text-muted-foreground md:flex">
            <a href="#skills" className="hover:text-foreground transition-colors">Skills</a>
            <a href="#how" className="hover:text-foreground transition-colors">How it works</a>
            <a href="#stories" className="hover:text-foreground transition-colors">Stories</a>
            <a href="#pricing" className="hover:text-foreground transition-colors">Pricing</a>
          </nav>

          <div className="hidden items-center gap-2 md:flex">
            {isAuthenticated ? (
              <Button className="cursor-pointer" onClick={() => navigate("/dashboard")}>
                Open workspace
                <ArrowRight className="size-4" />
              </Button>
            ) : (
              <>
                <Button variant="ghost" className="cursor-pointer" onClick={() => navigate("/auth")}>
                  Sign in
                </Button>
                <Button className="cursor-pointer" onClick={() => navigate("/auth")}>
                  Start free
                  <ArrowRight className="size-4" />
                </Button>
              </>
            )}
          </div>

          <button
            className="cursor-pointer rounded-md p-2 md:hidden"
            onClick={() => setMenuOpen((v) => !v)}
            aria-label="Toggle menu"
          >
            {menuOpen ? <X className="size-5" /> : <Menu className="size-5" />}
          </button>
        </div>
        {menuOpen && (
          <div className="border-t border-border/60 bg-background px-4 py-3 md:hidden">
            <div className="flex flex-col gap-2 text-sm">
              <a href="#skills" onClick={() => setMenuOpen(false)} className="py-1.5 text-muted-foreground">Skills</a>
              <a href="#how" onClick={() => setMenuOpen(false)} className="py-1.5 text-muted-foreground">How it works</a>
              <a href="#pricing" onClick={() => setMenuOpen(false)} className="py-1.5 text-muted-foreground">Pricing</a>
              <Button className="mt-1 cursor-pointer" onClick={() => navigate(dashboardHref)}>
                {isAuthenticated ? "Open workspace" : "Start free"}
              </Button>
            </div>
          </div>
        )}
      </header>

      {/* Hero */}
      <section className="forje-grid relative overflow-hidden">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center px-4 pb-20 pt-20 text-center md:pt-28">
          <motion.div variants={container} initial="hidden" animate="show" className="flex flex-col items-center">
            <motion.div variants={item}>
              <Badge variant="outline" className="gap-1.5 rounded-full border-primary/40 bg-primary/10 px-3 py-1 text-primary">
                <Sparkles className="size-3.5" />
                Your AI teammate for work
              </Badge>
            </motion.div>

            <motion.h1
              variants={item}
              className="mt-6 max-w-3xl text-4xl font-bold leading-[1.1] tracking-tight sm:text-5xl md:text-6xl"
            >
              Hire the AI teammate that{" "}
              <span className="forje-glow-text">never clocks out</span>
            </motion.h1>

            <motion.p
              variants={item}
              className="mt-5 max-w-xl text-base leading-relaxed text-muted-foreground sm:text-lg"
            >
              Forje puts a full team at your fingertips — an analyst, a marketer,
              a closer, an engineer. One chat, every skill. And when you need a
              tool or an app, Forje doesn't hand you code: it plans the build,
              writes it, writes tests for it, runs them, fixes what fails, and
              only then ships it.
            </motion.p>

            <motion.div variants={item} className="mt-8 flex w-full flex-col items-center gap-3 sm:w-auto sm:flex-row">
              <Button
                size="lg"
                className="w-full cursor-pointer px-7 text-base sm:w-auto"
                onClick={() => navigate(dashboardHref)}
              >
                Start forging free
                <ArrowRight className="size-4" />
              </Button>
              <Button
                size="lg"
                variant="outline"
                className="w-full cursor-pointer px-7 text-base sm:w-auto"
                onClick={() => {
                  document.getElementById("skills")?.scrollIntoView({ behavior: "smooth" });
                }}
              >
                See every skill
              </Button>
            </motion.div>

            <motion.p variants={item} className="mt-4 text-xs text-muted-foreground">
              No credit card required · Guest mode available
            </motion.p>
          </motion.div>

          {/* Chat mockup */}
          <motion.div
            initial={{ opacity: 0, y: 32 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ delay: 0.35, duration: 0.6, ease: "easeOut" }}
            className="mt-16 w-full max-w-2xl"
          >
            <div className="rounded-2xl border border-border/70 bg-card/90 p-3 backdrop-blur">
              <div className="mb-2 flex items-center gap-1.5 px-1">
                <span className="size-2.5 rounded-full bg-destructive/70" />
                <span className="size-2.5 rounded-full bg-chart-4/70" />
                <span className="size-2.5 rounded-full bg-chart-2/70" />
                <span className="ml-2 text-[10px] text-muted-foreground">forje — work chat</span>
              </div>
              <div className="space-y-3 rounded-xl bg-background/70 p-4 text-left">
                <div className="flex justify-end">
                  <div className="max-w-[80%] rounded-2xl rounded-br-md bg-primary px-3.5 py-2 text-xs sm:text-sm text-primary-foreground">
                    I need a launch plan for my bakery next month
                  </div>
                </div>
                <div className="flex justify-start">
                  <div className="flex max-w-[85%] gap-2">
                    <span className="mt-1 flex size-6 shrink-0 items-center justify-center rounded-md bg-primary/15">
                      <Flame className="size-3.5 text-primary" />
                    </span>
                    <div className="rounded-2xl rounded-tl-md border border-border/60 bg-card px-3.5 py-2 text-xs leading-relaxed sm:text-sm">
                      <strong>Week 1 — Foundations.</strong> Lock the menu, photograph 8 hero items,
                      set up pre-orders. <strong>Week 2 — Buzz.</strong> Local micro-influencers + a
                      "first 50 orders" offer.{" "}
                      <strong>Week 3 — Launch.</strong> Soft open Thursday, full push Saturday…
                    </div>
                  </div>
                </div>
                <div className="flex items-center gap-2 pl-1 text-[11px] text-muted-foreground">
                  <span className="flex size-6 items-center justify-center rounded-md bg-primary/15">
                    <Flame className="size-3.5 text-primary forje-flicker" />
                  </span>
                  Drafting your pricing sheet…
                </div>
              </div>
            </div>
          </motion.div>
        </div>
      </section>

      {/* Skills grid */}
      <section id="skills" className="border-t border-border/60 py-20">
        <div className="mx-auto w-full max-w-6xl px-4">
          <motion.div
            variants={container}
            initial="hidden"
            whileInView="show"
            viewport={{ once: true, margin: "-80px" }}
          >
            <motion.div variants={item} className="mx-auto max-w-2xl text-center">
              <Badge variant="outline" className="rounded-full border-primary/40 bg-primary/10 text-primary">
                {SKILLS.length} skills, one teammate
              </Badge>
              <h2 className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">
                A whole team, <span className="forje-glow-text">on demand</span>
              </h2>
              <p className="mt-3 text-muted-foreground">
                Switch skills mid-chat or let Forje route your request automatically.
              </p>
            </motion.div>

            <div className="mt-12 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {SKILLS.map((s) => (
                <motion.div
                  key={s.id}
                  variants={item}
                  className="group rounded-xl border border-border/70 bg-card p-5 transition-all hover:border-primary/50 hover:bg-accent/30"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex size-10 items-center justify-center rounded-lg bg-primary/10 text-xl transition-transform group-hover:scale-110">
                      {s.emoji}
                    </span>
                    <div>
                      <p className="text-sm font-semibold tracking-tight">{s.name}</p>
                      <p className="text-xs text-muted-foreground">{s.tagline}</p>
                    </div>
                  </div>
                  <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
                    {s.description}
                  </p>
                </motion.div>
              ))}
            </div>
          </motion.div>
        </div>
      </section>

      {/* How it works */}
      <section id="how" className="border-t border-border/60 py-20">
        <div className="mx-auto w-full max-w-6xl px-4">
          <motion.div
            variants={container}
            initial="hidden"
            whileInView="show"
            viewport={{ once: true, margin: "-80px" }}
            className="grid gap-10 lg:grid-cols-2 lg:items-center"
          >
            <div>
              <motion.div variants={item}>
                <Badge variant="outline" className="rounded-full border-primary/40 bg-primary/10 text-primary">
                  How it works
                </Badge>
                <h2 className="mt-4 text-3xl font-bold tracking-tight sm:text-4xl">
                  From prompt to plan in seconds
                </h2>
              </motion.div><motion.ol variants={container} className="mt-8 space-y-6">
                {[
                  {
                    icon: MessageSquare,
                    title: "Say what you need",
                    text: "Type it like you'd say it. Forje figures out which skill fits — or you pick one.",
                  },
                  {
                    icon: Zap,
                    title: "It thinks like a specialist",
                    text: "Each skill has its own expert playbook, so answers come back structured, not generic.",
                  },
                  {
                    icon: FlaskConical,
                    title: "It builds, then proves it",
                    text: "Plan → build → write tests → run them → fix what fails. You see the checklist of exactly what it verified.",
                  },
                  {
                    icon: Check,
                    title: "Ship the output",
                    text: "Copy the plan, the email, the contract draft — or open the app it built, with your data already saved.",
                  },
                ].map((step, i) => (
                  <motion.li key={step.title} variants={item} className="flex gap-4">
                    <div className="flex flex-col items-center">
                      <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                        <step.icon className="size-5" />
                      </span>
                      {i < 3 && <span className="mt-1 h-full w-px flex-1 bg-border" />}
                    </div>
                    <div className="pb-2">
                      <p className="text-sm font-semibold">
                        <span className="text-primary">{i + 1}. </span>
                        {step.title}
                      </p>
                      <p className="mt-1 text-sm leading-relaxed text-muted-foreground">
                        {step.text}
                      </p>
                    </div>
                  </motion.li>
                ))}
              </motion.ol>
            </div>

            <motion.div variants={item} className="rounded-2xl border border-border/70 bg-card p-6">
              <div className="forje-ember-line mb-6" />
              <div className="space-y-5">
                {[
                  ["📊", "Churn analysis", "Flagged the annual-plan gap and proposed a win-back offer"],
                  ["📣", "Ad variants", "3 angles ready for A/B testing this week"],
                  ["🧪", "Client CRM app", "6 files · 7/7 self-written tests passing"],
                  ["🤝", "Cold outreach", "Personalized sequence for 40 local gyms"],
                ].map(([emoji, title, sub]) => (
                  <div key={title} className="flex items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-lg">
                      {emoji}
                    </span>
                    <div>
                      <p className="text-sm font-medium">{title}</p>
                      <p className="text-xs text-muted-foreground">{sub}</p>
                    </div>
                    <Check className="ml-auto mt-1 size-4 shrink-0 text-chart-2" />
                  </div>
                ))}
              </div>
            </motion.div>
          </motion.div>
        </div>
      </section>

      {/* Stories */}
      <section id="stories" className="border-t border-border/60 py-20">
        <div className="mx-auto w-full max-w-6xl px-4">
          <motion.div
            variants={container}
            initial="hidden"
            whileInView="show"
            viewport={{ once: true, margin: "-80px" }}
          >
            <motion.h2
              variants={item}
              className="text-center text-3xl font-bold tracking-tight sm:text-4xl"
            >
              Builders who <span className="forje-glow-text">stopped hiring</span> and started forging
            </motion.h2>
            <div className="mt-12 grid gap-4 md:grid-cols-3">
              {[
                {
                  quote:
                    "I asked for a pricing model and got a spreadsheet-grade breakdown with scenarios. My accountant nodded.",
                  name: "Maya R.",
                  role: "Cafe owner",
                  emoji: "☕",
                },
                {
                  quote:
                    "The sales skill wrote outreach that actually gets replies. Booked 6 demos in week one.",
                  name: "Dev T.",
                  role: "Agency founder",
                  emoji: "🚀",
                },
                {
                  quote:
                    "It drafted my ToS, then critiqued my pricing page. Two specialists, one subscription.",
                  name: "Lena K.",
                  role: "Indie app builder",
                  emoji: "🛠️",
                },
              ].map((t) => (
                <motion.figure
                  key={t.name}
                  variants={item}
                  className="rounded-xl border border-border/70 bg-card p-6"
                >
                  <div className="flex gap-0.5 text-primary">
                    {Array.from({ length: 5 }).map((_, i) => (
                      <Flame key={i} className="size-3.5 fill-current" />
                    ))}
                  </div>
                  <blockquote className="mt-3 text-sm leading-relaxed">
                    “{t.quote}”
                  </blockquote>
                  <figcaption className="mt-4 flex items-center gap-2 text-xs text-muted-foreground">
                    <span className="text-base">{t.emoji}</span>
                    <span className="font-medium text-foreground">{t.name}</span>· {t.role}
                  </figcaption>
                </motion.figure>
              ))}
            </div>
          </motion.div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="border-t border-border/60 py-20">
        <div className="mx-auto w-full max-w-6xl px-4">
          <motion.div
            variants={container}
            initial="hidden"
            whileInView="show"
            viewport={{ once: true, margin: "-80px" }}
          >
            <motion.div variants={item} className="mx-auto max-w-xl text-center">
              <h2 className="text-3xl font-bold tracking-tight sm:text-4xl">
                Simple pricing, <span className="forje-glow-text">serious leverage</span>
              </h2>
              <p className="mt-3 text-muted-foreground">
                Start free. Upgrade when Forje is already saving you hours.
              </p>
            </motion.div>

            <div className="mx-auto mt-12 grid max-w-3xl gap-4 md:grid-cols-2">
              <motion.div variants={item} className="rounded-2xl border border-border/70 bg-card p-6">
                <p className="text-sm font-semibold">Starter</p>
                <p className="mt-2 text-4xl font-bold tracking-tight">
                  Free
                </p>
                <ul className="mt-5 space-y-2.5 text-sm text-muted-foreground">
                  {[
                    `All ${SKILLS.length} skills`,
                    "Builds working tools on request",
                    "Multi-file apps with a real, saving backend",
                    "Remembers your business, so you never repeat yourself",
                    "Saved & searchable history",
                    "Guest mode — no signup",
                  ].map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <Check className="mt-0.5 size-4 shrink-0 text-primary" />
                      {f}
                    </li>
                  ))}
                </ul>
                <Button
                  variant="outline"
                  className="mt-6 w-full cursor-pointer"
                  onClick={() => navigate(dashboardHref)}
                >
                  Start now
                </Button>
              </motion.div>

              <motion.div
                variants={item}
                className="relative rounded-2xl border border-primary/60 bg-card p-6"
              >
                <Badge className="absolute -top-2.5 left-6 bg-primary text-primary-foreground">
                  Most popular
                </Badge>
                <p className="text-sm font-semibold">Pro</p>
                <p className="mt-2 text-4xl font-bold tracking-tight">
                  $19<span className="text-base font-normal text-muted-foreground">/mo</span>
                </p>
                <ul className="mt-5 space-y-2.5 text-sm text-muted-foreground">
                  {[
                    "Everything in Starter",
                    "Priority responses",
                    "Unlimited client + project memory",
                    "Early access to new skills",
                  ].map((f) => (
                    <li key={f} className="flex items-start gap-2">
                      <Check className="mt-0.5 size-4 shrink-0 text-primary" />
                      {f}
                    </li>
                  ))}
                </ul>
                <Button className="mt-6 w-full cursor-pointer" onClick={() => navigate(dashboardHref)}>
                  Go Pro
                  <ArrowRight className="size-4" />
                </Button>
              </motion.div>
            </div>
            <p className="mt-4 text-center text-xs text-muted-foreground">
              Billing is coming soon — Starter is fully usable today.
            </p>
          </motion.div>
        </div>
      </section>

      {/* Final CTA */}
      <section className="forje-grid border-t border-border/60 py-24">
        <motion.div
          initial={{ opacity: 0, y: 20 }}
          whileInView={{ opacity: 1, y: 0 }}
          viewport={{ once: true }}
          transition={{ duration: 0.5 }}
          className="mx-auto flex w-full max-w-2xl flex-col items-center px-4 text-center"
        >
          <span className="forje-flicker flex size-14 items-center justify-center rounded-2xl bg-primary/15">
            <Flame className="size-7 text-primary" />
          </span>
          <h2 className="mt-6 text-3xl font-bold tracking-tight sm:text-4xl">
            The forge is lit. Bring the work.
          </h2>
          <p className="mt-3 max-w-md text-muted-foreground">
            Your first chat takes 10 seconds. No credit card, no onboarding call.
          </p>
          <Button
            size="lg"
            className="mt-8 cursor-pointer px-8 text-base"
            onClick={() => navigate(dashboardHref)}
          >
            Start forging free
            <ArrowRight className="size-4" />
          </Button>
        </motion.div>
      </section>

      {/* Footer */}
      <footer className="border-t border-border/60 py-8">
        <div className="mx-auto flex w-full max-w-6xl flex-col items-center justify-between gap-4 px-4 sm:flex-row">
          <div className="flex items-center gap-2">
            <Flame className="size-4 text-primary" />
            <span className="text-sm font-bold tracking-tight">Forje</span>
            <span className="text-xs text-muted-foreground">© 2026</span>
          </div>
          <div className="flex items-center gap-5 text-xs text-muted-foreground">
            <a href="#skills" className="hover:text-foreground transition-colors">Skills</a>
            <a href="#pricing" className="hover:text-foreground transition-colors">Pricing</a>
            <Link to="/auth" className="hover:text-foreground transition-colors">Sign in</Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
