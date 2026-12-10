// Internal functions behind the n8n-facing HTTP endpoints (see http.ts).
// Nothing here is callable from the browser.

import { v } from "convex/values";
import { internalMutation, internalQuery } from "./_generated/server";
import { daysBetween, todayUtc } from "./lib/dates";

/** Day-scoped key: one reminder per loan per day, however many times n8n retries. */
export function reminderKey(loanId: string, day: string) {
  return `overdue:${loanId}:${day}`;
}

/**
 * Approved loans past their end date that haven't had a successful reminder
 * today. Data minimization: borrower name + email, tool name, end date. The
 * lender's identity isn't needed to send a reminder, so it isn't returned.
 */
export const overdueLoans = internalQuery({
  args: { today: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const today = args.today ?? todayUtc();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_status_end", (q) => q.eq("status", "approved").lt("endDate", today))
      .take(500);
    const out = [];
    for (const loan of loans) {
      const key = reminderKey(loan._id, today);
      const already = await ctx.db
        .query("automationEvents")
        .withIndex("by_key", (q) => q.eq("idempotencyKey", key))
        .unique();
      if (already?.status === "sent") continue;
      const borrower = await ctx.db.get(loan.borrowerId);
      if (!borrower) continue;
      out.push({
        loanId: loan._id,
        reminderKey: key,
        toolName: loan.toolName,
        endDate: loan.endDate,
        daysOverdue: daysBetween(loan.endDate, today),
        borrower: { name: borrower.name, email: borrower.email },
      });
    }
    return { today, loans: out };
  },
});

/**
 * Idempotent write-back from n8n. The same idempotencyKey can arrive any number
 * of times (n8n retries, re-runs); it is stored once. A "sent" may upgrade an
 * earlier "failed" for the same key (a retry that worked), never the reverse.
 */
export const recordEvent = internalMutation({
  args: {
    idempotencyKey: v.string(),
    loanId: v.optional(v.string()),
    kind: v.union(v.literal("request_notification"), v.literal("overdue_reminder"), v.literal("workflow_error")),
    status: v.union(v.literal("sent"), v.literal("failed")),
    detail: v.optional(v.string()),
    occurredAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const loanId = args.loanId ? ctx.db.normalizeId("loans", args.loanId) : null;
    if (args.loanId && !loanId) return { ok: false as const, error: "unknown loanId" };
    if (loanId && !(await ctx.db.get(loanId))) return { ok: false as const, error: "unknown loanId" };

    const existing = await ctx.db
      .query("automationEvents")
      .withIndex("by_key", (q) => q.eq("idempotencyKey", args.idempotencyKey))
      .unique();
    const occurredAt = args.occurredAt ?? Date.now();
    const detail = args.detail?.slice(0, 500);

    if (existing) {
      if (existing.status === "failed" && args.status === "sent") {
        await ctx.db.patch(existing._id, { status: "sent", detail, occurredAt });
        return { ok: true as const, duplicate: false, upgraded: true };
      }
      return { ok: true as const, duplicate: true };
    }
    await ctx.db.insert("automationEvents", {
      idempotencyKey: args.idempotencyKey,
      loanId: loanId ?? undefined,
      kind: args.kind,
      status: args.status,
      detail,
      occurredAt,
    });
    return { ok: true as const, duplicate: false };
  },
});
