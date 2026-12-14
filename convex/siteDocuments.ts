import { ConvexError, v } from "convex/values";
import {
  isSiteDocumentPage,
  isSiteDocumentSlug,
  SITE_DOCUMENT_MAX_BYTES,
  SITE_DOCUMENT_PAGES,
} from "../shared/site-documents";
import type { Doc, Id } from "./_generated/dataModel";
import {
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { audit, staff } from "./registrationHelpers";

const NON_ALPHANUMERIC = /[^A-Za-z0-9]/gu;

const publicDocument = v.object({
  slug: v.string(),
  title: v.string(),
  size: v.number(),
  version: v.string(),
});

const adminDocument = v.object({
  _id: v.id("siteDocuments"),
  slug: v.string(),
  title: v.string(),
  page: v.string(),
  pageLabel: v.string(),
  size: v.number(),
  version: v.string(),
  published: v.boolean(),
  position: v.number(),
  updatedAt: v.number(),
});

function byPosition(a: Doc<"siteDocuments">, b: Doc<"siteDocuments">) {
  return a.position - b.position || a.title.localeCompare(b.title);
}

function findBySlug(ctx: QueryCtx, slug: string) {
  return ctx.db
    .query("siteDocuments")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();
}

function pageLabel(page: string) {
  return SITE_DOCUMENT_PAGES.find((entry) => entry.key === page)?.label ?? page;
}

function checkSize(size: number) {
  if (size <= 0 || size > SITE_DOCUMENT_MAX_BYTES) {
    throw new ConvexError("PDFs must be between 1 byte and 50 MB");
  }
}

/** Reads the uploaded blob's real size and type instead of trusting the caller. */
async function uploadedPdf(ctx: MutationCtx, storageId: Id<"_storage">) {
  const file = await ctx.db.system.get("_storage", storageId);
  if (!file) {
    throw new ConvexError("Upload not found. Request a new upload URL.");
  }
  if (file.contentType !== "application/pdf") {
    throw new ConvexError("Upload the file with Content-Type: application/pdf");
  }
  checkSize(file.size);
  const user = await ctx.db
    .query("siteDocuments")
    .withIndex("by_storage", (q) => q.eq("storageId", storageId))
    .first();
  if (user) {
    throw new ConvexError(
      `That upload already belongs to /docs/${user.slug}.pdf. Upload the file again for another document.`
    );
  }
  const version =
    file.sha256.replace(NON_ALPHANUMERIC, "").slice(0, 12) ||
    storageId.slice(-12);
  return { storageId, size: file.size, version };
}

function validInput(args: { slug: string; title: string; page: string }) {
  const slug = args.slug.trim().toLowerCase();
  const title = args.title.trim();
  if (!isSiteDocumentSlug(slug)) {
    throw new ConvexError(
      "Slugs use lowercase letters, numbers, and single hyphens (2-80 characters)"
    );
  }
  if (!title || title.length > 120) {
    throw new ConvexError("Titles must be 1-120 characters");
  }
  if (!isSiteDocumentPage(args.page)) {
    throw new ConvexError(
      `Unknown page. Use one of: ${SITE_DOCUMENT_PAGES.map((page) => page.key).join(", ")}`
    );
  }
  return { slug, title };
}

/** The row being edited: by id, or by slug so re-uploads keep the same link. */
async function documentToSave(
  ctx: QueryCtx,
  id: Id<"siteDocuments"> | undefined,
  slug: string
) {
  const sameSlug = await findBySlug(ctx, slug);
  if (!id) {
    return sameSlug;
  }
  const existing = await ctx.db.get(id);
  if (!existing) {
    throw new ConvexError("Document not found");
  }
  if (sameSlug && sameSlug._id !== existing._id) {
    throw new ConvexError(`Another document already uses /docs/${slug}.pdf`);
  }
  return existing;
}

async function nextPosition(ctx: QueryCtx, page: string) {
  const last = await ctx.db
    .query("siteDocuments")
    .withIndex("by_page", (q) => q.eq("page", page))
    .order("desc")
    .first();
  return last ? last.position + 1 : 0;
}

/** Published documents for one class page, in display order. */
export const published = query({
  args: { page: v.string() },
  returns: v.array(publicDocument),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("siteDocuments")
      .withIndex("by_page", (q) => q.eq("page", args.page))
      .collect();
    return rows
      .filter((row) => row.published)
      .sort(byPosition)
      .map(({ slug, title, size, version }) => ({
        slug,
        title,
        size,
        version,
      }));
  },
});

