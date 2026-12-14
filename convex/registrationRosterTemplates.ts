import { ConvexError, v } from "convex/values";
import type { QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { audit, staff } from "./registrationHelpers";

const MAX_TEMPLATE_BYTES = 5 * 1024 * 1024;

function current(ctx: QueryCtx) {
  return ctx.db
    .query("registrationRosterTemplates")
    .withIndex("by_agency", (q) => q.eq("agency", "hsi"))
    .unique();
}

/**
 * HSI's Student Upload Form, once an administrator has uploaded it, and the
 * session's instructor names for its Instructor column.
 */
export const hsiExport = query({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.object({
    template: v.union(
      v.null(),
      v.object({
        url: v.string(),
        fileName: v.string(),
        uploadedAt: v.number(),
      })
    ),
    instructors: v.array(v.string()),
    /** Only administrators may upload or replace the form. */
    canUpload: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx, args.sessionId);
    const [template, session] = await Promise.all([
      current(ctx),
      ctx.db.get(args.sessionId),
    ]);
    const url = template ? await ctx.storage.getUrl(template.storageId) : null;
    const users = await Promise.all(
      (session?.instructors ?? []).map((id) => ctx.db.get(id))
    );
    const instructors = users.flatMap((user) => {
      const name =
        user?.name?.trim() ||
        [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim();
      return name ? [name] : [];
    });
    return {
      template:
        template && url
          ? {
              url,
              fileName: template.fileName,
              uploadedAt: template.uploadedAt,
            }
          : null,
      instructors,
      canUpload: actor.admin,
    };
  },
});

/**
 * Keeps an uploaded copy of HSI's form for roster exports, replacing the
 * previous one. The browser checks the layout before uploading.
 */
export const saveHsiTemplate = mutation({
  args: { storageId: v.id("_storage"), fileName: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!actor.admin) {
      throw new ConvexError("Only administrators can change HSI's template");
    }
    const file = await ctx.db.system.get("_storage", args.storageId);
    if (!file) {
      throw new ConvexError("Upload not found. Choose the file again.");
    }
    if (file.size <= 0 || file.size > MAX_TEMPLATE_BYTES) {
      await ctx.storage.delete(args.storageId);
      throw new ConvexError("HSI's form must be an .xlsx file under 5 MB");
    }
    const previous = await current(ctx);
    const row = {
      agency: "hsi" as const,
      storageId: args.storageId,
      fileName: args.fileName.trim() || "HSI_Student_Upload_Form.xlsx",
      uploadedBy: actor.userId,
      uploadedAt: Date.now(),
    };
    if (previous) {
      await ctx.db.patch(previous._id, row);
      if (previous.storageId !== args.storageId) {
        await ctx.storage.delete(previous.storageId);
      }
    } else {
      await ctx.db.insert("registrationRosterTemplates", row);
    }
    await audit(ctx, actor.userId, "hsi-template-saved", "hsi", row.fileName);
    return null;
  },
});
