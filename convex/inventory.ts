import { paginationOptsValidator } from "convex/server";
import { ConvexError, v } from "convex/values";
import { ADMIN_EMAILS } from "../shared/adminEmails";
import { BATCH, cents } from "../shared/registration/domain";
import { slugify } from "../shared/shop/domain";
import { inventoryMovementKind } from "../shared/shop/validators";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import {
  adjustStock,
  recordMovement,
  settleStartedHolds,
  syncSeatInventory,
  upcoming,
} from "./inventoryHelpers";
import { audit, enqueue, staff } from "./registrationHelpers";
import { variantLabel } from "./shopHelpers";

/** Attendees a session summary or a link backfill reads at most. */
const SEAT_CAP = 500;

async function admin(ctx: QueryCtx) {
  const actor = await staff(ctx);
  if (!actor.admin) {
    throw new ConvexError("Forbidden");
  }
  return actor;
}

function staffInbox() {
  return process.env.REGISTRATION_ADMIN_EMAIL ?? ADMIN_EMAILS[0] ?? "";
}

function itemName(product: Doc<"shopProducts">, variantId: string) {
  const variant = product.variants.find((item) => item.id === variantId);
  const label = variant ? variantLabel(product, variant) : "";
  return label ? `${product.title} (${label})` : product.title;
}

/**
 * Units set aside for classes still ahead, and attendees still waiting on one.
 * Holds for classes that already happened are settled on a schedule, so every
 * held or short hold here is still outstanding.
 */
async function reservations(
  ctx: QueryCtx,
  productId: Id<"shopProducts">,
  variantId: string
) {
  const count = async (state: "held" | "short") => {
    const holds = await ctx.db
      .query("inventoryHolds")
      .withIndex("by_productId_and_variantId_and_state", (q) =>
        q
          .eq("productId", productId)
          .eq("variantId", variantId)
          .eq("state", state)
      )
      .collect();
    return holds.length;
  };
  const [reserved, short] = await Promise.all([count("held"), count("short")]);
  return { reserved, short };
}

const itemRow = v.object({
  productId: v.id("shopProducts"),
  variantId: v.string(),
  title: v.string(),
  sku: v.optional(v.string()),
  listed: v.boolean(),
  available: v.number(),
  reserved: v.number(),
  onHand: v.number(),
  short: v.number(),
  lowStock: v.optional(v.number()),
  costCents: v.optional(v.number()),
  materials: v.array(
    v.object({ id: v.id("registrationMaterials"), title: v.string() })
  ),
});

const materialRow = v.object({
  id: v.id("registrationMaterials"),
  title: v.string(),
  sku: v.optional(v.string()),
  defaultPrice: v.optional(v.number()),
  blockWhenOut: v.boolean(),
  linked: v.optional(
    v.object({
      productId: v.id("shopProducts"),
      variantId: v.string(),
      title: v.string(),
    })
  ),
});

/** Every tracked physical item, with what is set aside for upcoming classes. */
export const items = query({
  args: {},
  returns: v.object({
    items: v.array(itemRow),
    materials: v.array(materialRow),
    products: v.array(
      v.object({
        productId: v.id("shopProducts"),
        variantId: v.string(),
        title: v.string(),
        tracked: v.boolean(),
      })
    ),
  }),
  handler: async (ctx) => {
    await admin(ctx);
    const [products, allMaterials] = await Promise.all([
      ctx.db
        .query("shopProducts")
        .withIndex("by_archived_and_sortOrder", (q) => q.eq("archived", false))
        .take(BATCH),
      ctx.db.query("registrationMaterials").take(BATCH * 2),
    ]);
    const physical = products.filter((product) => product.kind === "physical");
    const materials = allMaterials.filter(
      (material) => material.kind === "physical" && !material.archived
    );
    const linkedTo = (productId: Id<"shopProducts">, variantId: string) =>
      materials
        .filter(
          (material) =>
            material.inventory?.productId === productId &&
            material.inventory.variantId === variantId
        )
        .map((material) => ({ id: material._id, title: material.title }));
    const tracked = physical.flatMap((product) =>
      product.variants
        .filter((variant) => variant.stock !== undefined)
        .map((variant) => ({ product, variant }))
    );
    const rows = await Promise.all(
      tracked.map(async ({ product, variant }) => {
        const available = variant.stock ?? 0;
        const { reserved, short } = await reservations(
          ctx,
          product._id,
          variant.id
        );
        return {
          productId: product._id,
          variantId: variant.id,
          title: itemName(product, variant.id),
          sku: variant.sku,
          listed: product.active,
          available,
          reserved,
          onHand: available + reserved,
          short,
          lowStock: variant.lowStock,
          costCents: variant.costCents,
          materials: linkedTo(product._id, variant.id),
        };
      })
    );
    return {
      items: rows,
      materials: await Promise.all(
        materials.map(async (material) => {
          const linked = material.inventory;
          const product = linked ? await ctx.db.get(linked.productId) : null;
          return {
            id: material._id,
            title: material.title,
            sku: material.sku,
            defaultPrice: material.defaultPrice,
            blockWhenOut: material.blockWhenOut ?? false,
            linked:
              linked && product
                ? { ...linked, title: itemName(product, linked.variantId) }
                : undefined,
          };
        })
      ),
      products: physical.flatMap((product) =>
        product.variants.map((variant) => ({
          productId: product._id,
          variantId: variant.id,
          title: itemName(product, variant.id),
          tracked: variant.stock !== undefined,
        }))
      ),
    };
  },
});

