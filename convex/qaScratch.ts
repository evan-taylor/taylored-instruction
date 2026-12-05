import { v } from "convex/values";
import { internalMutation } from "./_generated/server";

export const seats = internalMutation({
  args: { code: v.string(), capacity: v.number(), reserved: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db
      .query("registrationSessions")
      .withIndex("by_code", (q) => q.eq("code", args.code))
      .unique();
    if (!session) {
      throw new Error("missing");
    }
    await ctx.db.patch(session._id, {
      capacity: args.capacity,
      reserved: args.reserved,
    });
    return null;
  },
});
