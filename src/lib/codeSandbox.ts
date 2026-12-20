/**
 * Sandbox strategy:
 * - If CODE_SANDBOX_URL (or SANDBOX_SERVICE_URL) is set, code runs through that
 *   third-party service (POST { code, language, stdin, timeoutMs }).
 * - Otherwise we fall back to a local child process (node/python3) with a
 *   hard timeout. This is NOT a security boundary; it exists so dev and tests
 *   work without an external service. Set CODE_SANDBOX_URL in production.
 */
import { spawn } from "node:child_process";

export type SandboxLanguage = "javascript" | "js" | "typescript" | "ts" | "python" | "py";

export interface SandboxRunOptions {
  code: string;
  language?: SandboxLanguage;
  timeoutMs?: number;
  stdin?: string;
  env?: Record<string, string>;
  serviceUrl?: string;
  apiKey?: string;
}

export interface SandboxRunResult {
  ok: boolean;
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  durationMs: number;
  engine: "local" | "service";
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_OUTPUT = 8_000;

function normalizeLanguage(lang?: SandboxLanguage): "js" | "py" {
  const t = (lang ?? "javascript").toLowerCase();
  if (t === "python" || t === "py") return "py";
  return "js";
}

function truncate(s: string): string {
  if (s.length <= MAX_OUTPUT) return s;
  return s.slice(0, MAX_OUTPUT) + "\n...[truncated]";
}

async function runViaService(
  opts: SandboxRunOptions,
  url: string,
  apiKey?: string,
): Promise<SandboxRunResult | null> {
  const started = Date.now();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      body: JSON.stringify({
        code: opts.code,
        language: normalizeLanguage(opts.language),
        stdin: opts.stdin ?? "",
        timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
      }),
      signal: AbortSignal.timeout((opts.timeoutMs ?? DEFAULT_TIMEOUT_MS) + 5_000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as {
      stdout?: string;
      stderr?: string;
      exitCode?: number | null;
      timedOut?: boolean;
      ok?: boolean;
    };
    return {
      ok: data.ok ?? (data.exitCode === 0 && !data.timedOut),
      stdout: truncate(String(data.stdout ?? "")),
      stderr: truncate(String(data.stderr ?? "")),
      exitCode: data.exitCode ?? null,
      timedOut: Boolean(data.timedOut),
      durationMs: Date.now() - started,
      engine: "service",
    };
  } catch {
    return null;
  }
}

function runLocal(opts: SandboxRunOptions): Promise<SandboxRunResult> {
  return new Promise((resolve) => {
    const started = Date.now();
    const lang = normalizeLanguage(opts.language);
    const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    const cmd = lang === "py" ? "python3" : "node";
    const args = lang === "py" ? ["-c", opts.code] : ["-e", opts.code];

    const child = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, ...(opts.env ?? {}) },
    });

    let stdout = "";
    let stderr = "";
    let timedOut = false;

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, timeoutMs);

    child.stdout.on("data", (d) => {
      stdout += String(d);
      if (stdout.length > MAX_OUTPUT * 2) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    });
    child.stderr.on("data", (d) => {
      stderr += String(d);
      if (stderr.length > MAX_OUTPUT * 2) {
        try {
          child.kill("SIGKILL");
        } catch {
          /* ignore */
        }
      }
    });

    if (opts.stdin) {
      try {
        child.stdin.write(opts.stdin);
      } catch {
        /* ignore */
      }
    }
    try {
      child.stdin.end();
    } catch {
      /* ignore */
    }

    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({
        ok: false,
        stdout: truncate(stdout),
        stderr: truncate(stderr || err.message),
        exitCode: null,
        timedOut: false,
        durationMs: Date.now() - started,
        engine: "local",
      });
    });

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        ok: !timedOut && code === 0,
        stdout: truncate(stdout),
        stderr: truncate(stderr),
        exitCode: code,
        timedOut,
        durationMs: Date.now() - started,
        engine: "local",
      });
    });
  });
}

export async function runSandboxedCode(
  opts: SandboxRunOptions | string,
): Promise<SandboxRunResult> {
  const normalized: SandboxRunOptions =
    typeof opts === "string" ? { code: opts } : opts;
  if (!normalized.code || !normalized.code.trim()) {
    return {
      ok: false,
      stdout: "",
      stderr: "code is required",
      exitCode: null,
      timedOut: false,
      durationMs: 0,
      engine: "local",
    };
  }

  const serviceUrl =
    normalized.serviceUrl ?? process.env.CODE_SANDBOX_URL ?? process.env.SANDBOX_SERVICE_URL;
  const apiKey =
    normalized.apiKey ?? process.env.CODE_SANDBOX_API_KEY ?? process.env.SANDBOX_API_KEY;

  if (serviceUrl) {
    const svc = await runViaService(normalized, serviceUrl, apiKey);
    if (svc) return svc;
  }
  return runLocal(normalized);
}

// Aliases for discoverability.
export const runInSandbox = runSandboxedCode;
export const executeSandboxed = runSandboxedCode;
export const runSandboxed = runSandboxedCode;
export const sandboxRun = runSandboxedCode;
export const executeSandboxedCode = runSandboxedCode;
