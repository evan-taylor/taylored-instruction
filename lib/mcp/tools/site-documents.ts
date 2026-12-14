import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { refreshSiteDocumentPages } from "@/lib/site-documents";
import {
  SITE_DOCUMENT_MAX_BYTES,
  SITE_DOCUMENT_PAGES,
  siteDocumentHref,
} from "@/shared/site-documents";
import {
  DESTRUCTIVE,
  type McpContext,
  ok,
  READ,
  run,
  UPSERT,
  WRITE,
} from "../context";

const page = z
  .enum(SITE_DOCUMENT_PAGES.map((entry) => entry.key) as [string, ...string[]])
  .describe("Class page key, which is the page's URL path without the slash");
const slug = z
  .string()
  .trim()
  .toLowerCase()
  .describe("Stable public name: the file is served at /docs/<slug>.pdf");
const title = z.string().trim().min(1).max(120).describe("Button label");

async function findDocument(ctx: McpContext, documentSlug: string) {
  const documents = await ctx.convex.query(api.siteDocuments.list, {});
  const document = documents.find((entry) => entry.slug === documentSlug);
  if (!document) {
    throw new Error(`No site document uses the slug ${documentSlug}`);
  }
  return document;
}

export function registerSiteDocumentTools(server: McpServer, ctx: McpContext) {
  const link = (documentSlug: string, version?: string) =>
    `${ctx.siteUrl}${siteDocumentHref(documentSlug, version)}`;

  server.registerTool(
    "list_site_documents",
    {
      title: "List site documents",
      description:
        "Public PDFs (fact sheets, manuals, workbooks) linked from class pages, with their page, link, size, and published state. Also lists the valid page keys.",
      annotations: READ,
    },
    () =>
      run(async () => {
        const documents = await ctx.convex.query(api.siteDocuments.list, {});
        return ok({
          documents: documents.map((document) => ({
            ...document,
            url: link(document.slug),
          })),
          pages: SITE_DOCUMENT_PAGES,
        });
      })
  );

  server.registerTool(
    "create_site_document_upload",
    {
      title: "Start a site document upload",
      description:
        "Returns a short-lived (about one hour) upload URL for one PDF. POST the raw file bytes to it with Content-Type: application/pdf, for example: curl -sS -X POST -H 'Content-Type: application/pdf' --data-binary @file.pdf '<uploadUrl>'. The response is JSON with a storageId; pass it to finalize_site_document. Nothing is public until finalized.",
      inputSchema: {
        sizeBytes: z
          .number()
          .int()
          .positive()
          .max(SITE_DOCUMENT_MAX_BYTES)
          .optional()
          .describe("File size, checked against the 50 MB limit up front"),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () => {
        const uploadUrl = await ctx.convex.mutation(
          api.siteDocuments.uploadUrl,
          { size: args.sizeBytes }
        );
        return ok({
          uploadUrl,
          method: "POST",
          contentType: "application/pdf",
          curl: `curl -sS -X POST -H 'Content-Type: application/pdf' --data-binary @FILE.pdf '${uploadUrl}'`,
          next: "finalize_site_document with the storageId from the response",
        });
      })
  );

  server.registerTool(
    "finalize_site_document",
    {
      title: "Publish an uploaded site document",
      description:
        "Attaches an uploaded PDF to a slug. A new slug creates the document; an existing slug replaces its file in place, so the public link stays the same and the old file is deleted. Published by default.",
      inputSchema: {
        slug,
        title,
        page,
        storageId: z.string().min(1).describe("From the upload response"),
        published: z.boolean().optional(),
        position: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe("Order among the page's buttons, lowest first"),
      },
      annotations: UPSERT,
    },
    (args) =>
      run(async () => {
        const saved = await ctx.convex.mutation(api.siteDocuments.save, {
          slug: args.slug,
          title: args.title,
          page: args.page,
          storageId: args.storageId as Id<"_storage">,
          published: args.published,
          position: args.position,
        });
        refreshSiteDocumentPages();
        return ok(
          { ...saved, url: link(saved.slug, saved.version) },
          saved.replaced ? "File replaced" : "Document saved"
        );
      })
  );

  server.registerTool(
    "update_site_document",
    {
      title: "Update a site document",
      description:
        "Changes a document's title, page, order, slug, or published state without touching the file. Pass published=false to unpublish: the page falls back to its request links when nothing is published.",
      inputSchema: {
        slug,
        title: title.optional(),
        page: page.optional(),
        newSlug: slug
          .optional()
          .describe("Renames the link; old links stop working"),
        published: z.boolean().optional(),
        position: z.number().int().min(0).optional(),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () => {
        const document = await findDocument(ctx, args.slug);
        const saved = await ctx.convex.mutation(api.siteDocuments.save, {
          id: document._id,
          slug: args.newSlug ?? document.slug,
          title: args.title ?? document.title,
          page: args.page ?? document.page,
          published: args.published,
          position: args.position,
        });
        refreshSiteDocumentPages();
        return ok({ ...saved, url: link(saved.slug, saved.version) });
      })
  );

  server.registerTool(
    "delete_site_document",
    {
      title: "Delete a site document",
      description:
        "Deletes the document and its stored PDF. Its link stops working. Prefer update_site_document with published=false to hide it.",
      inputSchema: { slug },
      annotations: DESTRUCTIVE,
    },
    (args) =>
      run(async () => {
        const document = await findDocument(ctx, args.slug);
        await ctx.convex.mutation(api.siteDocuments.remove, {
          id: document._id,
        });
        refreshSiteDocumentPages();
        return ok({ deleted: document.slug });
      })
  );
}
