import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { forbidden, invalid, notFound, requireAdmin, requireUser } from "./lib/auth";
import { MAX_LOAN_DAYS, daysBetween, isIsoDate, overlaps, todayUtc } from "./lib/dates";
import { enqueueLoanEvent } from "./notifications";

/** Recent automation activity for a loan: what n8n reported, plus any delivery that is stuck. */
const EVENT_LABELS: Record<Doc<"outbox">["type"], string> = {
  "loan.requested": "new request",
  "loan.approved": "approved",
  "loan.declined": "declined",
  "loan.cancelled": "cancelled",
  "loan.returned": "returned",
};

/** Recent automation activity for one loan, labelled for people ("Cara notified: approved"). */
async function activityFor(ctx: QueryCtx, loan: Doc<"loans">, names: Map<string, string>) {
  const events = await ctx.db
    .query("automationEvents")
    .withIndex("by_loan", (q) => q.eq("loanId", loan._id))
    .order("desc")
    .take(5);
  const outbox = await ctx.db.query("outbox").withIndex("by_loan", (q) => q.eq("loanId", loan._id)).collect();
  const byEvent = new Map(outbox.map((o) => [o.eventId, o]));
  const borrower = names.get(loan.borrowerId) ?? "the borrower";

  const label = (e: Doc<"automationEvents">) => {
    const ok = e.status === "sent";
    if (e.kind === "overdue_reminder") return ok ? `Overdue reminder sent to ${borrower}` : "Overdue reminder failed";
    if (e.kind === "request_notification") {
      const o = byEvent.get(e.idempotencyKey.replace(/^notify:/, ""));
      const who = o ? (names.get(o.recipientId) ?? "Neighbor") : "Neighbor";
      const what = o ? EVENT_LABELS[o.type] : "loan update";
      return ok ? `${who} notified: ${what}` : `Couldn't notify ${who} (${what})`;
    }
    return "Automation error";
  };

  return {
    events: events.map((e) => ({ kind: e.kind, status: e.status, occurredAt: e.occurredAt, label: label(e) })),
    undelivered: outbox.filter((o) => o.status === "failed").length,
    retrying: outbox.filter((o) => o.status === "pending" && o.attempts > 0).length,
  };
}

async function withPeople(ctx: QueryCtx, loan: Doc<"loans">, today: string) {
  const [lender, borrower] = await Promise.all([ctx.db.get(loan.lenderId), ctx.db.get(loan.borrowerId)]);
  const names = new Map<string, string>([
    [loan.lenderId, lender?.name ?? "Lender"],
    [loan.borrowerId, borrower?.name ?? "Borrower"],
  ]);
  return {
    ...loan,
    lenderName: lender?.name ?? "Unknown",
    lenderTrusted: lender?.trustedLender ?? false,
    borrowerName: borrower?.name ?? "Unknown",
    overdue: loan.status === "approved" && loan.endDate < today,
    activity: await activityFor(ctx, loan, names),
  };
}

export const request = mutation({
  args: { toolId: v.id("tools"), startDate: v.string(), endDate: v.string() },
  handler: async (ctx, { toolId, startDate, endDate }) => {
    const viewer = await requireUser(ctx);
    const tool = await ctx.db.get(toolId);
    if (!tool) notFound("This listing no longer exists.");
    if (tool.ownerId === viewer._id) invalid("You can't borrow your own tool.");

    if (!isIsoDate(startDate) || !isIsoDate(endDate)) invalid("Pick a valid start and end date.");
    if (startDate < todayUtc()) invalid("The start date can't be in the past.");
    if (endDate < startDate) invalid("The end date must be on or after the start date.");
    if (daysBetween(startDate, endDate) + 1 > MAX_LOAN_DAYS) invalid(`Loans can be at most ${MAX_LOAN_DAYS} days.`);

    const loans = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", toolId)).collect();
    if (loans.some((l) => l.borrowerId === viewer._id && l.status === "pending")) {
      invalid("You already have a pending request for this tool.");
    }
    if (loans.some((l) => l.status === "approved" && overlaps(startDate, endDate, l.startDate, l.endDate))) {
      invalid("The tool is already lent out for some of those dates.");
    }

    const loanId = await ctx.db.insert("loans", {
      toolId,
      toolName: tool.name,
      lenderId: tool.ownerId,
      borrowerId: viewer._id,
      startDate,
      endDate,
      status: "pending",
    });
    await enqueueLoanEvent(ctx, (await ctx.db.get(loanId))!, "loan.requested", tool.ownerId);
    return loanId;
  },
});

