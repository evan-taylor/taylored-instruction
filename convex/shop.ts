import { getAuthUserId } from "@convex-dev/auth/server";
import { ConvexError, v } from "convex/values";
import {
  analyticsContext,
  boundedAnalytics,
} from "../shared/registration/analytics-validator";
import { email as normalizeEmail } from "../shared/registration/domain";
import { registrationIsLive } from "../shared/registration/environment";
import {
  lineTotal,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
  needsShipping,
  priceRange,
  SHOP_CHECKOUT_MINUTES,
} from "../shared/shop/domain";
import {
  cartItem,
  type OrderLine,
  productKind,
} from "../shared/shop/validators";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, query } from "./_generated/server";
import { completeStock, lineLimits, takeStock } from "./inventoryHelpers";
import { portalEmail, rate } from "./registrationHelpers";
import {
  imageUrls,
  instructorAccess,
  paidTotal,
  variantLabel,
} from "./shopHelpers";

const image = v.union(v.object({ url: v.string(), alt: v.string() }), v.null());

const productCard = v.object({
  id: v.id("shopProducts"),
  slug: v.string(),
  title: v.string(),
  kind: productKind,
  image,
  minCents: v.number(),
  maxCents: v.number(),
  instructorsOnly: v.boolean(),
  inStock: v.boolean(),
});

/**
 * Products for sale, in the admin's order. Under 50, so read whole. The public
 * shop never lists instructor-only products; instructors see those in their
 * own shop.
 */
async function visibleProducts(ctx: QueryCtx, instructorsOnly = false) {
  const products = await ctx.db
    .query("shopProducts")
    .withIndex("by_archived_and_sortOrder", (q) => q.eq("archived", false))
    .collect();
  return products.filter(
    (p) =>
      p.active && p.variants.length > 0 && p.instructorsOnly === instructorsOnly
  );
}

/** Whether a complete unit can ship, counting what it's packed with. */
async function inStock(
  ctx: QueryCtx,
  productId: Id<"shopProducts">,
  variantId: string
) {
  return ((await completeStock(ctx, { productId, variantId })) ?? 1) > 0;
}

async function toCard(ctx: QueryCtx, item: Doc<"shopProducts">) {
  const [first] = item.images;
  const { min, max } = priceRange(item.variants);
  const stocked = await Promise.all(
    item.variants.map((variant) => inStock(ctx, item._id, variant.id))
  );
  return {
    id: item._id,
    slug: item.slug,
    title: item.title,
    kind: item.kind,
    image: first
      ? {
          url: (await ctx.storage.getUrl(first.storageId)) ?? "",
          alt: first.alt || item.title,
        }
      : null,
    minCents: min,
    maxCents: max,
    instructorsOnly: item.instructorsOnly,
    inStock: stocked.some(Boolean),
  };
}

const category = v.object({
  id: v.id("shopCategories"),
  title: v.string(),
  slug: v.string(),
  description: v.optional(v.string()),
  count: v.number(),
});

/** Categories that hold at least one visible product. */
export const categories = query({
  args: {},
  returns: v.array(category),
  handler: async (ctx) => {
    const [all, products] = await Promise.all([
      ctx.db.query("shopCategories").withIndex("by_sortOrder").collect(),
      visibleProducts(ctx),
    ]);
    return all
      .map((c) => ({
        id: c._id,
        title: c.title,
        slug: c.slug,
        description: c.description,
        count: products.filter((p) => p.categoryIds.includes(c._id)).length,
      }))
      .filter((c) => c.count > 0);
  },
});