/** The movement log, newest first, for one item or every item. */
export const movements = query({
  args: {
    item: v.optional(
      v.object({ productId: v.id("shopProducts"), variantId: v.string() })
    ),
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(
      v.object({
        id: v.id("inventoryMovements"),
        at: v.number(),
        item: v.string(),
        sku: v.optional(v.string()),
        kind: inventoryMovementKind,
        delta: v.number(),
        stock: v.number(),
        note: v.optional(v.string()),
        order: v.optional(
          v.object({ id: v.id("shopOrders"), number: v.string() })
        ),
        attendee: v.optional(v.string()),
        sessionId: v.optional(v.id("registrationSessions")),
        actor: v.optional(v.string()),
      })
    ),
    continueCursor: v.string(),
    isDone: v.boolean(),
  }),
  handler: async (ctx, args) => {
    await admin(ctx);
    const { item } = args;
    const result = await (item
      ? ctx.db
          .query("inventoryMovements")
          .withIndex("by_productId_and_variantId_and_at", (q) =>
            q.eq("productId", item.productId).eq("variantId", item.variantId)
          )
      : ctx.db.query("inventoryMovements").withIndex("by_at")
    )
      .order("desc")
      .paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (movement) => {
        const [product, order, seat] = await Promise.all([
          ctx.db.get(movement.productId),
          movement.orderId ? ctx.db.get(movement.orderId) : null,
          movement.seatId ? ctx.db.get(movement.seatId) : null,
        ]);
        const actorId = movement.actor
          ? ctx.db.normalizeId("users", movement.actor)
          : null;
        const actor = actorId ? await ctx.db.get(actorId) : null;
        return {
          id: movement._id,
          at: movement.at,
          item: product
            ? itemName(product, movement.variantId)
            : "Deleted product",
          sku: product?.variants.find((x) => x.id === movement.variantId)?.sku,
          kind: movement.kind,
          delta: movement.delta,
          stock: movement.stock,
          note: movement.note,
          order: order ? { id: order._id, number: order.number } : undefined,
          attendee: seat?.name,
          sessionId: seat?.sessionId,
          actor: actor?.email ?? undefined,
        };
      })
    );
    return {
      page,
      continueCursor: result.continueCursor,
      isDone: result.isDone,
    };
  },
});

async function trackedVariant(
  ctx: QueryCtx,
  productId: Id<"shopProducts">,
  variantId: string
) {
  const product = await ctx.db.get(productId);
  const variant = product?.variants.find((item) => item.id === variantId);
  if (!(product && variant) || product.kind !== "physical") {
    throw new ConvexError("Choose a physical shop item");
  }
  return { product, variant };
}

