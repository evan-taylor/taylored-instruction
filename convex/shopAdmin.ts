import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, type Infer, v } from "convex/values";
import { doc } from "convex-helpers/validators";
import {
  BATCH,
  cents,
  csv,
  formatMoney,
  safeUrl,
  taxCode,
} from "../shared/registration/domain";
import { reservedProductSlug, validSlug } from "../shared/shop/domain";
import {
  productImage,
  productKind,
  productOption,
  productVariant,
  shopOrderStatus,
} from "../shared/shop/validators";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { adjustStock, packedIn, recordMovement } from "./inventoryHelpers";
import { audit, staff } from "./registrationHelpers";
import schema from "./schema";
import {
  imageUrls,
  itemSummary,
  materialForSale,
  paidTotal,
  refreshStatus,
  sellableMaterial,
  shippingNoticeKey,
  shopEmail,
  waiveShippingCharge,
} from "./shopHelpers";

async function admin(ctx: QueryCtx) {
  const actor = await staff(ctx);
  if (!actor.admin) {
    throw new ConvexError("Forbidden");
  }
  return actor;
}

export const uploadUrl = mutation({
  args: {},
  returns: v.string(),
  handler: async (ctx) => {
    await admin(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

const adminProduct = v.object({
  ...schema.tables.shopProducts.validator.fields,
  _id: v.id("shopProducts"),
  _creationTime: v.number(),
  imageUrls: v.array(v.string()),
  /** Keycode products: codes left in the pool. */
  poolAvailable: v.optional(v.number()),
  poolTitle: v.optional(v.string()),
});

async function withAdminDetails(ctx: QueryCtx, product: Doc<"shopProducts">) {
  const pool = product.materialId ? await ctx.db.get(product.materialId) : null;
  const images = await imageUrls(ctx, product.images);
  return {
    ...product,
    imageUrls: images.map((image) => image.url),
    poolAvailable: pool?.availableCount,
    poolTitle: pool?.title,
  };
}

export const products = query({
  args: { archived: v.boolean() },
  returns: v.array(adminProduct),
  handler: async (ctx, args) => {
    await admin(ctx);
    const rows = await ctx.db
      .query("shopProducts")
      .withIndex("by_archived_and_sortOrder", (q) =>
        q.eq("archived", args.archived)
      )
      .collect();
    return await Promise.all(rows.map((p) => withAdminDetails(ctx, p)));
  },
});

export const productDetail = query({
  args: { id: v.id("shopProducts") },
  returns: v.union(adminProduct, v.null()),
  handler: async (ctx, args) => {
    await admin(ctx);
    const product = await ctx.db.get(args.id);
    return product ? await withAdminDetails(ctx, product) : null;
  },
});

/**
 * Registration materials a material product can sell: shared keycode pools,
 * PDFs, and links. Keycode pools show the same levels as Materials, plus who
 * is waiting, so a shop sale never quietly starves a registered student.
 */
export const shopMaterials = query({
  args: {},
  returns: v.array(
    v.object({
      id: v.id("registrationMaterials"),
      title: v.string(),
      kind: v.union(v.literal("keycode"), v.literal("pdf"), v.literal("link")),
      defaultPrice: v.optional(v.number()),
      available: v.optional(v.number()),
      studentsWaiting: v.optional(v.number()),
      shopWaiting: v.optional(v.number()),
    })
  ),
  handler: async (ctx) => {
    await admin(ctx);
    const materials = (
      await ctx.db.query("registrationMaterials").collect()
    ).filter((m) => !m.archived && sellableMaterial(m));
    return await Promise.all(
      materials.map(async (m) => {
        const kind = m.kind as "keycode" | "pdf" | "link";
        if (kind !== "keycode") {
          return {
            id: m._id,
            title: m.title,
            kind,
            defaultPrice: m.defaultPrice,
          };
        }
        const [students, shop] = await Promise.all([
          ctx.db
            .query("registrationEntitlements")
            .withIndex(
              "by_materialId_and_sessionId_and_state_and_paidAt",
              (q) =>
                q
                  .eq("materialId", m._id)
                  .eq("sessionId", undefined)
                  .eq("state", "pending")
            )
            .take(1000),
          ctx.db
            .query("shopCodeGrants")
            .withIndex("by_materialId_and_state_and_paidAt", (q) =>
              q.eq("materialId", m._id).eq("state", "pending")
            )
            .take(1000),
        ]);
        return {
          id: m._id,
          title: m.title,
          kind,
          defaultPrice: m.defaultPrice,
          available: m.availableCount ?? 0,
          studentsWaiting: students.length,
          shopWaiting: shop.length,
        };
      })
    );
  },
});

const productInput = {
  title: v.string(),
  slug: v.string(),
  description: v.string(),
  kind: productKind,
  images: v.array(productImage),
  options: v.array(productOption),
  variants: v.array(productVariant),
  taxCode: v.optional(v.string()),
  active: v.boolean(),
  categoryIds: v.array(v.id("shopCategories")),
  instructorsOnly: v.boolean(),
  materialId: v.optional(v.id("registrationMaterials")),
  file: v.optional(
    v.object({
      storageId: v.optional(v.id("_storage")),
      url: v.optional(v.string()),
      name: v.string(),
    })
  ),
};

const productInputValidator = v.object(productInput);
type ProductInput = Infer<typeof productInputValidator>;

function validateVariants(input: ProductInput) {
  if (!input.variants.length) {
    throw new ConvexError("Add at least one price");
  }
  if (input.options.length > 3) {
    throw new ConvexError("Use at most three options");
  }
  for (const option of input.options) {
    if (!(option.name.trim() && option.values.length)) {
      throw new ConvexError("Each option needs a name and at least one value");
    }
  }
  const seen = new Set<string>();
  for (const variant of input.variants) {
    validateVariant(input, variant);
    const key = variant.options.join("\u0000");
    if (seen.has(key) || seen.has(variant.id)) {
      throw new ConvexError("Variants must be unique");
    }
    seen.add(key);
    seen.add(variant.id);
  }
}

function validateVariant(
  input: ProductInput,
  variant: ProductInput["variants"][number]
) {
  cents(variant.cents);
  if (variant.cents <= 0 && (input.active || input.kind !== "physical")) {
    throw new ConvexError("Prices must be more than $0.00");
  }
  if (variant.options.length !== input.options.length) {
    throw new ConvexError("Each variant needs one value per option");
  }
  if (
    variant.options.some(
      (value, index) => !input.options[index]?.values.includes(value)
    )
  ) {
    throw new ConvexError("Each variant must use one of its option's values");
  }
  if (variant.costCents !== undefined) {
    cents(variant.costCents);
  }
  if (variant.stock !== undefined && !Number.isSafeInteger(variant.stock)) {
    throw new ConvexError("Stock must be a whole number");
  }
  if (variant.stock !== undefined && input.kind !== "physical") {
    throw new ConvexError("Only physical products track stock");
  }
  if (
    variant.image !== undefined &&
    (variant.image < 0 || variant.image >= input.images.length)
  ) {
    throw new ConvexError("A variant points at a missing image");
  }
}

async function validateProduct(
  ctx: MutationCtx,
  input: ProductInput,
  id: Id<"shopProducts"> | undefined
) {
  if (!input.title.trim()) {
    throw new ConvexError("Enter a title");
  }
  if (!validSlug(input.slug)) {
    throw new ConvexError(
      "Use lowercase letters, numbers, and dashes for the URL"
    );
  }
  if (reservedProductSlug(input.slug)) {
    throw new ConvexError(
      `/shop/${input.slug} is a shop page; choose another URL`
    );
  }
  const clash = await ctx.db
    .query("shopProducts")
    .withIndex("by_slug", (q) => q.eq("slug", input.slug))
    .unique();
  if (clash && clash._id !== id) {
    throw new ConvexError("Another product already uses that URL");
  }
  validateVariants(input);
  const categories = await Promise.all(
    input.categoryIds.map((categoryId) => ctx.db.get(categoryId))
  );
  if (categories.some((c) => c === null)) {
    throw new ConvexError("Choose an existing category");
  }
  if (input.kind === "keycode") {
    await materialForSale(ctx, input.materialId);
  }
  if (input.kind === "file") {
    const url = input.file?.url?.trim();
    if (!(input.file?.storageId || url)) {
      throw new ConvexError("Upload a file or enter a link");
    }
  }
  return {
    ...input,
    // Parts are set on the Inventory page, so a product save never carries them.
    variants: input.variants.map((variant) => ({
      ...variant,
      parts: undefined,
    })),
    title: input.title.trim(),
    taxCode: taxCode(input.taxCode),
    materialId: input.kind === "keycode" ? input.materialId : undefined,
    file:
      input.kind === "file" && input.file
        ? {
            ...input.file,
            url: input.file.url?.trim() ? safeUrl(input.file.url) : undefined,
          }
        : undefined,
    images: input.images.map((image) => ({
      ...image,
      alt: image.alt.trim().slice(0, 300),
    })),
  };
}

/**
 * Stock in the editor can be stale: checkouts hold and release units while it
 * is open. Apply each edit as a change from the count the editor last saw.
 */
function liveStock(
  variants: ProductInput["variants"],
  existing: Doc<"shopProducts">["variants"],
  seen: { id: string; stock: number }[]
) {
  return variants.map((variant) => {
    const before = seen.find((s) => s.id === variant.id)?.stock;
    const live = existing.find((e) => e.id === variant.id)?.stock;
    if (
      before === undefined ||
      live === undefined ||
      variant.stock === undefined
    ) {
      return variant;
    }
    return { ...variant, stock: Math.max(0, live + variant.stock - before) };
  });
}

/**
 * Applies stock typed into the product editor through the movement log, so
 * the count, its history, and attendees waiting on a short item stay in step.
 */
async function recordStockEdits(
  ctx: MutationCtx,
  productId: Id<"shopProducts">,
  before: Doc<"shopProducts">["variants"],
  after: Doc<"shopProducts">["variants"],
  actor: string
) {
  const note = "Edited on the product page";
  await after.reduce(async (previous, variant) => {
    await previous;
    const old = before.find((item) => item.id === variant.id)?.stock;
    if (variant.stock === undefined || old === variant.stock) {
      return;
    }
    const product = await ctx.db.get(productId);
    if (!product) {
      return;
    }
    if (old === undefined) {
      await recordMovement(
        ctx,
        product,
        variant.id,
        { before: 0, after: variant.stock },
        { kind: "starting-count", actor, note, at: Date.now() }
      );
      return;
    }
    await adjustStock(
      ctx,
      [
        {
          productId,
          variantId: variant.id,
          quantity: Math.abs(variant.stock - old),
        },
      ],
      variant.stock > old ? 1 : -1,
      { kind: "adjustment", actor, note }
    );
  }, Promise.resolve());
}

/**
 * Refuses an edit that would stop counting a variant registration materials
 * draw from: removing it, turning off its stock tracking, or making the
 * product non-physical.
 */
async function keepInventoryLinks(
  ctx: MutationCtx,
  existing: Doc<"shopProducts">,
  kind: Doc<"shopProducts">["kind"],
  variants: { id: string; stock?: number }[]
) {
  const dropped = existing.variants.filter((old) => {
    const next = variants.find((variant) => variant.id === old.id);
    return (
      old.stock !== undefined &&
      (kind !== "physical" || next?.stock === undefined)
    );
  });
  if (!dropped.length) {
    return;
  }
  const materials = await ctx.db
    .query("registrationMaterials")
    .withIndex("by_inventoryProductId", (q) =>
      q.eq("inventory.productId", existing._id)
    )
    .take(BATCH);
  const inUse = await Promise.all(
    dropped.map(async (variant) => {
      if (variant.parts?.length) {
        return "what it's packed with";
      }
      const [main] = await packedIn(ctx, {
        productId: existing._id,
        variantId: variant.id,
      });
      if (main) {
        return main.title;
      }
      const linked = materials.find(
        (material) => material.inventory?.variantId === variant.id
      );
      if (linked) {
        return linked.title;
      }
      const [held, short] = await Promise.all(
        (["held", "short"] as const).map((state) =>
          ctx.db
            .query("inventoryHolds")
            .withIndex("by_productId_and_variantId_and_state", (q) =>
              q
                .eq("productId", existing._id)
                .eq("variantId", variant.id)
                .eq("state", state)
            )
            .first()
        )
      );
      return held || short ? "upcoming registrations" : null;
    })
  );
  const reason = inUse.find(Boolean);
  if (reason) {
    throw new ConvexError(
      `Keep tracking stock for this item: ${reason} counts from it. Change that on the Inventory page first.`
    );
  }
}

export const saveProduct = mutation({
  args: {
    id: v.optional(v.id("shopProducts")),
    ...productInput,
    stockSeen: v.optional(
      v.array(v.object({ id: v.string(), stock: v.number() }))
    ),
  },
  returns: v.id("shopProducts"),
  handler: async (ctx, { id, stockSeen, ...input }) => {
    const actor = await admin(ctx);
    const fields = await validateProduct(ctx, input, id);
    if (id) {
      const existing = await ctx.db.get(id);
      if (!existing) {
        throw new ConvexError("Product not found");
      }
      const variants = liveStock(
        fields.variants,
        existing.variants,
        stockSeen ?? []
      );
      await keepInventoryLinks(ctx, existing, fields.kind, variants);
      const before = (variantId: string) =>
        existing.variants.find((variant) => variant.id === variantId);
      await ctx.db.patch(id, {
        ...fields,
        variants: variants.map((variant) => {
          const old = before(variant.id);
          const lowStock = variant.lowStock ?? old?.lowStock;
          const kept = { ...variant, lowStock, parts: old?.parts };
          return old?.stock === undefined || variant.stock === undefined
            ? kept
            : { ...kept, stock: old.stock };
        }),
        updatedAt: Date.now(),
      });
      await recordStockEdits(
        ctx,
        id,
        existing.variants,
        variants,
        actor.userId
      );
      await audit(ctx, actor.userId, "shop-product-updated", id, fields.title);
      return id;
    }
    const last = await ctx.db
      .query("shopProducts")
      .withIndex("by_archived_and_sortOrder", (q) => q.eq("archived", false))
      .order("desc")
      .first();
    const created = await ctx.db.insert("shopProducts", {
      ...fields,
      archived: false,
      sortOrder: (last?.sortOrder ?? 0) + 1,
      updatedAt: Date.now(),
    });
    await recordStockEdits(ctx, created, [], fields.variants, actor.userId);
    await audit(
      ctx,
      actor.userId,
      "shop-product-created",
      created,
      fields.title
    );
    return created;
  },
});

/** Uploads younger than this can be discarded after a failed product save. */
const DISCARD_WINDOW_MS = 60 * 60 * 1000;

/**
 * Deletes uploads from a product save that failed. Only recent files that no
 * product uses are removed, so it cannot reach files saved elsewhere earlier.
 */
export const discardUploads = mutation({
  args: { storageIds: v.array(v.id("_storage")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await admin(ctx);
    const used = new Set(
      (await ctx.db.query("shopProducts").collect()).flatMap((product) => [
        ...product.images.map((image) => image.storageId),
        ...(product.file?.storageId ? [product.file.storageId] : []),
      ])
    );
    const cutoff = Date.now() - DISCARD_WINDOW_MS;
    await Promise.all(
      args.storageIds.map(async (storageId) => {
        const file = await ctx.db.system.get(storageId);
        if (file && file._creationTime >= cutoff && !used.has(storageId)) {
          await ctx.storage.delete(storageId);
        }
      })
    );
    return null;
  },
});

export const archiveProduct = mutation({
  args: { id: v.id("shopProducts"), archived: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const product = await ctx.db.get(args.id);
    if (!product) {
      throw new ConvexError("Product not found");
    }
    if (args.archived) {
      if (product.variants.some((variant) => variant.parts?.length)) {
        throw new ConvexError(
          `${product.title} is packed with other items. Clear its parts on the Inventory page first.`
        );
      }
      const mains = await Promise.all(
        product.variants.map((variant) =>
          packedIn(ctx, { productId: product._id, variantId: variant.id })
        )
      );
      const [main] = mains.flat();
      if (main) {
        throw new ConvexError(
          `${main.title} is packed with this item. Change its parts on the Inventory page first.`
        );
      }
    }
    await ctx.db.patch(args.id, {
      archived: args.archived,
      updatedAt: Date.now(),
    });
    await audit(
      ctx,
      actor.userId,
      args.archived ? "shop-product-archived" : "shop-product-restored",
      args.id,
      product.title
    );
    return null;
  },
});

/** Stores the listed order; products left out keep their place after them. */
export const reorderProducts = mutation({
  args: { ids: v.array(v.id("shopProducts")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await admin(ctx);
    await Promise.all(
      args.ids.map((id, index) => ctx.db.patch(id, { sortOrder: index + 1 }))
    );
    return null;
  },
});

export const categories = query({
  args: {},
  returns: v.array(
    v.object({
      ...schema.tables.shopCategories.validator.fields,
      _id: v.id("shopCategories"),
      _creationTime: v.number(),
      productCount: v.number(),
    })
  ),
  handler: async (ctx) => {
    await admin(ctx);
    const [rows, all] = await Promise.all([
      ctx.db.query("shopCategories").withIndex("by_sortOrder").collect(),
      ctx.db.query("shopProducts").collect(),
    ]);
    return rows.map((row) => ({
      ...row,
      productCount: all.filter(
        (p) => !p.archived && p.categoryIds.includes(row._id)
      ).length,
    }));
  },
});

export const saveCategory = mutation({
  args: {
    id: v.optional(v.id("shopCategories")),
    title: v.string(),
    slug: v.string(),
    description: v.optional(v.string()),
  },
  returns: v.id("shopCategories"),
  handler: async (ctx, { id, ...input }) => {
    const actor = await admin(ctx);
    const title = input.title.trim();
    if (!title) {
      throw new ConvexError("Enter a category name");
    }
    if (!validSlug(input.slug)) {
      throw new ConvexError(
        "Use lowercase letters, numbers, and dashes for the URL"
      );
    }
    const clash = await ctx.db
      .query("shopCategories")
      .withIndex("by_slug", (q) => q.eq("slug", input.slug))
      .unique();
    if (clash && clash._id !== id) {
      throw new ConvexError("Another category already uses that URL");
    }
    const fields = {
      title,
      slug: input.slug,
      description: input.description?.trim() || undefined,
    };
    if (id) {
      await ctx.db.patch(id, fields);
      return id;
    }
    const last = await ctx.db
      .query("shopCategories")
      .withIndex("by_sortOrder")
      .order("desc")
      .first();
    const created = await ctx.db.insert("shopCategories", {
      ...fields,
      sortOrder: (last?.sortOrder ?? 0) + 1,
    });
    await audit(ctx, actor.userId, "shop-category-created", created, title);
    return created;
  },
});

export const deleteCategory = mutation({
  args: { id: v.id("shopCategories") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const all = await ctx.db.query("shopProducts").collect();
    await Promise.all(
      all
        .filter((p) => p.categoryIds.includes(args.id))
        .map((p) =>
          ctx.db.patch(p._id, {
            categoryIds: p.categoryIds.filter((c) => c !== args.id),
          })
        )
    );
    await ctx.db.delete(args.id);
    await audit(ctx, actor.userId, "shop-category-deleted", args.id, "");
    return null;
  },
});

export const reorderCategories = mutation({
  args: { ids: v.array(v.id("shopCategories")) },
  returns: v.null(),
  handler: async (ctx, args) => {
    await admin(ctx);
    await Promise.all(
      args.ids.map((id, index) => ctx.db.patch(id, { sortOrder: index + 1 }))
    );
    return null;
  },
});

const orderRow = v.object({
  ...schema.tables.shopOrders.validator.fields,
  _id: v.id("shopOrders"),
  _creationTime: v.number(),
});

/** Paid shop orders, newest first; open and expired checkouts stay hidden. */
export const orders = query({
  args: {
    status: v.optional(shopOrderStatus),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(orderRow),
  handler: async (ctx, args) => {
    await admin(ctx);
    const { status } = args;
    if (status) {
      return await ctx.db
        .query("shopOrders")
        .withIndex("by_status", (q) => q.eq("status", status))
        .order("desc")
        .paginate(args.paginationOpts);
    }
    return await ctx.db
      .query("shopOrders")
      .order("desc")
      .filter((q) =>
        q.and(
          q.neq(q.field("status"), "checkout"),
          q.neq(q.field("status"), "expired")
        )
      )
      .paginate(args.paginationOpts);
  },
});

/** The admin shows "1000+" once a status has more orders than this. */
const ORDER_COUNT_CAP = 1000;

export const orderCounts = query({
  args: {},
  returns: v.record(v.string(), v.number()),
  handler: async (ctx) => {
    await admin(ctx);
    const statuses = [
      "invoiced",
      "paid",
      "awaiting_shipping",
      "shipped",
      "fulfilled",
      "refunded",
    ] as const;
    const counts = await Promise.all(
      statuses.map(async (status) => {
        const rows = await ctx.db
          .query("shopOrders")
          .withIndex("by_status", (q) => q.eq("status", status))
          .take(ORDER_COUNT_CAP + 1);
        return [status, rows.length] as const;
      })
    );
    return Object.fromEntries(counts);
  },
});

export const orderDetail = query({
  args: { id: v.id("shopOrders") },
  returns: v.union(
    v.object({
      order: orderRow,
      paid: v.number(),
      codes: v.array(doc(schema, "shopCodeGrants")),
      refunds: v.array(doc(schema, "shopRefunds")),
      activity: v.array(doc(schema, "registrationActivity")),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    await admin(ctx);
    const order = await ctx.db.get(args.id);
    if (!order) {
      return null;
    }
    const [codes, refunds, activity] = await Promise.all([
      ctx.db
        .query("shopCodeGrants")
        .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
        .collect(),
      ctx.db
        .query("shopRefunds")
        .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
        .collect(),
      ctx.db
        .query("registrationActivity")
        .withIndex("by_entity", (q) => q.eq("entity", order._id))
        .take(100),
    ]);
    return { order, paid: paidTotal(order), codes, refunds, activity };
  },
});

async function paidPhysicalOrder(ctx: QueryCtx, id: Id<"shopOrders">) {
  const order = await ctx.db.get(id);
  if (!(order?.paidAt && order.shipping)) {
    throw new ConvexError("This order has nothing to ship");
  }
  return order as Doc<"shopOrders"> & {
    shipping: NonNullable<Doc<"shopOrders">["shipping"]>;
  };
}

/**
 * Emails the buyer the shipping amount, then charges the card saved at
 * checkout through a Stripe invoice. A decline or authentication request
 * emails the buyer Stripe's hosted payment page instead.
 */
export const chargeShipping = mutation({
  args: { id: v.id("shopOrders"), cents: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    cents(args.cents);
    if (args.cents <= 0) {
      throw new ConvexError("Enter the shipping cost, or waive shipping");
    }
    const order = await paidPhysicalOrder(ctx, args.id);
    if (order.shipping.state !== "pending") {
      throw new ConvexError(
        "Shipping is already charged, waived, or in progress"
      );
    }
    if (
      !(order.stripeCustomerId && (order.paymentMethod || order.staffCreated))
    ) {
      throw new ConvexError(
        "No saved card on this order. Waive shipping or contact the buyer."
      );
    }
    if (order.status === "refunded") {
      throw new ConvexError("This order was refunded");
    }
    const at = Date.now();
    await ctx.db.patch(order._id, {
      shipping: {
        state: "charging",
        cents: args.cents,
        at,
        actor: actor.userId,
      },
    });
    await shopEmail(
      ctx,
      order,
      shippingNoticeKey(order._id, at),
      `Shipping for order ${order.number}: ${formatMoney(args.cents)}`,
      [
        `We've ordered your items from our distributor. Shipping for order ${order.number} is ${formatMoney(args.cents)}, plus any sales tax that applies.`,
        order.paymentMethod
          ? "As agreed at checkout, we're charging it to the card you used. You'll get a receipt once the charge goes through."
          : "You'll get a separate email with a secure link to pay it.",
      ].join("\n")
    );
    await audit(
      ctx,
      actor.userId,
      "shop-shipping-requested",
      order._id,
      formatMoney(args.cents)
    );
    await ctx.scheduler.runAfter(0, internal.shopCheckout.chargeShipping, {
      orderId: order._id,
    });
    return null;
  },
});

/**
 * Makes shipping free. After a payment link went out, the open Stripe invoice
 * is voided first so the buyer can't pay it, and shipping is marked waived
 * once Stripe confirms.
 */
export const waiveShipping = mutation({
  args: { id: v.id("shopOrders"), note: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const order = await paidPhysicalOrder(ctx, args.id);
    const note = args.note.trim() || undefined;
    const { shipping } = order;
    if (shipping.state === "link_sent" && shipping.invoiceId) {
      await ctx.db.patch(order._id, {
        shipping: { ...shipping, state: "voiding", actor: actor.userId, note },
      });
      await audit(
        ctx,
        actor.userId,
        "shop-shipping-void-requested",
        order._id,
        shipping.invoiceId
      );
      await ctx.scheduler.runAfter(0, internal.shopCheckout.voidShipping, {
        orderId: order._id,
      });
      return null;
    }
    if (shipping.state !== "pending") {
      throw new ConvexError(
        "Shipping is already charged, waived, or in progress"
      );
    }
    await waiveShippingCharge(ctx, order, actor.userId, note);
    return null;
  },
});

const TRACKING_URLS: Record<string, (n: string) => string> = {
  UPS: (n) => `https://www.ups.com/track?tracknum=${encodeURIComponent(n)}`,
  USPS: (n) =>
    `https://tools.usps.com/go/TrackConfirmAction?tLabels=${encodeURIComponent(n)}`,
  FedEx: (n) =>
    `https://www.fedex.com/fedextrack/?trknbr=${encodeURIComponent(n)}`,
};

export const markShipped = mutation({
  args: {
    id: v.id("shopOrders"),
    carrier: v.string(),
    number: v.string(),
    url: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const order = await paidPhysicalOrder(ctx, args.id);
    if (!["paid", "waived"].includes(order.shipping.state)) {
      throw new ConvexError(
        "Charge or waive shipping before marking it shipped"
      );
    }
    const carrier = args.carrier.trim();
    const number = args.number.trim();
    if (!(carrier && number)) {
      throw new ConvexError("Enter the carrier and tracking number");
    }
    const url = args.url?.trim()
      ? safeUrl(args.url)
      : TRACKING_URLS[carrier]?.(number);
    await ctx.db.patch(order._id, {
      tracking: { carrier, number, url },
      shippedAt: order.shippedAt ?? Date.now(),
    });
    await refreshStatus(ctx, order._id);
    await shopEmail(
      ctx,
      order,
      `shop-shipped:${order._id}:${number}`,
      `Order ${order.number} has shipped`,
      `Your order ${order.number} is on its way with ${carrier}. Tracking number: ${number}`,
      url ? { label: "Track your package", url } : undefined
    );
    await audit(
      ctx,
      actor.userId,
      "shop-shipped",
      order._id,
      `${carrier} ${number}`
    );
    return null;
  },
});

export const markDelivered = mutation({
  args: { id: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const order = await paidPhysicalOrder(ctx, args.id);
    if (order.shippedAt === undefined) {
      throw new ConvexError("Mark the order shipped first");
    }
    await ctx.db.patch(order._id, { deliveredAt: Date.now() });
    await refreshStatus(ctx, order._id);
    await audit(ctx, actor.userId, "shop-fulfilled", order._id, "");
    return null;
  },
});

/** Staff delivered the hand-delivered items, such as eCards assigned in AHA. */
export const markStaffDelivered = mutation({
  args: { id: v.id("shopOrders"), note: v.optional(v.string()) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const order = await ctx.db.get(args.id);
    const manual = order?.lines.filter((line) => line.kind === "manual") ?? [];
    if (!(order?.paidAt && manual.length)) {
      throw new ConvexError("This order has nothing for staff to deliver");
    }
    if (order.staffDelivery) {
      throw new ConvexError("Already marked delivered");
    }
    const note = args.note?.trim().slice(0, 1000) || undefined;
    await ctx.db.patch(order._id, {
      staffDelivery: { at: Date.now(), actor: actor.userId, note },
    });
    await refreshStatus(ctx, order._id);
    await shopEmail(
      ctx,
      order,
      `shop-delivered:${order._id}`,
      `Order ${order.number} is delivered`,
      [
        `We've delivered these items from order ${order.number}:`,
        itemSummary(manual),
        note ?? "",
      ]
        .filter(Boolean)
        .join("\n")
    );
    await audit(
      ctx,
      actor.userId,
      "shop-staff-delivered",
      order._id,
      note ?? ""
    );
    return null;
  },
});

export const saveNotes = mutation({
  args: { id: v.id("shopOrders"), notes: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await admin(ctx);
    await ctx.db.patch(args.id, { notes: args.notes.slice(0, 4000) });
    return null;
  },
});

/** Refunds part of one Stripe payment: the checkout or the shipping charge. */
export const requestRefund = mutation({
  args: {
    id: v.id("shopOrders"),
    payment: v.union(v.literal("items"), v.literal("shipping")),
    cents: v.number(),
    key: v.string(),
    reason: v.string(),
  },
  returns: v.id("shopRefunds"),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    cents(args.cents);
    if (!args.reason.trim() || args.cents <= 0 || args.key.length < 24) {
      throw new ConvexError(
        "Refund amount, reason, and operation key required"
      );
    }
    const previous = await ctx.db
      .query("shopRefunds")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    if (previous) {
      return previous._id;
    }
    const order = await ctx.db.get(args.id);
    if (!order?.paidAt) {
      throw new ConvexError("Only paid orders can be refunded");
    }
    const refunds = await ctx.db
      .query("shopRefunds")
      .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
      .collect();
    const shippingIntent =
      order.shipping?.state === "paid"
        ? order.shipping.paymentIntent
        : undefined;
    const paymentIntent =
      args.payment === "items" ? order.paymentIntent : shippingIntent;
    const charged =
      args.payment === "items"
        ? order.subtotal + order.tax
        : (order.shipping?.cents ?? 0) + (order.shipping?.tax ?? 0);
    const used = refunds
      .filter((r) => r.payment === args.payment && r.state !== "failed")
      .reduce((sum, r) => sum + r.cents, 0);
    if (!paymentIntent || args.cents > charged - used) {
      throw new ConvexError("Refund exceeds what remains of that payment");
    }
    await ctx.db.patch(order._id, {
      refundReserved: order.refundReserved + args.cents,
    });
    const id = await ctx.db.insert("shopRefunds", {
      orderId: order._id,
      key: args.key,
      cents: args.cents,
      reason: args.reason.trim(),
      actor: actor.userId,
      payment: args.payment,
      paymentIntent,
      state: "pending",
    });
    await audit(
      ctx,
      actor.userId,
      "shop-refund-requested",
      order._id,
      `${formatMoney(args.cents)}: ${args.reason.trim()}`
    );
    await ctx.scheduler.runAfter(0, internal.shopCheckout.refund, { id });
    return id;
  },
});

const STATUS_LABELS: Record<Doc<"shopOrders">["status"], string> = {
  checkout: "Checkout open",
  expired: "Expired",
  invoiced: "Invoiced",
  voided: "Voided",
  paid: "Paid",
  awaiting_shipping: "Awaiting shipping charge",
  shipped: "Shipped",
  fulfilled: "Fulfilled",
  refunded: "Refunded",
};

export function shopStatusLabel(status: Doc<"shopOrders">["status"]) {
  return STATUS_LABELS[status];
}

/** One CSV page of paid orders, one row per line item. */
export const exportOrders = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: v.object({
    csv: v.string(),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await admin(ctx);
    const page = await ctx.db
      .query("shopOrders")
      .order("desc")
      .filter((q) =>
        q.and(
          q.neq(q.field("status"), "checkout"),
          q.neq(q.field("status"), "expired")
        )
      )
      .paginate(args.paginationOpts);
    const dollars = (value: number) => (value / 100).toFixed(2);
    const rows = page.page.flatMap((order) =>
      order.lines.map((line) => [
        order.number,
        new Date(order.paidAt ?? order._creationTime).toISOString(),
        STATUS_LABELS[order.status],
        order.name,
        order.email,
        line.title,
        line.variantTitle,
        line.sku ?? "",
        String(line.quantity),
        dollars(line.cents),
        dollars(order.subtotal),
        dollars(order.tax),
        order.shipping?.state ?? "",
        dollars(
          order.shipping?.state === "paid"
            ? (order.shipping.cents ?? 0) + (order.shipping.tax ?? 0)
            : 0
        ),
        dollars(order.refunded),
        order.tracking
          ? `${order.tracking.carrier} ${order.tracking.number}`
          : "",
        order.shippingAddress
          ? [
              order.shippingAddress.line1,
              order.shippingAddress.line2,
              order.shippingAddress.city,
              order.shippingAddress.state,
              order.shippingAddress.postalCode,
            ]
              .filter(Boolean)
              .join(", ")
          : "",
      ])
    );
    return {
      csv: csv([
        [
          "Order",
          "Paid at",
          "Status",
          "Name",
          "Email",
          "Product",
          "Variant",
          "SKU",
          "Quantity",
          "Unit price",
          "Items subtotal",
          "Items tax",
          "Shipping",
          "Shipping charged",
          "Refunded",
          "Tracking",
          "Ship to",
        ],
        ...rows,
      ]),
      continueCursor: page.continueCursor,
      isDone: page.isDone,
    };
  },
});
