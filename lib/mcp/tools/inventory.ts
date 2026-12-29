import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { FunctionReturnType } from "convex/server";
import { z } from "zod";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { type McpContext, ok, READ, run, WRITE } from "../context";
import { id } from "../shapes";

type Course = FunctionReturnType<
  typeof api.registration.courses
>["page"][number];

const COURSE_PAGE = 100;
const count = z.number().int().min(0);

async function allCourses(
  ctx: McpContext,
  cursor: string | null = null
): Promise<Course[]> {
  const result = await ctx.convex.query(api.registration.courses, {
    paginationOpts: { cursor, numItems: COURSE_PAGE },
  });
  return result.isDone
    ? result.page
    : [...result.page, ...(await allCourses(ctx, result.continueCursor))];
}

async function inventory(ctx: McpContext) {
  const [data, courses] = await Promise.all([
    ctx.convex.query(api.inventory.items, {}),
    allCourses(ctx),
  ]);
  return {
    items: data.items.map(({ materials, ...item }) => ({
      ...item,
      lowStock: item.lowStock ?? null,
      materialIds: materials.map((material) => material.id),
    })),
    materials: data.materials.map((material) => ({
      ...material,
      courses: courses
        .filter((course) =>
          course.settings.materials.some(
            (item) => item.materialId === material.id
          )
        )
        .map((course) => ({
          id: course._id,
          title: course.title,
          policy: course.settings.materials.find(
            (item) => item.materialId === material.id
          )?.policy,
        })),
    })),
    products: data.products,
  };
}

async function onlyVariant(ctx: McpContext, productId: Id<"shopProducts">) {
  const product = await ctx.convex.query(api.shopAdmin.productDetail, {
    id: productId,
  });
  const [variant, ...others] = product?.variants ?? [];
  if (!variant || others.length) {
    throw new Error(
      product
        ? "This product has several variants; pass variantId"
        : "Product not found"
    );
  }
  return variant.id;
}