/** Staff record stock that arrived, was damaged, or was counted differently. */
export const adjust = mutation({
  args: {
    productId: v.id("shopProducts"),
    variantId: v.string(),
    kind: v.union(
      v.literal("received"),
      v.literal("damaged"),
      v.literal("adjustment")
    ),
    delta: v.number(),
    note: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const { product, variant } = await trackedVariant(
      ctx,
      args.productId,
      args.variantId
    );
    if (variant.stock === undefined) {
      throw new ConvexError("Turn on stock tracking for this item first");
    }
    const note = args.note?.trim().slice(0, 500) || undefined;
    if (!Number.isSafeInteger(args.delta) || args.delta === 0) {
      throw new ConvexError("Enter a whole number of units");
    }
    if (args.kind === "received" && args.delta < 0) {
      throw new ConvexError("Received stock adds units");
    }
    if (args.kind === "damaged" && args.delta > 0) {
      throw new ConvexError("Damaged stock removes units");
    }
    if (args.kind === "adjustment" && !note) {
      throw new ConvexError("Say why the count changed");
    }
    if (args.delta < 0 && -args.delta > variant.stock) {
      throw new ConvexError(
        `Only ${variant.stock} available; units set aside for classes can't be removed here`
      );
    }
    await adjustStock(
      ctx,
      [
        {
          productId: product._id,
          variantId: variant.id,
          quantity: Math.abs(args.delta),
        },
      ],
      args.delta > 0 ? 1 : -1,
      { kind: args.kind, actor: actor.userId, note }
    );
    await audit(
      ctx,
      actor.userId,
      "inventory-adjusted",
      product._id,
      `${args.delta > 0 ? "+" : ""}${args.delta} ${itemName(product, variant.id)}${note ? `: ${note}` : ""}`
    );
    return null;
  },
});

/** The available count at or below which staff get a low-stock email. */
export const setLowStock = mutation({
  args: {
    productId: v.id("shopProducts"),
    variantId: v.string(),
    lowStock: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const { product } = await trackedVariant(
      ctx,
      args.productId,
      args.variantId
    );
    if (
      args.lowStock !== undefined &&
      !(Number.isSafeInteger(args.lowStock) && args.lowStock >= 0)
    ) {
      throw new ConvexError("Enter a whole number of units");
    }
    await ctx.db.patch(product._id, {
      variants: product.variants.map((variant) =>
        variant.id === args.variantId
          ? { ...variant, lowStock: args.lowStock }
          : variant
      ),
    });
    await audit(
      ctx,
      actor.userId,
      "inventory-low-stock-set",
      product._id,
      `${itemName(product, args.variantId)}: ${args.lowStock ?? "off"}`
    );
    return null;
  },
});

async function physicalMaterial(
  ctx: QueryCtx,
  materialId: Id<"registrationMaterials">
) {
  const material = await ctx.db.get(materialId);
  if (material?.kind !== "physical") {
    throw new ConvexError("Choose a physical registration material");
  }
  return material;
}

export const setBlockWhenOut = mutation({
  args: { materialId: v.id("registrationMaterials"), block: v.boolean() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const material = await physicalMaterial(ctx, args.materialId);
    await ctx.db.patch(material._id, { blockWhenOut: args.block });
    await audit(
      ctx,
      actor.userId,
      "inventory-block-when-out",
      material._id,
      `${material.title}: ${args.block ? "on" : "off"}`
    );
    return null;
  },
});

/**
 * Points a material at its inventory item, then sets a unit aside for every
 * paid attendee of an upcoming class who is still owed one.
 */
async function link(
  ctx: MutationCtx,
  material: Doc<"registrationMaterials">,
  productId: Id<"shopProducts">,
  variantId: string
) {
  await ctx.db.patch(material._id, { inventory: { productId, variantId } });
  await backfill(ctx, material._id, null);
}

/** Sets units aside for one page of attendees owed a material, then the next. */
async function backfill(
  ctx: MutationCtx,
  materialId: Id<"registrationMaterials">,
  cursor: string | null
) {
  const page = await ctx.db
    .query("registrationEntitlements")
    .withIndex("by_materialId_and_state_and_paidAt", (q) =>
      q.eq("materialId", materialId).eq("state", "pending")
    )
    .paginate({ cursor, numItems: BATCH });
  await page.page.reduce(async (before, entitlement) => {
    await before;
    const seat = await ctx.db.get(entitlement.seatId);
    if (seat && (await upcoming(ctx, seat))) {
      await syncSeatInventory(ctx, seat._id);
    }
  }, Promise.resolve());
  if (!page.isDone) {
    await ctx.scheduler.runAfter(0, internal.inventory.backfillHolds, {
      materialId,
      cursor: page.continueCursor,
    });
  }
}

export const backfillHolds = internalMutation({
  args: {
    materialId: v.id("registrationMaterials"),
    cursor: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    await backfill(ctx, args.materialId, args.cursor);
    return null;
  },
});

