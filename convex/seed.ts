// Demo data for local review: `npx convex run seed:demo`.
// Internal only, so it can't be called from the browser. Seeded neighbors
// can't sign in (their token identifiers are fake); sign in yourself and
// borrow from them, or let the overdue workflow pick up the seeded late loan.

import { internalMutation } from "./_generated/server";
import { todayUtc } from "./lib/dates";

function shift(day: string, delta: number) {
  return new Date(Date.parse(`${day}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);
}

export const demo = internalMutation({
  args: {},
  handler: async (ctx) => {
    if (await ctx.db.query("tools").first()) return "Already seeded; skipping.";
    const mk = (name: string, email: string) =>
      ctx.db.insert("users", { tokenIdentifier: `seed|${email}`, name, email, role: "user", trustedLender: false });
    const sam = await mk("Sam Rivera", "sam@lendloop.test");
    const priya = await mk("Priya Shah", "priya@lendloop.test");
    await ctx.db.patch(sam, { trustedLender: true });

    const tool = (ownerId: typeof sam, name: string, category: "power_tools" | "garden" | "camping" | "kitchen" | "hand_tools", condition: "like_new" | "good" | "fair", description: string) =>
      ctx.db.insert("tools", { ownerId, name, category, condition, description });

    const drill = await tool(sam, "Cordless drill (18V)", "power_tools", "good", "Two batteries and a basic bit set.");
    await tool(sam, "Hedge trimmer", "garden", "fair", "Corded. Bring an extension lead.");
    const tent = await tool(priya, "4-person tent", "camping", "like_new", "Used twice. Pegs and footprint included.");
    await tool(priya, "Stand mixer", "kitchen", "good", "Dough hook, whisk and paddle.");
    await tool(sam, "Socket set", "hand_tools", "good", "Metric and imperial, 1/4\" and 3/8\" drive.");

    const today = todayUtc();
    // Priya borrowed Sam's drill and is three days late: the overdue workflow's test case.
    await ctx.db.insert("loans", {
      toolId: drill,
      toolName: "Cordless drill (18V)",
      lenderId: sam,
      borrowerId: priya,
      startDate: shift(today, -10),
      endDate: shift(today, -3),
      status: "approved",
      decidedAt: Date.now(),
    });
    // Sam has asked for Priya's tent.
    await ctx.db.insert("loans", {
      toolId: tent,
      toolName: "4-person tent",
      lenderId: priya,
      borrowerId: sam,
      startDate: shift(today, 5),
      endDate: shift(today, 8),
      status: "pending",
    });
    return "Seeded 2 neighbors, 5 tools, 1 overdue loan, 1 pending request.";
  },
});
