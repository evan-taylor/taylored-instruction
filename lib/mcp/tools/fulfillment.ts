import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Doc, Id } from "@/convex/_generated/dataModel";
import {
  EXTERNAL,
  fill,
  type McpContext,
  ok,
  READ,
  run,
  UPSERT,
  WRITE,
} from "../context";
import { id, materialKind, pagination, paginationOpts } from "../shapes";

type MaterialDoc = Doc<"registrationMaterials">;
type MaterialArgs = {
  title?: string;
  kind?: MaterialDoc["kind"];
  summary?: string;
  instructions?: string;
  url?: string;
  pdfBase64?: string;
  archived?: boolean;
  taxCode?: string;
  perSession?: boolean;
  manualProvider?: string;
};

/** Validates a create-or-update request before any file is uploaded. */
function materialInput(previous: MaterialDoc | null, args: MaterialArgs) {
  const value = fill(
    {
      title: "",
      kind: undefined as MaterialDoc["kind"] | undefined,
      summary: undefined as string | undefined,
      instructions: undefined as string | undefined,
      url: undefined as string | undefined,
      archived: false,
      taxCode: undefined as string | undefined,
      perSession: undefined as boolean | undefined,
      manualProvider: undefined as string | undefined,
    },
    previous,
    args
  );
  const { kind } = value;
  if (!(value.title && kind)) {
    throw new Error("New materials need a title and kind");
  }
  if (previous && previous.kind !== kind) {
    throw new Error("A material's kind cannot change; create a new one");
  }
  if (args.pdfBase64 && kind !== "pdf") {
    throw new Error("pdfBase64 only applies to pdf materials");
  }
  return { ...value, kind };
}

async function uploadPdf(ctx: McpContext, base64: string) {
  const bytes = Buffer.from(base64, "base64");
  const uploadUrl = await ctx.convex.mutation(
    api.registrationOperations.uploadUrl,
    {}
  );
  const response = await fetch(uploadUrl, {
    method: "POST",
    headers: { "Content-Type": "application/pdf" },
    body: bytes,
  });
  if (!response.ok) {
    throw new Error(`PDF upload failed with status ${response.status}`);
  }
  const { storageId } = (await response.json()) as {
    storageId: Id<"_storage">;
  };
  return storageId;
}