/** Settles holds for classes whose date has passed, a page at a time. */
export const settleStarted = internalMutation({
  args: {
    state: v.union(v.literal("held"), v.literal("short")),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const page = await settleStartedHolds(ctx, args.state, args.cursor);
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.inventory.settleStarted, {
        state: args.state,
        cursor: page.continueCursor,
      });
    } else if (args.state === "held") {
      await ctx.scheduler.runAfter(0, internal.inventory.settleStarted, {
        state: "short",
        cursor: null,
      });
    }
    return null;
  },
});

/** Starts counting an untracked variant at the number staff entered. */
async function startCount(
  ctx: MutationCtx,
  product: Doc<"shopProducts">,
  variantId: string,
  count: number,
  actor: string
) {
  if (!(Number.isSafeInteger(count) && count >= 0)) {
    throw new ConvexError("Enter how many are in storage now");
  }
  await ctx.db.patch(product._id, {
    variants: product.variants.map((variant) =>
      variant.id === variantId ? { ...variant, stock: count } : variant
    ),
    updatedAt: Date.now(),
  });
  await recordMovement(
    ctx,
    product,
    variantId,
    { before: 0, after: count },
    { kind: "starting-count", actor, at: Date.now() }
  );
}

/** Links a physical material to an existing physical shop item. */
export const linkMaterial = mutation({
  args: {
    materialId: v.id("registrationMaterials"),
    productId: v.id("shopProducts"),
    variantId: v.string(),
    /** Required when the item isn't tracking stock yet. */
    startingCount: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const material = await physicalMaterial(ctx, args.materialId);
    const { product, variant } = await trackedVariant(
      ctx,
      args.productId,
      args.variantId
    );
    if (variant.stock === undefined) {
      if (args.startingCount === undefined) {
        throw new ConvexError("Enter how many are in storage now");
      }
      await startCount(
        ctx,
        product,
        variant.id,
        args.startingCount,
        actor.userId
      );
    }
    await link(ctx, material, product._id, variant.id);
    await audit(
      ctx,
      actor.userId,
      "inventory-material-linked",
      material._id,
      `${material.title} → ${itemName(product, variant.id)}`
    );
    return null;
  },
});

/** Makes a new physical shop item from a material and links it. */
export const convertMaterial = mutation({
  args: {
    materialId: v.id("registrationMaterials"),
    startingCount: v.number(),
    costCents: v.optional(v.number()),
    /** Also sell it in the shop; otherwise it only tracks inventory. */
    listed: v.boolean(),
  },
  returns: v.id("shopProducts"),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const material = await physicalMaterial(ctx, args.materialId);
    if (args.costCents !== undefined) {
      cents(args.costCents);
    }
    const price = material.defaultPrice ?? 0;
    if (args.listed && price <= 0) {
      throw new ConvexError(
        "Give the material a price before listing it in the shop"
      );
    }
    const base = slugify(material.title) || "item";
    const similar = await ctx.db
      .query("shopProducts")
      .withIndex("by_slug", (q) => q.gte("slug", base).lt("slug", `${base}.`))
      .take(BATCH);
    const used = new Set(similar.map((existing) => existing.slug));
    const suffix =
      Array.from({ length: BATCH }, (_, i) => i + 2).find(
        (n) => !used.has(`${base}-${n}`)
      ) ?? Date.now();
    const slug = used.has(base) ? `${base}-${suffix}` : base;
    const last = await ctx.db
      .query("shopProducts")
      .withIndex("by_archived_and_sortOrder", (q) => q.eq("archived", false))
      .order("desc")
      .first();
    const productId = await ctx.db.insert("shopProducts", {
      title: material.title,
      slug,
      description: material.description ?? material.summary ?? "",
      kind: "physical",
      images: [],
      options: [],
      variants: [
        {
          id: "default",
          options: [],
          cents: price,
          sku: material.sku,
          costCents: args.costCents,
        },
      ],
      taxCode: material.taxCode,
      active: args.listed,
      archived: false,
      categoryIds: [],
      sortOrder: (last?.sortOrder ?? 0) + 1,
      instructorsOnly: false,
      updatedAt: Date.now(),
    });
    const product = (await ctx.db.get(productId)) as Doc<"shopProducts">;
    await startCount(ctx, product, "default", args.startingCount, actor.userId);
    await link(ctx, material, productId, "default");
    await audit(
      ctx,
      actor.userId,
      "inventory-material-converted",
      material._id,
      `${material.title}: ${args.startingCount} in storage`
    );
    return productId;
  },
});