/** The file behind /docs/<slug>.pdf, or null when missing or unpublished. */
export const bySlug = query({
  args: { slug: v.string() },
  returns: v.union(
    v.null(),
    v.object({
      slug: v.string(),
      title: v.string(),
      size: v.number(),
      version: v.string(),
      url: v.string(),
    })
  ),
  handler: async (ctx, args) => {
    const row = await findBySlug(ctx, args.slug);
    if (!row?.published) {
      return null;
    }
    const url = await ctx.storage.getUrl(row.storageId);
    if (!url) {
      return null;
    }
    return {
      slug: row.slug,
      title: row.title,
      size: row.size,
      version: row.version,
      url,
    };
  },
});

export const list = query({
  args: {},
  returns: v.array(adminDocument),
  handler: async (ctx) => {
    await staff(ctx);
    const rows = await ctx.db.query("siteDocuments").collect();
    const order = SITE_DOCUMENT_PAGES.map((page) => page.key as string);
    return rows
      .sort(
        (a, b) =>
          order.indexOf(a.page) - order.indexOf(b.page) || byPosition(a, b)
      )
      .map((row) => ({
        _id: row._id,
        slug: row.slug,
        title: row.title,
        page: row.page,
        pageLabel: pageLabel(row.page),
        size: row.size,
        version: row.version,
        published: row.published,
        position: row.position,
        updatedAt: row.updatedAt,
      }));
  },
});

/** Short-lived URL for one PDF upload: POST the bytes with Content-Type: application/pdf. */
export const uploadUrl = mutation({
  args: { size: v.optional(v.number()) },
  returns: v.string(),
  handler: async (ctx, args) => {
    await staff(ctx);
    if (args.size !== undefined) {
      checkSize(args.size);
    }
    return await ctx.storage.generateUploadUrl();
  },
});

/**
 * Creates or updates a document. Without an id, an existing slug is updated in
 * place, so uploading a new version keeps the same public link.
 */
export const save = mutation({
  args: {
    id: v.optional(v.id("siteDocuments")),
    slug: v.string(),
    title: v.string(),
    page: v.string(),
    storageId: v.optional(v.id("_storage")),
    published: v.optional(v.boolean()),
    position: v.optional(v.number()),
  },
  returns: v.object({
    id: v.id("siteDocuments"),
    slug: v.string(),
    version: v.string(),
    replaced: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const { slug, title } = validInput(args);
    const existing = await documentToSave(ctx, args.id, slug);
    const file =
      args.storageId && args.storageId !== existing?.storageId
        ? await uploadedPdf(ctx, args.storageId)
        : null;
    const now = Date.now();
    if (!existing) {
      if (!file) {
        throw new ConvexError("Upload a PDF before creating a document");
      }
      const id = await ctx.db.insert("siteDocuments", {
        slug,
        title,
        page: args.page,
        storageId: file.storageId,
        size: file.size,
        version: file.version,
        published: args.published ?? true,
        position: args.position ?? (await nextPosition(ctx, args.page)),
        updatedAt: now,
        updatedBy: actor.userId,
      });
      await audit(ctx, actor.userId, "site-document-added", id, slug);
      return { id, slug, version: file.version, replaced: false };
    }
    const position =
      args.position ??
      (args.page === existing.page
        ? existing.position
        : await nextPosition(ctx, args.page));
    await ctx.db.patch(existing._id, {
      slug,
      title,
      page: args.page,
      position,
      published: args.published ?? existing.published,
      updatedAt: now,
      updatedBy: actor.userId,
      ...(file
        ? { storageId: file.storageId, size: file.size, version: file.version }
        : {}),
    });
    if (file) {
      await ctx.storage.delete(existing.storageId);
    }
    await audit(
      ctx,
      actor.userId,
      file ? "site-document-replaced" : "site-document-updated",
      existing._id,
      slug
    );
    return {
      id: existing._id,
      slug,
      version: file?.version ?? existing.version,
      replaced: file !== null,
    };
  },
});

export const remove = mutation({
  args: { id: v.id("siteDocuments") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const row = await ctx.db.get(args.id);
    if (!row) {
      throw new ConvexError("Document not found");
    }
    await ctx.db.delete(row._id);
    await ctx.storage.delete(row.storageId);
    await audit(ctx, actor.userId, "site-document-deleted", row._id, row.slug);
    return null;
  },
});