export function registerFulfillmentTools(server: McpServer, ctx: McpContext) {
  server.registerTool(
    "list_materials",
    {
      title: "List materials",
      description:
        "Course materials: PDFs, links, keycode pools, and physical items, with stock counts for keycodes.",
      inputSchema: pagination,
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationOperations.materials, {
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "save_material",
    {
      title: "Create or update material",
      description:
        "Creates a material or merges fields into an existing one. kind: pdf (provide pdfBase64 to upload a new version), link (url), keycode (stock added with add_keycodes), physical (shipped by hand). perSession=true makes a keycode material keep a separate bank of links for every session (set at creation; cannot change later). manualProvider (for example HSI) makes a keycode material whose links staff paste per student with set_online_access instead of loading a bank; students see that we'll email their link once they're enrolled with that provider until then (set at creation; not with perSession). Saving a changed PDF creates a new version; earlier recipients keep theirs. Changing a link's url updates it for everyone who already has it, without emailing them.",
      inputSchema: {
        id: id.optional(),
        title: z.string().min(1).optional(),
        kind: materialKind.optional(),
        summary: z.string().optional(),
        instructions: z.string().optional(),
        url: z.string().url().optional(),
        pdfBase64: z.string().optional(),
        archived: z.boolean().optional(),
        taxCode: z.string().optional(),
        perSession: z.boolean().optional(),
        manualProvider: z.string().min(1).max(40).optional(),
      },
      annotations: UPSERT,
    },
    (args) =>
      run(async () => {
        const previous = args.id
          ? ((await ctx.convex.query(api.mcp.record, {
              table: "registrationMaterials",
              id: args.id,
            })) as Doc<"registrationMaterials"> | null)
          : null;
        if (args.id && !previous) {
          throw new Error("Material not found");
        }
        const { title, kind, ...value } = materialInput(previous, args);
        const storageId = args.pdfBase64
          ? await uploadPdf(ctx, args.pdfBase64)
          : previous?.storageId;
        const saved = await ctx.convex.mutation(
          api.registrationOperations.saveMaterial,
          { id: previous?._id, ...value, title, kind, storageId }
        );
        return ok(
          { id: saved, title, kind },
          previous ? "Material updated" : "Material created"
        );
      })
  );

  server.registerTool(
    "keycode_stock",
    {
      title: "Keycode stock",
      description:
        "Codes in a keycode material's pool, filterable by state. For a per-session material, pass sessionId to see one session's bank.",
      inputSchema: {
        materialId: id,
        sessionId: id.optional(),
        state: z.enum(["available", "assigned", "retired"]).optional(),
        ...pagination,
      },
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationOperations.stock, {
            materialId: args.materialId as Id<"registrationMaterials">,
            sessionId: args.sessionId as Id<"registrationSessions"> | undefined,
            state: args.state,
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "add_keycodes",
    {
      title: "Add keycodes to stock",
      description:
        "Adds code URLs (one per line, up to 200) to a keycode material. Per-session materials require sessionId: the links go only to students in that session. preview=true validates without saving and reports invalid lines and duplicates. New stock automatically fills waiting entitlements.",
      inputSchema: {
        materialId: id,
        sessionId: id.optional(),
        input: z.string().min(1),
        preview: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.mutation(api.registrationOperations.addStock, {
            materialId: args.materialId as Id<"registrationMaterials">,
            sessionId: args.sessionId as Id<"registrationSessions"> | undefined,
            input: args.input,
            preview: args.preview,
          })
        )
      )
  );

  server.registerTool(
    "missing_materials",
    {
      title: "Entitlements waiting on stock",
      description:
        "Paid entitlements for a material that could not be fulfilled yet (for example an empty keycode pool).",
      inputSchema: { materialId: id, sessionId: id.optional(), ...pagination },
      annotations: READ,
    },
    (args) =>
      run(async () =>
        ok(
          await ctx.convex.query(api.registrationOperations.missingMaterials, {
            materialId: args.materialId as Id<"registrationMaterials">,
            sessionId: args.sessionId as Id<"registrationSessions"> | undefined,
            paginationOpts: paginationOpts(args),
          })
        )
      )
  );

  server.registerTool(
    "manage_keycode",
    {
      title: "Retire or assign a keycode",
      description:
        "Retires an available code, retires an assigned code whose seat is canceled (clearing it from that entitlement, no email), or assigns an available code directly to a pending entitlement. Assigned codes on active seats are refused; use replace_keycode instead.",
      inputSchema: {
        codeId: id,
        entitlementId: id.optional(),
        reason: z.string().min(1),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationOperations.manageCode, {
          codeId: args.codeId as Id<"registrationCodes">,
          entitlementId: args.entitlementId as
            | Id<"registrationEntitlements">
            | undefined,
          reason: args.reason,
        });
        return ok({
          codeId: args.codeId,
          entitlementId: args.entitlementId ?? null,
        });
      })
  );

  server.registerTool(
    "restore_keycode",
    {
      title: "Restore a retired keycode",
      description:
        "Returns a retired code that was never delivered to a student to the available pool, where it fills waiting entitlements.",
      inputSchema: { codeId: id, reason: z.string().min(1) },
      annotations: EXTERNAL,
    },
    (args) =>
      run(async () => {
        await ctx.convex.mutation(api.registrationOperations.restoreCode, {
          codeId: args.codeId as Id<"registrationCodes">,
          reason: args.reason,
        });
        return ok({ codeId: args.codeId });
      })
  );
}
