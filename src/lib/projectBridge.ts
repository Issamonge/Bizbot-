import type { BridgeRequest } from "./dataBridge";

/** The subset of the Convex runner the host bridge needs. */
export type RunStoredFn = (args: {
  appKey: string;
  name: string;
  args: unknown;
}) => Promise<unknown>;

/**
 * Forward one bridge "call" request to the project's stored-function runner.
 *
 * Keeping this in its own module (instead of inlining it in the React
 * component) lets the forwarding be unit-tested without a browser. It throws
 * a readable error when the request has no function name, so the caller can
 * turn it into a bridge reply.
 */
export async function forwardBridgeCall(
  request: BridgeRequest,
  appKey: string,
  runFunction: RunStoredFn,
): Promise<unknown> {
  if (!request.name) {
    throw new Error("missing function name");
  }
  return runFunction({ appKey, name: request.name, args: request.args });
}