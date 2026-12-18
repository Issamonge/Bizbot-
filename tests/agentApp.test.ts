import { describe, expect, test } from "bun:test";
import {
  AGENT_APP_GUIDANCE,
  AGENT_APP_PLAN_NOTE,
  isAgentAppRequest,
} from "../src/lib/agentApp";

describe("isAgentAppRequest", () => {
  test("detects explicit chatbot builds", () => {
    expect(isAgentAppRequest("build a chat bot like you")).toBe(true);
    expect(isAgentAppRequest("build me a chatbot")).toBe(true);
    expect(isAgentAppRequest("make a chatbot for my bakery")).toBe(true);
  });

  test("detects assistant / agent / copilot builds", () => {
    expect(isAgentAppRequest("make an AI assistant for my studio")).toBe(true);
    expect(isAgentAppRequest("create an agent that books appointments")).toBe(
      true,
    );
    expect(isAgentAppRequest("build a support copilot that answers tickets")).toBe(
      true,
    );
    expect(isAgentAppRequest("a concierge chatbot for my hotel")).toBe(true);
  });

  test("detects an action-first conversational app", () => {
    expect(
      isAgentAppRequest("build me something that answers customer emails"),
    ).toBe(true);
  });

  test("ignores non-agent builds", () => {
    expect(isAgentAppRequest("build a habit tracker")).toBe(false);
    expect(isAgentAppRequest("build a website for my bakery")).toBe(false);
    expect(isAgentAppRequest("make a task management dashboard")).toBe(false);
    expect(isAgentAppRequest("create an invoice generator")).toBe(false);
  });

  test('treats "a tool like you" as an agent request', () => {
    expect(isAgentAppRequest("I need a tool like you")).toBe(true);
    expect(isAgentAppRequest("build me something like ChatGPT")).toBe(true);
  });

  test("ignores definitional questions about assistants", () => {
    expect(isAgentAppRequest("what is an AI assistant?")).toBe(false);
    expect(isAgentAppRequest("how does a chatbot work")).toBe(false);
  });

  test("ignores empty input", () => {
    expect(isAgentAppRequest("")).toBe(false);
    expect(isAgentAppRequest("   ")).toBe(false);
  });
});

describe("agent prompt guidance", () => {
  test("guidance demands a real working chat, not a mockup", () => {
    expect(AGENT_APP_GUIDANCE).toContain("AGENT APP");
    expect(AGENT_APP_GUIDANCE).toMatch(/intent engine/i);
    expect(AGENT_APP_GUIDANCE).toMatch(/tool/i);
    expect(AGENT_APP_GUIDANCE).toMatch(/localStorage/);
    expect(AGENT_APP_GUIDANCE).toMatch(/no network/i);
  });

  test("plan note tells the planner to cover chat + memory", () => {
    expect(AGENT_APP_PLAN_NOTE).toContain("AGENT APP");
    expect(AGENT_APP_PLAN_NOTE).toMatch(/localStorage/);
  });
});