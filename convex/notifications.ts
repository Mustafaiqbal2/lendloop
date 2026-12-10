// Convex -> n8n "request notification" delivery.
//
// Mutations never call n8n directly. They insert an outbox row and schedule
// `deliver` in the same transaction, so a status change and its notification
// either both happen or neither does. `deliver` signs the payload, POSTs it to
// the n8n webhook, and retries with backoff. Failures stay visible in the
// outbox (admin view) instead of disappearing.

import { v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { internalAction, internalMutation, internalQuery, type MutationCtx } from "./_generated/server";
import { SIGNATURE_HEADER, TIMESTAMP_HEADER, sign } from "./lib/signing";
import type { Infer } from "convex/values";
import { loanEventType } from "./schema";

export const MAX_ATTEMPTS = 5;
const BASE_BACKOFF_MS = 30_000;

type LoanEventType = Infer<typeof loanEventType>;

export async function enqueueLoanEvent(
  ctx: MutationCtx,
  loan: Doc<"loans">,
  type: LoanEventType,
  recipientId: Id<"users">,
) {
  const eventId = crypto.randomUUID();
  const outboxId = await ctx.db.insert("outbox", {
    eventId,
    type,
    loanId: loan._id,
    recipientId,
    status: "pending",
    attempts: 0,
  });
  await ctx.scheduler.runAfter(0, internal.notifications.deliver, { outboxId });
  return eventId;
}

/**
 * Builds the webhook body. Data minimization: the recipient's name + email
 * (needed to notify them), the other party's first name, the tool name and
 * dates. No user IDs, no other email addresses, no descriptions.
 */
export const payloadFor = internalQuery({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    const row = await ctx.db.get(outboxId);
    if (!row || row.status !== "pending") return null;
    const loan = await ctx.db.get(row.loanId);
    const recipient = await ctx.db.get(row.recipientId);
    if (!loan || !recipient) return null;
    const otherId = recipient._id === loan.lenderId ? loan.borrowerId : loan.lenderId;
    const other = await ctx.db.get(otherId);
    return {
      eventId: row.eventId,
      type: row.type,
      occurredAt: new Date(row._creationTime).toISOString(),
      loan: {
        id: loan._id,
        toolName: loan.toolName,
        startDate: loan.startDate,
        endDate: loan.endDate,
        status: loan.status,
      },
      recipient: { name: recipient.name, email: recipient.email },
      otherParty: { firstName: (other?.name ?? "A neighbor").split(" ")[0] },
    };
  },
});

export const deliver = internalAction({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    const payload = await ctx.runQuery(internal.notifications.payloadFor, { outboxId });
    if (!payload) return;

    const url = process.env.N8N_REQUEST_WEBHOOK_URL;
    const secret = process.env.N8N_WEBHOOK_SECRET;
    if (!url || !secret) {
      await ctx.runMutation(internal.notifications.markResult, {
        outboxId,
        ok: false,
        skipped: true,
        error: "N8N_REQUEST_WEBHOOK_URL / N8N_WEBHOOK_SECRET not set",
      });
      return;
    }

    const body = JSON.stringify(payload);
    const { timestamp, signature } = await sign(secret, body);
    let error: string | undefined;
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          [TIMESTAMP_HEADER]: timestamp,
          [SIGNATURE_HEADER]: signature,
          "X-LendLoop-Event-Id": payload.eventId,
        },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) error = `n8n responded ${res.status}`;
    } catch (e) {
      error = e instanceof Error ? e.message : String(e);
    }
    await ctx.runMutation(internal.notifications.markResult, { outboxId, ok: !error, error });
  },
});

export const markResult = internalMutation({
  args: { outboxId: v.id("outbox"), ok: v.boolean(), skipped: v.optional(v.boolean()), error: v.optional(v.string()) },
  handler: async (ctx, { outboxId, ok, skipped, error }) => {
    const row = await ctx.db.get(outboxId);
    if (!row) return;
    const attempts = row.attempts + 1;
    if (ok) {
      await ctx.db.patch(outboxId, { status: "delivered", attempts, deliveredAt: Date.now(), lastError: undefined });
      return;
    }
    if (skipped) {
      await ctx.db.patch(outboxId, { status: "skipped", attempts, lastError: error });
      return;
    }
    if (attempts >= MAX_ATTEMPTS) {
      await ctx.db.patch(outboxId, { status: "failed", attempts, lastError: error });
      return;
    }
    // Exponential backoff: 30s, 1m, 2m, 4m.
    await ctx.db.patch(outboxId, { attempts, lastError: error });
    await ctx.scheduler.runAfter(BASE_BACKOFF_MS * 2 ** (attempts - 1), internal.notifications.deliver, { outboxId });
  },
});

/** Lets an admin re-send a notification that exhausted its retries. */
export const requeue = internalMutation({
  args: { outboxId: v.id("outbox") },
  handler: async (ctx, { outboxId }) => {
    const row = await ctx.db.get(outboxId);
    if (!row || (row.status !== "failed" && row.status !== "skipped")) return false;
    await ctx.db.patch(outboxId, { status: "pending", attempts: 0, lastError: undefined });
    await ctx.scheduler.runAfter(0, internal.notifications.deliver, { outboxId });
    return true;
  },
});
