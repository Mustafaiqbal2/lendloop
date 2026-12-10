import { v } from "convex/values";
import { internal } from "./_generated/api";
import { mutation, query } from "./_generated/server";
import { notFound, requireAdmin } from "./lib/auth";

export const users = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const users = await ctx.db.query("users").take(500);
    return await Promise.all(
      users.map(async (u) => ({
        _id: u._id,
        name: u.name,
        email: u.email,
        role: u.role,
        trustedLender: u.trustedLender,
        listings: (await ctx.db.query("tools").withIndex("by_owner", (q) => q.eq("ownerId", u._id)).collect()).length,
      })),
    );
  },
});

export const setTrustedLender = mutation({
  args: { userId: v.id("users"), trusted: v.boolean() },
  handler: async (ctx, { userId, trusted }) => {
    await requireAdmin(ctx);
    const user = await ctx.db.get(userId);
    if (!user) notFound("User not found.");
    await ctx.db.patch(userId, { trustedLender: trusted });
  },
});

/** Integration health: notifications that are retrying, failed or skipped, plus n8n-reported workflow errors. */
export const automationHealth = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const stuck = [
      ...(await ctx.db.query("outbox").withIndex("by_status", (q) => q.eq("status", "failed")).take(50)),
      ...(await ctx.db.query("outbox").withIndex("by_status", (q) => q.eq("status", "skipped")).take(50)),
      ...(await ctx.db.query("outbox").withIndex("by_status", (q) => q.eq("status", "pending")).take(50)),
    ].filter((o) => o.status !== "pending" || o.attempts > 0);
    const errors = await ctx.db
      .query("automationEvents")
      .withIndex("by_kind", (q) => q.eq("kind", "workflow_error"))
      .order("desc")
      .take(20);
    return {
      deliveries: stuck.map((o) => ({
        _id: o._id,
        type: o.type,
        status: o.status,
        attempts: o.attempts,
        lastError: o.lastError,
        createdAt: o._creationTime,
      })),
      workflowErrors: errors.map((e) => ({ _id: e._id, detail: e.detail, occurredAt: e.occurredAt })),
    };
  },
});

export const retryDelivery = mutation({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    await requireAdmin(ctx);
    await ctx.runMutation(internal.notifications.requeue, { outboxId });
  },
});