/** What instructors bring to one class: each attendee's physical items. */
export const sessionItems = query({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.object({
    totals: v.array(
      v.object({
        title: v.string(),
        owed: v.number(),
        handedOut: v.number(),
        short: v.number(),
      })
    ),
    attendees: v.array(
      v.object({
        seatId: v.id("registrationSeats"),
        name: v.string(),
        items: v.array(
          v.object({
            title: v.string(),
            handedOut: v.boolean(),
            short: v.boolean(),
          })
        ),
      })
    ),
  }),
  handler: async (ctx, args) => {
    await staff(ctx, args.sessionId);
    const seats = await ctx.db
      .query("registrationSeats")
      .withIndex("by_sessionId_and_state", (q) =>
        q.eq("sessionId", args.sessionId).eq("state", "active")
      )
      .take(SEAT_CAP);
    const attendees = await Promise.all(
      seats.map(async (seat) => {
        const [entitlements, holds] = await Promise.all([
          ctx.db
            .query("registrationEntitlements")
            .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
            .take(BATCH),
          ctx.db
            .query("inventoryHolds")
            .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
            .take(BATCH),
        ]);
        const owed = entitlements
          .filter(
            (e) =>
              e.kind === "physical" &&
              (e.state === "pending" || e.state === "fulfilled")
          )
          .map((e) => ({
            title: e.title,
            handedOut: e.state === "fulfilled",
            short:
              e.state === "pending" &&
              holds.some(
                (hold) =>
                  hold.materialId === e.materialId && hold.state === "short"
              ),
          }));
        return { seatId: seat._id, name: seat.name, items: owed };
      })
    );
    const withItems = attendees
      .filter((attendee) => attendee.items.length)
      .sort((a, b) => a.name.localeCompare(b.name));
    const titles = [
      ...new Set(withItems.flatMap((a) => a.items.map((item) => item.title))),
    ].sort();
    const totals = titles.map((title) => {
      const all = withItems.flatMap((a) =>
        a.items.filter((item) => item.title === title)
      );
      return {
        title,
        owed: all.length,
        handedOut: all.filter((item) => item.handedOut).length,
        short: all.filter((item) => item.short).length,
      };
    });
    return { totals, attendees: withItems };
  },
});

export const lowStockAlert = internalMutation({
  args: { productId: v.id("shopProducts"), variantId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const product = await ctx.db.get(args.productId);
    const variant = product?.variants.find(
      (item) => item.id === args.variantId
    );
    if (!(product && variant) || variant.stock === undefined) {
      return null;
    }
    const name = itemName(product, variant.id);
    await enqueue(ctx, {
      key: `inventory-low:${product._id}:${variant.id}:${Date.now()}`,
      kind: "email",
      recipient: staffInbox(),
      subject: `Low stock: ${name}`,
      body: `${name} is down to ${variant.stock} available, at or below its alert level of ${variant.lowStock ?? 0}. Record new stock on the Inventory page when it arrives.`,
      due: Date.now(),
    });
    await audit(
      ctx,
      "system",
      "inventory-low-stock",
      product._id,
      `${name}: ${variant.stock}`
    );
    return null;
  },
});

export const shortageAlert = internalMutation({
  args: { holdId: v.id("inventoryHolds") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const hold = await ctx.db.get(args.holdId);
    if (hold?.state !== "short") {
      return null;
    }
    const [seat, product, material] = await Promise.all([
      ctx.db.get(hold.seatId),
      ctx.db.get(hold.productId),
      ctx.db.get(hold.materialId),
    ]);
    const session = seat?.sessionId ? await ctx.db.get(seat.sessionId) : null;
    const name = product
      ? itemName(product, hold.variantId)
      : (material?.title ?? "A physical item");
    const where = session ? ` for ${session.title}` : "";
    await enqueue(ctx, {
      key: `inventory-short:${hold._id}`,
      kind: "email",
      recipient: staffInbox(),
      subject: `Out of stock: ${name}`,
      body: `${seat?.name ?? "An attendee"} registered${where} and is owed ${name}, but none are left in storage. The registration went through. Record new stock on the Inventory page and a unit is set aside for them automatically.`,
      due: Date.now(),
      seatId: seat?._id,
    });
    await audit(ctx, "system", "inventory-shortage", hold.seatId, name);
    return null;
  },
});