export function registerInventoryTools(server: McpServer, ctx: McpContext) {
  server.registerTool(
    "inventory_create_item",
    {
      title: "Create stock-only item",
      description:
        "Creates an item that only counts stock, such as a binder: hidden from the shop, no price, no registration material. startingCount is the units in storage now, cost is our cost per unit in cents, lowStock is the available count at or below which staff get an email. Use inventory_set_parts to pack it with another item. Audited under the token's administrator.",
      inputSchema: {
        title: z.string().min(1).max(200),
        sku: z.string().max(100).optional(),
        cost: count.optional(),
        startingCount: count,
        lowStock: count.optional(),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () => {
        const productId = await ctx.convex.mutation(api.inventory.createItem, {
          title: args.title,
          sku: args.sku,
          costCents: args.cost,
          startingCount: args.startingCount,
          lowStock: args.lowStock,
        });
        return ok({ productId }, "Stock-only item created");
      })
  );

  server.registerTool(
    "inventory_set_parts",
    {
      title: "Set what an item is packed with",
      description:
        "Replaces the list of tracked items packed with each unit of an item, such as 2 binders with a manual; an empty list clears it. Registrations and shop orders then take and return the parts with the item. Items already set aside for attendees and not handed out are matched to the new list right away; open shop orders keep what they took. The shop sells only complete sets. Parts are one level deep: a part can't have parts. Audited under the token's administrator.",
      inputSchema: {
        productId: id.describe("shopProducts id of the main item"),
        variantId: z
          .string()
          .optional()
          .describe("Needed only when the product has several variants"),
        parts: z
          .array(
            z.object({
              productId: id.describe("shopProducts id of the part"),
              variantId: z
                .string()
                .optional()
                .describe("Needed only when the product has several variants"),
              quantity: z.number().int().min(1).max(100),
            })
          )
          .max(10),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    (args) =>
      run(async () => {
        const productId = args.productId as Id<"shopProducts">;
        const parts = await Promise.all(
          args.parts.map(async (part) => {
            const partId = part.productId as Id<"shopProducts">;
            return {
              productId: partId,
              variantId: part.variantId ?? (await onlyVariant(ctx, partId)),
              quantity: part.quantity,
            };
          })
        );
        await ctx.convex.mutation(api.inventory.setParts, {
          productId,
          variantId: args.variantId ?? (await onlyVariant(ctx, productId)),
          parts,
        });
        return ok(
          { productId, parts },
          parts.length
            ? "Parts saved; inventory_list shows the new counts"
            : "Parts cleared"
        );
      })
  );

  server.registerTool(
    "inventory_list",
    {
      title: "List physical inventory",
      description:
        "Tracked physical items (on hand, reserved for upcoming classes, available, short, lowStock alert level or null when off, our cost in cents), the parts each is packed with (parts, with quantity per unit) and, for those, completeSets that can go out from available stock and limitedBy (the items that run out first), every physical registration material with the courses that use it and the item it counts from (linked is absent when it isn't counted yet), and the physical shop products a material can link to.",
      inputSchema: {},
      annotations: READ,
    },
    () => run(async () => ok(await inventory(ctx)))
  );

  server.registerTool(
    "inventory_link_material",
    {
      title: "Link material to inventory item",
      description:
        "Makes a physical registration material count from an existing physical shop product's variant, then sets a unit aside for every paid attendee of an upcoming class who is owed it. startingCount (units in storage now) is required when the variant isn't tracking stock yet and is ignored when it is; use inventory_record to correct a tracked count. Audited under the token's administrator.",
      inputSchema: {
        materialId: id.describe("registrationMaterials id"),
        productId: id.describe("shopProducts id of a physical product"),
        variantId: z
          .string()
          .optional()
          .describe("Needed only when the product has several variants"),
        startingCount: count.optional(),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    (args) =>
      run(async () => {
        const productId = args.productId as Id<"shopProducts">;
        await ctx.convex.mutation(api.inventory.linkMaterial, {
          materialId: args.materialId as Id<"registrationMaterials">,
          productId,
          variantId: args.variantId ?? (await onlyVariant(ctx, productId)),
          startingCount: args.startingCount,
        });
        return ok(
          { materialId: args.materialId, productId },
          "Material linked; inventory_list shows the new counts"
        );
      })
  );

  server.registerTool(
    "inventory_convert_material",
    {
      title: "Make inventory item from material",
      description:
        "Creates a physical shop product from a physical registration material (title, SKU, price, tax code), starts its count at startingCount units in storage, links the material, and sets units aside for paid upcoming attendees. listed=false keeps it inventory-only and hidden from the shop; listing needs a material price. cost is our cost per unit in cents. Audited under the token's administrator.",
      inputSchema: {
        materialId: id.describe("registrationMaterials id"),
        startingCount: count,
        cost: count.optional(),
        listed: z.boolean().default(false),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () => {
        const productId = await ctx.convex.mutation(
          api.inventory.convertMaterial,
          {
            materialId: args.materialId as Id<"registrationMaterials">,
            startingCount: args.startingCount,
            costCents: args.cost,
            listed: args.listed,
          }
        );
        return ok(
          { productId, materialId: args.materialId },
          "Inventory item created; inventory_list shows the new counts"
        );
      })
  );

  server.registerTool(
    "inventory_record",
    {
      title: "Record stock change",
      description:
        "Changes a tracked item's available count and logs it: received adds units, damaged removes them, adjustment corrects the count either way and needs a note. delta is the change in units, not the new count. Audited under the token's administrator.",
      inputSchema: {
        productId: id.describe("shopProducts id"),
        variantId: z
          .string()
          .optional()
          .describe("Needed only when the product has several variants"),
        kind: z.enum(["received", "damaged", "adjustment"]),
        delta: z.number().int(),
        note: z.string().max(500).optional(),
      },
      annotations: WRITE,
    },
    (args) =>
      run(async () => {
        const productId = args.productId as Id<"shopProducts">;
        await ctx.convex.mutation(api.inventory.adjust, {
          productId,
          variantId: args.variantId ?? (await onlyVariant(ctx, productId)),
          kind: args.kind,
          delta: args.delta,
          note: args.note,
        });
        return ok(
          { productId, kind: args.kind, delta: args.delta },
          "Stock recorded; inventory_list shows the new counts"
        );
      })
  );

  server.registerTool(
    "inventory_set_low_stock",
    {
      title: "Set low-stock alert",
      description:
        "Sets the available count at or below which staff get an email about an existing item; null turns the alert off. The email goes out when a stock change takes available from above the level to it or below, so setting a level the item is already at sends nothing. Audited under the token's administrator.",
      inputSchema: {
        productId: id.describe("shopProducts id"),
        variantId: z
          .string()
          .optional()
          .describe("Needed only when the product has several variants"),
        lowStock: count
          .nullable()
          .describe("Whole number of units, 0 or more; null turns it off"),
      },
      annotations: { ...WRITE, idempotentHint: true },
    },
    (args) =>
      run(async () => {
        const productId = args.productId as Id<"shopProducts">;
        const variantId = args.variantId ?? (await onlyVariant(ctx, productId));
        await ctx.convex.mutation(api.inventory.setLowStock, {
          productId,
          variantId,
          lowStock: args.lowStock ?? undefined,
        });
        return ok(
          { productId, variantId, lowStock: args.lowStock },
          args.lowStock === null
            ? "Low-stock alert turned off"
            : "Low-stock alert saved"
        );
      })
  );
}