export const catalog = query({
  args: { category: v.optional(v.string()) },
  returns: v.union(
    v.object({
      category: v.union(category, v.null()),
      products: v.array(productCard),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const products = await visibleProducts(ctx);
    if (args.category === undefined) {
      return {
        category: null,
        products: await Promise.all(products.map((p) => toCard(ctx, p))),
      };
    }
    const slug = args.category;
    const found = await ctx.db
      .query("shopCategories")
      .withIndex("by_slug", (q) => q.eq("slug", slug))
      .unique();
    if (!found) {
      return null;
    }
    const inCategory = products.filter((p) =>
      p.categoryIds.includes(found._id)
    );
    return {
      category: {
        id: found._id,
        title: found.title,
        slug: found.slug,
        description: found.description,
        count: inCategory.length,
      },
      products: await Promise.all(inCategory.map((p) => toCard(ctx, p))),
    };
  },
});

const productPage = v.union(
  v.object({
    id: v.id("shopProducts"),
    slug: v.string(),
    title: v.string(),
    description: v.string(),
    kind: productKind,
    instructorsOnly: v.boolean(),
    images: v.array(v.object({ url: v.string(), alt: v.string() })),
    options: v.array(
      v.object({ name: v.string(), values: v.array(v.string()) })
    ),
    variants: v.array(
      v.object({
        id: v.string(),
        options: v.array(v.string()),
        title: v.string(),
        cents: v.number(),
        sku: v.optional(v.string()),
        inStock: v.boolean(),
        image: v.optional(v.number()),
      })
    ),
    categories: v.array(v.object({ title: v.string(), slug: v.string() })),
    updatedAt: v.number(),
  }),
  v.null()
);

async function productDetail(
  ctx: QueryCtx,
  slug: string,
  instructorsOnly: boolean
) {
  const found = await ctx.db
    .query("shopProducts")
    .withIndex("by_slug", (q) => q.eq("slug", slug))
    .unique();
  if (
    !found ||
    found.archived ||
    !found.active ||
    !found.variants.length ||
    found.instructorsOnly !== instructorsOnly
  ) {
    return null;
  }
  const categoryDocs = await Promise.all(
    found.categoryIds.map((id) => ctx.db.get(id))
  );
  const images = await imageUrls(ctx, found.images);
  const stocked = await Promise.all(
    found.variants.map((variant) => inStock(ctx, found._id, variant.id))
  );
  return {
    id: found._id,
    slug: found.slug,
    title: found.title,
    description: found.description,
    kind: found.kind,
    instructorsOnly: found.instructorsOnly,
    images: images.map((i) => ({ url: i.url, alt: i.alt || found.title })),
    options: found.options,
    variants: found.variants.map((variant, index) => ({
      id: variant.id,
      options: variant.options,
      title: variantLabel(found, variant),
      cents: variant.cents,
      sku: variant.sku,
      inStock: stocked[index] ?? true,
      image: variant.image,
    })),
    categories: categoryDocs
      .filter((c): c is Doc<"shopCategories"> => c !== null)
      .map((c) => ({ title: c.title, slug: c.slug })),
    updatedAt: found.updatedAt,
  };
}

export const product = query({
  args: { slug: v.string() },
  returns: productPage,
  handler: async (ctx, args) => await productDetail(ctx, args.slug, false),
});

/** Instructor-only products, for signed-in instructors and aligned instructors. */
export const instructorCatalog = query({
  args: {},
  returns: v.union(v.array(productCard), v.null()),
  handler: async (ctx) => {
    if (!(await instructorAccess(ctx))) {
      return null;
    }
    const products = await visibleProducts(ctx, true);
    return await Promise.all(products.map((p) => toCard(ctx, p)));
  },
});

export const instructorProduct = query({
  args: { slug: v.string() },
  returns: productPage,
  handler: async (ctx, args) =>
    (await instructorAccess(ctx))
      ? await productDetail(ctx, args.slug, true)
      : null,
});

/** Every visible product and category, for the sitemap. */
export const sitemap = query({
  args: {},
  returns: v.object({
    products: v.array(v.object({ slug: v.string(), updatedAt: v.number() })),
    categories: v.array(v.string()),
  }),
  handler: async (ctx) => {
    const products = await visibleProducts(ctx);
    const used = new Set(products.flatMap((p) => p.categoryIds));
    const all = await ctx.db.query("shopCategories").collect();
    return {
      products: products.map((p) => ({ slug: p.slug, updatedAt: p.updatedAt })),
      categories: all.filter((c) => used.has(c._id)).map((c) => c.slug),
    };
  },
});

type PricedLine = OrderLine & {
  /** Where the product page lives: the public shop or the instructor shop. */
  path: string;
  image: { url: string; alt: string } | null;
  problem?: string;
};

/**
 * Prices a cart from current product data. Lines that cannot be bought keep
 * a problem the cart shows instead of silently dropping them.
 */
async function priceCart(
  ctx: QueryCtx,
  items: {
    productId: Id<"shopProducts">;
    variantId: string;
    quantity: number;
  }[]
): Promise<PricedLine[]> {
  if (items.length > MAX_CART_LINES) {
    throw new ConvexError(`A cart holds at most ${MAX_CART_LINES} items`);
  }
  const keys = new Set(
    items.map((item) => `${item.productId}:${item.variantId}`)
  );
  if (keys.size !== items.length) {
    throw new ConvexError("Each item can appear in the cart only once");
  }
  const instructor = await instructorAccess(ctx);
  const limits = await lineLimits(
    ctx,
    items.map((item) => ({ ...item, quantity: Math.trunc(item.quantity) }))
  );
  return await Promise.all(
    items.map(async (item, index): Promise<PricedLine> => {
      const found = await ctx.db.get(item.productId);
      const variant = found?.variants.find((x) => x.id === item.variantId);
      if (!(found && variant) || found.archived || !found.active) {
        return {
          productId: item.productId,
          variantId: item.variantId,
          title: found?.title ?? "Unavailable item",
          variantTitle: "",
          kind: found?.kind ?? "physical",
          cents: 0,
          quantity: item.quantity,
          path: "",
          image: null,
          problem: "This item is no longer available",
        };
      }
      const [first] = found.images;
      const quantity = Math.trunc(item.quantity);
      return {
        productId: found._id,
        variantId: variant.id,
        title: found.title,
        variantTitle: variantLabel(found, variant),
        kind: found.kind,
        sku: variant.sku,
        cents: variant.cents,
        costCents: variant.costCents,
        quantity,
        taxCode: found.taxCode,
        materialId: found.kind === "keycode" ? found.materialId : undefined,
        path: found.instructorsOnly
          ? `/instructor/shop/${found.slug}`
          : `/shop/${found.slug}`,
        image: first
          ? {
              url: (await ctx.storage.getUrl(first.storageId)) ?? "",
              alt: first.alt || found.title,
            }
          : null,
        problem: lineProblem(
          quantity,
          limits[index],
          found.instructorsOnly && !instructor
        ),
      };
    })
  );
}

function lineProblem(
  quantity: number,
  stock: number | undefined,
  needsInstructor: boolean
) {
  if (quantity < 1 || quantity > MAX_LINE_QUANTITY) {
    return `Choose a quantity from 1 to ${MAX_LINE_QUANTITY}`;
  }
  if (stock !== undefined && stock < quantity) {
    return stock > 0 ? `Only ${stock} left in stock` : "Out of stock";
  }
  if (needsInstructor) {
    return "Sign in with your instructor account to buy this item";
  }
}

export const quote = query({
  args: { items: v.array(cartItem) },
  returns: v.object({
    lines: v.array(
      v.object({
        productId: v.id("shopProducts"),
        variantId: v.string(),
        title: v.string(),
        variantTitle: v.string(),
        kind: productKind,
        cents: v.number(),
        quantity: v.number(),
        path: v.string(),
        image,
        problem: v.optional(v.string()),
      })
    ),
    subtotal: v.number(),
    needsShipping: v.boolean(),
  }),
  handler: async (ctx, args) => {
    const lines = await priceCart(ctx, args.items);
    const sellable = lines.filter((line) => !line.problem);
    return {
      lines: lines.map((line) => ({
        productId: line.productId,
        variantId: line.variantId,
        title: line.title,
        variantTitle: line.variantTitle,
        kind: line.kind,
        cents: line.cents,
        quantity: line.quantity,
        path: line.path,
        image: line.image,
        problem: line.problem,
      })),
      subtotal: lineTotal(sellable),
      needsShipping: needsShipping(sellable),
    };
  },
});

export async function nextOrderNumber(ctx: MutationCtx) {
  const counter = await ctx.db
    .query("registrationCounters")
    .withIndex("by_key", (q) => q.eq("key", "shop-order"))
    .unique();
  const value = (counter?.value ?? 0) + 1;
  if (counter) {
    await ctx.db.patch(counter._id, { value });
  } else {
    await ctx.db.insert("registrationCounters", { key: "shop-order", value });
  }
  return `S${new Date().getUTCFullYear()}-${String(value).padStart(4, "0")}`;
}

/** The checkout action's first step: an order priced from current products. */
export const createOrder = internalMutation({
  args: {
    items: v.array(cartItem),
    email: v.string(),
    name: v.string(),
    requestKey: v.string(),
    analytics: v.optional(analyticsContext),
    shippingConsent: v.optional(v.string()),
  },
  returns: v.id("shopOrders"),
  handler: async (ctx, args) => {
    if (args.requestKey.length < 24 || args.requestKey.length > 100) {
      throw new ConvexError("Refresh the page and try again");
    }
    const existing = await ctx.db
      .query("shopOrders")
      .withIndex("by_requestKey", (q) => q.eq("requestKey", args.requestKey))
      .unique();
    if (existing?.status === "checkout" && existing.expires > Date.now()) {
      return existing._id;
    }
    const failedSetup =
      existing?.status === "expired" &&
      !existing.stripeSession &&
      existing.paidAt === undefined;
    if (existing && !failedSetup) {
      throw new ConvexError(
        "This checkout already finished. Refresh the cart."
      );
    }
    const purchaser = normalizeEmail(args.email);
    const name = args.name.trim().slice(0, 120);
    if (!name) {
      throw new ConvexError("Enter your name");
    }
    await rate(ctx, `shop-checkout:${purchaser}`, 20);
    const priced = await priceCart(ctx, args.items);
    const problem = priced.find((line) => line.problem);
    if (problem) {
      throw new ConvexError(`${problem.title}: ${problem.problem}`);
    }
    if (!priced.length) {
      throw new ConvexError("Your cart is empty");
    }
    const lines: OrderLine[] = priced.map(
      ({ path: _path, image: _image, problem: _problem, ...line }) => line
    );
    const physical = needsShipping(lines);
    if (physical && !args.shippingConsent) {
      throw new ConvexError(
        "Agree to the later shipping charge before checking out"
      );
    }
    const now = Date.now();
    if (existing) {
      const held = await takeStock(ctx, lines, {
        kind: "shop-sale",
        orderId: existing._id,
      });
      await ctx.db.patch(existing._id, {
        lines,
        subtotal: lineTotal(lines),
        status: "checkout",
        expires: now + SHOP_CHECKOUT_MINUTES * 60_000,
        heldStock: held.length ? held : undefined,
      });
      return existing._id;
    }
    const id = await ctx.db.insert("shopOrders", {
      number: await nextOrderNumber(ctx),
      email: purchaser,
      name,
      userId: (await getAuthUserId(ctx)) ?? undefined,
      lines,
      subtotal: lineTotal(lines),
      tax: 0,
      status: "checkout",
      requestKey: args.requestKey,
      expires: now + SHOP_CHECKOUT_MINUTES * 60_000,
      live: registrationIsLive(),
      shippingConsent:
        physical && args.shippingConsent
          ? { statement: args.shippingConsent, at: now }
          : undefined,
      waitingCodes: 0,
      refunded: 0,
      refundReserved: 0,
      analytics: boundedAnalytics(args.analytics),
    });
    const held = await takeStock(ctx, lines, {
      kind: "shop-sale",
      orderId: id,
    });
    if (held.length) {
      await ctx.db.patch(id, { heldStock: held });
    }
    return id;
  },
});

const portalOrder = v.object({
  id: v.id("shopOrders"),
  number: v.string(),
  status: v.string(),
  paidAt: v.number(),
  total: v.number(),
  lines: v.array(
    v.object({
      title: v.string(),
      variantTitle: v.string(),
      quantity: v.number(),
      cents: v.number(),
      kind: productKind,
    })
  ),
  shipping: v.optional(
    v.object({ state: v.string(), cents: v.optional(v.number()) })
  ),
  tracking: v.optional(
    v.object({
      carrier: v.string(),
      number: v.string(),
      url: v.optional(v.string()),
    })
  ),
  codes: v.array(
    v.object({
      title: v.string(),
      url: v.optional(v.string()),
      ready: v.boolean(),
    })
  ),
  downloads: v.array(v.object({ title: v.string(), url: v.string() })),
});

/** Shop orders for the signed-in account's verified email, newest first. */
export const myOrders = query({
  args: {},
  returns: v.array(portalOrder),
  handler: async (ctx) => {
    const owner = await portalEmail(ctx);
    const orders = await ctx.db
      .query("shopOrders")
      .withIndex("by_email_and_paidAt", (q) =>
        q.eq("email", owner).gte("paidAt", 0)
      )
      .order("desc")
      .take(50);
    return await Promise.all(
      orders.map(async (order) => {
        const grants = await ctx.db
          .query("shopCodeGrants")
          .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
          .collect();
        return {
          id: order._id,
          number: order.number,
          status: order.status,
          paidAt: order.paidAt ?? order._creationTime,
          total: paidTotal(order),
          lines: order.lines.map((line) => ({
            title: line.title,
            variantTitle: line.variantTitle,
            quantity: line.quantity,
            cents: line.cents,
            kind: line.kind,
          })),
          shipping: order.shipping && {
            state: order.shipping.state,
            cents: order.shipping.cents,
          },
          tracking: order.tracking,
          codes: grants
            .filter((grant) => grant.state !== "canceled")
            .map((grant) => ({
              title: grant.title,
              url: grant.url,
              ready: grant.state === "ready",
            })),
          downloads:
            order.status === "refunded" ? [] : await orderDownloads(ctx, order),
        };
      })
    );
  },
});

/** Links to the files a paid order bought. */
/** File products, and course materials that are a PDF or a link. */
export async function orderDownloads(ctx: QueryCtx, order: Doc<"shopOrders">) {
  const downloads = await Promise.all(
    order.lines.map(async (line) => {
      if (line.kind === "keycode" && line.materialId) {
        const material = await ctx.db.get(line.materialId);
        if (!(material?.kind === "pdf" || material?.kind === "link")) {
          return null;
        }
        const url = material.storageId
          ? await ctx.storage.getUrl(material.storageId)
          : material.url;
        return url ? { title: line.title, url } : null;
      }
      if (line.kind !== "file") {
        return null;
      }
      const found = await ctx.db.get(line.productId);
      const url = found?.file?.storageId
        ? await ctx.storage.getUrl(found.file.storageId)
        : found?.file?.url;
      return url ? { title: line.title, url } : null;
    })
  );
  return downloads.filter(
    (d): d is { title: string; url: string } => d !== null
  );
}
