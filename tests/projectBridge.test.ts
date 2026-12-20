import { describe, expect, test } from "bun:test";
import { forwardBridgeCall } from "../src/lib/projectBridge";
import type { BridgeRequest } from "../src/lib/dataBridge";

describe("forwardBridgeCall", () => {
  test("forwards name and args to runFunction and returns its result", async () => {
    type RunArgs = { appKey: string; name: string; args: unknown };
    const calls: RunArgs[] = [];
    const runFunction = async (args: RunArgs) => {
      calls.push(args);
      return { value: 7 };
    };
    const request: BridgeRequest = {
      id: "x",
      app: "bloom-42",
      op: "call",
      collection: "_fn",
      name: "double",
      args: { n: 4 },
    };
    const result = await forwardBridgeCall(request, "bloom-42", runFunction);
    expect(result).toEqual({ value: 7 });
    expect(calls).toEqual([{ appKey: "bloom-42", name: "double", args: { n: 4 } }]);
  });

  test("throws a readable error when the request has no function name", async () => {
    const runFunction = async () => 0;
    const request: BridgeRequest = {
      id: "x",
      app: "bloom-42",
      op: "call",
      collection: "_fn",
    };
    await expect(forwardBridgeCall(request, "bloom-42", runFunction)).rejects.toThrow(/missing function name/);
  });

  test("propagates errors from runFunction", async () => {
    const runFunction = async () => {
      throw new Error("boom");
    };
    const request: BridgeRequest = {
      id: "x",
      app: "bloom-42",
      op: "call",
      collection: "_fn",
      name: "double",
      args: {},
    };
    await expect(forwardBridgeCall(request, "bloom-42", runFunction)).rejects.toThrow(/boom/);
  });
});