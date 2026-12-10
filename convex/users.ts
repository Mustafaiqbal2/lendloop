import { mutation, query } from "./_generated/server";
import { getViewer, isAdminEmail } from "./lib/auth";
import { ConvexError } from "convex/values";

/**
 * Called by the client right after sign-in. Creates or refreshes the user row
 * from the verified Clerk token. Role comes from the server-side ADMIN_EMAILS
 * allowlist, never from client input.
 */
export const store = mutation({
  args: {},
  handler: async (ctx) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity) throw new ConvexError({ code: "UNAUTHENTICATED", message: "Sign in to continue." });
    const email = (identity.email ?? "").toLowerCase();
    const name = identity.name?.trim() || email.split("@")[0] || "Neighbor";
    const role = email && isAdminEmail(email) ? "admin" : "user";

    const existing = await ctx.db
      .query("users")
      .withIndex("by_token", (q) => q.eq("tokenIdentifier", identity.tokenIdentifier))
      .unique();
    if (existing) {
      if (existing.name !== name || existing.email !== email || existing.role !== role) {
        await ctx.db.patch(existing._id, { name, email, role });
      }
      return existing._id;
    }
    return await ctx.db.insert("users", {
      tokenIdentifier: identity.tokenIdentifier,
      name,
      email,
      role,
      trustedLender: false,
    });
  },
});

export const me = query({
  args: {},
  handler: async (ctx) => {
    const user = await getViewer(ctx);
    if (!user) return null;
    return { _id: user._id, name: user.name, email: user.email, role: user.role, trustedLender: user.trustedLender };
  },
});
