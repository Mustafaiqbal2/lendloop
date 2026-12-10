import { v } from "convex/values";
import { mutation, query, type QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { category, condition } from "./schema";
import { forbidden, invalid, notFound, requireUser } from "./lib/auth";
import { todayUtc } from "./lib/dates";
import { enqueueLoanEvent } from "./notifications";

type Availability = { status: "available" | "on_loan" | "reserved"; until?: string; from?: string };

/** Approved loans drive availability. Pending requests don't block anyone. */
async function availabilityOf(ctx: QueryCtx, toolId: Id<"tools">, today: string): Promise<Availability> {
  const approved = (await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", toolId)).collect()).filter(
    (l) => l.status === "approved",
  );
  const current = approved.find((l) => l.startDate <= today);
  if (current) return { status: "on_loan", until: current.endDate };
  const next = approved.sort((a, b) => a.startDate.localeCompare(b.startDate))[0];
  if (next) return { status: "reserved", from: next.startDate, until: next.endDate };
  return { status: "available" };
}

function cleanText(value: string, field: string, min: number, max: number): string {
  const t = value.trim().replace(/\s+/g, " ");
  if (t.length < min) invalid(`${field} must be at least ${min} characters.`);
  if (t.length > max) invalid(`${field} must be at most ${max} characters.`);
  return t;
}

/**
 * Public, unauthenticated. Data minimization: only name + category of tools
 * that are free right now. No owner, condition, description or dates.
 */
export const listPublic = query({
  args: {},
  handler: async (ctx) => {
    const today = todayUtc();
    const tools = await ctx.db.query("tools").order("desc").take(200);
    const out: { id: Id<"tools">; name: string; category: Doc<"tools">["category"] }[] = [];
    for (const t of tools) {
      const a = await availabilityOf(ctx, t._id, today);
      if (a.status !== "on_loan") out.push({ id: t._id, name: t.name, category: t.category });
    }
    return out;
  },
});

/** Signed-in board: every tool with availability, optionally filtered by category. */
export const list = query({
  args: { category: v.optional(category) },
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    const today = todayUtc();
    const tools = args.category
      ? await ctx.db.query("tools").withIndex("by_category", (q) => q.eq("category", args.category!)).collect()
      : await ctx.db.query("tools").order("desc").take(500);
    const myOpen = (await ctx.db.query("loans").withIndex("by_borrower", (q) => q.eq("borrowerId", viewer._id)).collect())
      .filter((l) => l.status === "pending" || l.status === "approved")
      .map((l) => l.toolId);
    return await Promise.all(
      tools.map(async (t) => {
        const owner = await ctx.db.get(t.ownerId);
        return {
          _id: t._id,
          name: t.name,
          category: t.category,
          condition: t.condition,
          description: t.description,
          ownerName: owner?.name ?? "Unknown",
          ownerTrusted: owner?.trustedLender ?? false,
          isMine: t.ownerId === viewer._id,
          iHaveOpenRequest: myOpen.includes(t._id),
          availability: await availabilityOf(ctx, t._id, today),
        };
      }),
    );
  },
});

export const mine = query({
  args: {},
  handler: async (ctx) => {
    const viewer = await requireUser(ctx);
    const today = todayUtc();
    const tools = await ctx.db.query("tools").withIndex("by_owner", (q) => q.eq("ownerId", viewer._id)).collect();
    return await Promise.all(
      tools.map(async (t) => {
        const loans = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", t._id)).collect();
        return {
          ...t,
          pendingRequests: loans.filter((l) => l.status === "pending").length,
          availability: await availabilityOf(ctx, t._id, today),
        };
      }),
    );
  },
});

const toolFields = {
  name: v.string(),
  category,
  condition,
  description: v.string(),
};

export const create = mutation({
  args: toolFields,
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    return await ctx.db.insert("tools", {
      ownerId: viewer._id,
      name: cleanText(args.name, "Name", 2, 80),
      category: args.category,
      condition: args.condition,
      description: cleanText(args.description, "Description", 0, 500),
    });
  },
});

/** Only the owner edits a listing. Admins moderate by removing, not by rewriting. */
export const update = mutation({
  args: { toolId: v.id("tools"), ...toolFields },
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (!tool) notFound("Listing not found.");
    if (tool.ownerId !== viewer._id) forbidden("You can only edit your own listings.");
    await ctx.db.patch(tool._id, {
      name: cleanText(args.name, "Name", 2, 80),
      category: args.category,
      condition: args.condition,
      description: cleanText(args.description, "Description", 0, 500),
    });
  },
});

/** Owner or admin. Open requests on the listing are cancelled and the borrowers are told. */
export const remove = mutation({
  args: { toolId: v.id("tools") },
  handler: async (ctx, args) => {
    const viewer = await requireUser(ctx);
    const tool = await ctx.db.get(args.toolId);
    if (!tool) notFound("Listing not found.");
    const isOwner = tool.ownerId === viewer._id;
    if (!isOwner && viewer.role !== "admin") forbidden("You can only remove your own listings.");

    const loans = await ctx.db.query("loans").withIndex("by_tool", (q) => q.eq("toolId", tool._id)).collect();
    if (isOwner && viewer.role !== "admin" && loans.some((l) => l.status === "approved")) {
      invalid("This tool is lent out or reserved. Mark it returned or decline the loan first.");
    }
    for (const loan of loans) {
      if (loan.status === "pending" || loan.status === "approved") {
        await ctx.db.patch(loan._id, { status: "cancelled", decidedAt: Date.now() });
        await enqueueLoanEvent(ctx, { ...loan, status: "cancelled" }, "loan.cancelled", loan.borrowerId);
      }
    }
    await ctx.db.delete(tool._id);
  },
});

