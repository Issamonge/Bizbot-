import { getAuthUserId } from "@convex-dev/auth/server";
import { ApiKeys } from "convex-api-keys";
import { v } from "convex/values";
import { components } from "./_generated/api.js";
import type { Id } from "./_generated/dataModel";
import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";

/** Server-side client for the convex-api-keys component. */
export const apiKeys = new ApiKeys<{ namespace: string }>(components.apiKeys);

/** Each user's keys live in their own namespace. */
function ownerNamespace(userId: Id<"users">): string {
  return `user:${userId}`;
}

/** Require a signed-in user. Throws when the caller is not signed in. */
async function requireUserId(ctx: QueryCtx | MutationCtx): Promise<Id<"users">> {
  const userId = await getAuthUserId(ctx);
  if (userId === null) throw new Error("Not signed in");
  return userId;
}

/** True only when the signed-in user owns the key. */
async function ownsKey(
  ctx: QueryCtx | MutationCtx,
  userId: Id<"users">,
  keyId: string,
): Promise<boolean> {
  let key;
  try {
    key = await apiKeys.getKey(ctx, { keyId });
  } catch {
    // A malformed key id is not a key the user owns.
    return false;
  }
  if (!key.ok) return false;
  return (
    key.namespace === ownerNamespace(userId) &&
    key.metadata?.userId === userId
  );
}

const MAX_NAME_LENGTH = 100;
const MAX_PERMISSIONS = 20;
const MAX_PERMISSION_LENGTH = 50;
const MAX_PAGE_SIZE = 100;

/** Create a new API key for the signed-in user. The token is shown only once. */
export const create = mutation({
  args: {
    name: v.string(),
    permissions: v.optional(v.record(v.string(), v.array(v.string()))),
    ttlMs: v.optional(v.number()),
    idleTimeoutMs: v.optional(v.number()),
  },
  handler: async (ctx, { name, permissions, ttlMs, idleTimeoutMs }) => {
    const userId = await requireUserId(ctx);

    const trimmed = name.trim();
    if (!trimmed) throw new Error("Enter a name for the API key.");
    if (trimmed.length > MAX_NAME_LENGTH) {
      throw new Error(`API key name must be ${MAX_NAME_LENGTH} characters or less.`);
    }

    if (permissions) {
      for (const [group, scopes] of Object.entries(permissions)) {
        if (!group.trim() || group.length > MAX_PERMISSION_LENGTH) {
          throw new Error("Permission group name is not valid.");
        }
        if (scopes.length > MAX_PERMISSIONS) {
          throw new Error("Too many permission values in one group.");
        }
        for (const scope of scopes) {
          if (!scope.trim() || scope.length > MAX_PERMISSION_LENGTH) {
            throw new Error("Permission value is not valid.");
          }
        }
      }
    }

    if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
      throw new Error("Expiry time must be a positive number.");
    }
    if (
      idleTimeoutMs !== undefined &&
      (!Number.isFinite(idleTimeoutMs) || idleTimeoutMs <= 0)
    ) {
      throw new Error("Idle timeout must be a positive number.");
    }

    return await apiKeys.create(ctx, {
      name: trimmed,
      namespace: ownerNamespace(userId),
      permissions,
      metadata: { userId },
      ttlMs: ttlMs ?? null,
      idleTimeoutMs: idleTimeoutMs ?? null,
    });
  },
});

/** List the signed-in user's API keys. The component groups by status. */
export const list = query({
  args: {
    numItems: v.optional(v.number()),
    cursor: v.optional(v.union(v.string(), v.null())),
    order: v.optional(v.union(v.literal("asc"), v.literal("desc"))),
  },
  handler: async (ctx, { numItems, cursor, order }) => {
    const userId = await requireUserId(ctx);
    const size = Math.min(
      MAX_PAGE_SIZE,
      Math.max(1, Math.floor(numItems ?? 20)),
    );

    return await apiKeys.listKeys(ctx, {
      namespace: ownerNamespace(userId),
      order: order ?? "desc",
      paginationOpts: { numItems: size, cursor: cursor ?? null },
    });
  },
});

/**
 * Check a token and confirm it belongs to the signed-in user. Does not update
 * lastUsedAt, so idle timeout tracking stays separate.
 */
export const validate = query({
  args: { token: v.string() },
  handler: async (ctx, { token }) => {
    const userId = await requireUserId(ctx);
    const result = await apiKeys.validate(ctx, { token });
    if (!result.ok) return result;
    if (
      result.namespace !== ownerNamespace(userId) ||
      result.metadata?.userId !== userId
    ) {
      return { ok: false as const, reason: "not_found" as const };
    }
    return result;
  },
});

/** Rotate a key. The old key stops working; the new token is shown only once. */
export const refresh = mutation({
  args: {
    keyId: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, { keyId, reason }) => {
    const userId = await requireUserId(ctx);
    if (!(await ownsKey(ctx, userId, keyId))) {
      throw new Error("API key not found");
    }
    return await apiKeys.refresh(ctx, {
      keyId,
      reason: reason?.trim().slice(0, 200) || undefined,
    });
  },
});

/** Revoke a key. It stops working immediately. */
export const revoke = mutation({
  args: {
    keyId: v.string(),
    reason: v.optional(v.string()),
  },
  handler: async (ctx, { keyId, reason }) => {
    const userId = await requireUserId(ctx);
    if (!(await ownsKey(ctx, userId, keyId))) {
      throw new Error("API key not found");
    }
    return await apiKeys.invalidate(ctx, {
      keyId,
      reason: reason?.trim().slice(0, 200) || undefined,
      metadata: { revokedBy: userId },
    });
  },
});
