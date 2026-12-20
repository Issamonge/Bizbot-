/** Risk levels for acting tools. */
export type ToolRisk = "low" | "medium" | "high";

/** Default risk per tool id. Medium and high risk tools need approval. */
export const TOOL_RISK: Record<string, ToolRisk> = {
  web_search: "low",
  web_fetch: "medium",
  memory_search: "medium",
  memory_save: "medium",
  file_save: "medium",
  file_read: "low",
  file_list: "low",
  code_search: "low",
  file_edit: "high",
  delegate: "medium",
  plan: "low",
  schedule: "high",
  build_tool: "high",
};

/** Tools that can run without explicit user approval. */
export const AUTO_APPROVE_RISK: ToolRisk = "low";

export function toolRisk(tool: string): ToolRisk {
  const t = (tool ?? "").trim();
  return TOOL_RISK[t] ?? "medium";
}

export function requiresApproval(tool: string): boolean {
  return toolRisk(tool) !== "low";
}

export function riskRank(risk: ToolRisk): number {
  return risk === "low" ? 0 : risk === "medium" ? 1 : 2;
}

export interface ApprovalRequest {
  tool: string;
  input: string;
  risk: ToolRisk;
  reason: string;
}

export interface ApprovalDecision {
  approved: boolean;
  reason?: string;
}

export function buildApprovalRequest(tool: string, input: string): ApprovalRequest {
  const risk = toolRisk(tool);
  const reason =
    risk === "high"
      ? "This action can change or create persistent state."
      : "This action touches external data or saved state.";
  return { tool, input, risk, reason };
}

export function approvalPrompt(req: ApprovalRequest): string {
  return `${req.tool} (${req.risk} risk): ${req.input}\n${req.reason}`;
}

/** Partition tool calls into auto-run and approval-required groups. */
export function partitionApprovals<T extends { tool: string }>(
  calls: T[],
): { auto: T[]; pending: T[] } {
  const auto: T[] = [];
  const pending: T[] = [];
  for (const c of calls ?? []) {
    if (requiresApproval(c.tool)) pending.push(c);
    else auto.push(c);
  }
  return { auto, pending };
}

export function isHighRisk(tool: string): boolean {
  return toolRisk(tool) === "high";
}

export function isMediumRisk(tool: string): boolean {
  return toolRisk(tool) === "medium";
}