/** Only the tool's owner decides. Approving auto-declines other pending requests that clash. */
export const decide = mutation({
  args: { loanId: v.id("loans"), decision: v.union(v.literal("approve"), v.literal("decline")) },
  handler: async (ctx, { loanId, decision }) => {
    const viewer = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) notFound("Request not found.");
    if (loan.lenderId !== viewer._id) forbidden("Only the tool's owner can approve or decline.");
    if (loan.status !== "pending") invalid(`This request is already ${loan.status}.`);

    const now = Date.now();
    if (decision === "decline") {
      await ctx.db.patch(loanId, { status: "declined", decidedAt: now });
      await enqueueLoanEvent(ctx, { ...loan, status: "declined" }, "loan.declined", loan.borrowerId);
      return;
    }

    const others = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", loan.toolId)).collect();
    if (others.some((l) => l.status === "approved" && overlaps(loan.startDate, loan.endDate, l.startDate, l.endDate))) {
      invalid("Those dates clash with a loan you already approved.");
    }
    await ctx.db.patch(loanId, { status: "approved", decidedAt: now });
    await enqueueLoanEvent(ctx, { ...loan, status: "approved" }, "loan.approved", loan.borrowerId);

    for (const other of others) {
      if (
        other._id !== loanId &&
        other.status === "pending" &&
        overlaps(loan.startDate, loan.endDate, other.startDate, other.endDate)
      ) {
        await ctx.db.patch(other._id, { status: "declined", decidedAt: now });
        await enqueueLoanEvent(ctx, { ...other, status: "declined" }, "loan.declined", other.borrowerId);
      }
    }
  },
});

/** The borrower can withdraw a request that hasn't been decided yet. */
export const cancel = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const viewer = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) notFound("Request not found.");
    if (loan.borrowerId !== viewer._id) forbidden("You can only cancel your own requests.");
    if (loan.status !== "pending") invalid(`This request is already ${loan.status}.`);
    await ctx.db.patch(loanId, { status: "cancelled", decidedAt: Date.now() });
    await enqueueLoanEvent(ctx, { ...loan, status: "cancelled" }, "loan.cancelled", loan.lenderId);
  },
});

/** The lender confirms the tool came back (they're the one who knows). Admins can too. */
export const markReturned = mutation({
  args: { loanId: v.id("loans") },
  handler: async (ctx, { loanId }) => {
    const viewer = await requireUser(ctx);
    const loan = await ctx.db.get(loanId);
    if (!loan) notFound("Loan not found.");
    if (loan.lenderId !== viewer._id && viewer.role !== "admin") forbidden("Only the lender can mark this returned.");
    if (loan.status !== "approved") invalid("Only an active loan can be marked returned.");
    await ctx.db.patch(loanId, { status: "returned", returnedAt: Date.now() });
    await enqueueLoanEvent(ctx, { ...loan, status: "returned" }, "loan.returned", loan.borrowerId);
  },
});

export const myRequests = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireUser(ctx);
    const today = todayUtc();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_borrower", (q) => q.eq("borrowerId", viewer._id))
      .order("desc")
      .take(100);
    return await Promise.all(loans.map((l) => withPeople(ctx, l, today)));
  },
});

export const incoming = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireUser(ctx);
    const today = todayUtc();
    const loans = await ctx.db
      .query("loans")
      .withIndex("by_lender", (q) => q.eq("lenderId", viewer._id))
      .order("desc")
      .take(100);
    return await Promise.all(loans.map((l) => withPeople(ctx, l, today)));
  },
});

/** Admin: every loan in the system. */
export const all = query({
  args: {},
  handler: async (ctx) => {
    await requireAdmin(ctx);
    const today = todayUtc();
    const loans = await ctx.db.query("loans").order("desc").take(300);
    return await Promise.all(loans.map((l) => withPeople(ctx, l, today)));
  },
});
