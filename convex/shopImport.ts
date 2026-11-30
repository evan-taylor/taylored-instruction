import { ConvexError, v } from "convex/values";
import {
  fromShopify,
  imageSource,
  type ShopifyCollection,
  type ShopifyProduct,
  shopifyDomain,
  storefrontCollection,
} from "../shared/shop/shopify";
import { productVariant } from "../shared/shop/validators";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import {
  action,
  internalAction,
  internalMutation,
  internalQuery,
} from "./_generated/server";
import { audit, staff } from "./registrationHelpers";

/** Stripe's general tangible goods tax code; staff can change it per product. */
const GOODS_TAX_CODE = "txcd_99999999";
const MAX_ATTEMPTS = 6;

/** What was found; products finish importing in scheduled actions. */
const summary = v.object({
  products: v.number(),
  categories: v.number(),
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Shopify rate-limits its public JSON hard, so 429s wait and retry. */
async function fetchWithRetry(url: string, attempt = 0): Promise<Response> {
  const response = await fetch(url, {
    headers: {
      accept: "application/json",
      "user-agent": "TayloredInstructionImport/1.0",
    },
  });
  if (
    (response.status === 429 || response.status >= 500) &&
    attempt < MAX_ATTEMPTS
  ) {
    const retryAfter = Number(response.headers.get("retry-after"));
    await pause(
      Number.isFinite(retryAfter) && retryAfter > 0
        ? retryAfter * 1000
        : 2000 * 2 ** attempt
    );
    return await fetchWithRetry(url, attempt + 1);
  }
  if (!response.ok) {
    throw new ConvexError(`Shopify returned ${response.status} for ${url}`);
  }
  return response;
}

async function json<T>(url: string) {
  return (await (await fetchWithRetry(url)).json()) as T;
}

async function allProducts(
  domain: string,
  page = 1
): Promise<ShopifyProduct[]> {
  const { products } = await json<{ products: ShopifyProduct[] }>(
    `https://${domain}/products.json?limit=250&page=${page}`
  );
  return products.length === 250
    ? [...products, ...(await allProducts(domain, page + 1))]
    : products;
}

/** Product handle to the collection handles that list it. */
async function memberships(domain: string, collections: ShopifyCollection[]) {
  const byProduct = new Map<string, string[]>();
  for (const collection of collections) {
    // biome-ignore lint/performance/noAwaitInLoops: one request at a time stays under Shopify's rate limit
    const { products } = await json<{ products: { handle: string }[] }>(
      `https://${domain}/collections/${collection.handle}/products.json?limit=250`
    );
    for (const product of products) {
      byProduct.set(product.handle, [
        ...(byProduct.get(product.handle) ?? []),
        collection.handle,
      ]);
    }
  }
  return byProduct;
}

function parseCatalog(catalog: string) {
  try {
    const { products } = JSON.parse(catalog) as { products?: ShopifyProduct[] };
    if (Array.isArray(products)) {
      return products;
    }
  } catch {
    // Reported below with the same message as a wrong file.
  }
  throw new ConvexError("Upload the store's products.json file");
}

/**
 * Collections become categories when Shopify answers. Shopify often
 * rate-limits datacenter IPs, so a refused collection read skips categories
 * instead of failing the whole import; staff can assign them afterwards.
 */
async function storefrontCollections(domain: string) {
  try {
    const { collections } = await json<{ collections: ShopifyCollection[] }>(
      `https://${domain}/collections.json?limit=250`
    );
    const visible = collections.filter(storefrontCollection);
    return { visible, members: await memberships(domain, visible) };
  } catch {
    return { visible: [], members: new Map<string, string[]>() };
  }
}

async function runImport(
  ctx: ActionCtx,
  domainInput: string | undefined,
  catalog: string | undefined
) {
  const domain = shopifyDomain(domainInput);
  const products = catalog ? parseCatalog(catalog) : await allProducts(domain);
  const { visible, members } = await storefrontCollections(domain);
  const categoryIds = new Map<string, Id<"shopCategories">>();
  for (const collection of visible) {
    // biome-ignore lint/performance/noAwaitInLoops: categories keep Shopify's order
    const id = await ctx.runMutation(internal.shopImport.upsertCategory, {
      handle: collection.handle,
      title: collection.title,
    });
    categoryIds.set(collection.handle, id);
  }
  // Each product's images download in their own action, so a slow or
  // rate-limited CDN never runs one action into its time limit.
  await Promise.all(
    products.map((product, index) =>
      ctx.scheduler.runAfter(index * 1000, internal.shopImport.importProduct, {
        product: JSON.stringify(product),
        categoryIds: (members.get(product.handle) ?? [])
          .map((handle) => categoryIds.get(handle))
          .filter((id): id is Id<"shopCategories"> => id !== undefined),
      })
    )
  );
  return { products: products.length, categories: visible.length };
}

export const importProduct = internalAction({
  args: {
    product: v.string(),
    categoryIds: v.array(v.id("shopCategories")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const product = JSON.parse(args.product) as ShopifyProduct;
    const fields = fromShopify(product);
    const stored = await ctx.runQuery(internal.shopImport.storedImages, {
      shopifyId: fields.shopify.id,
    });
    const known = new Map(
      stored.map((image) => [image.source, image.storageId])
    );
    const images: { storageId: Id<"_storage">; alt: string; source: string }[] =
      [];
    const ordered = [...product.images].sort(
      (a, b) => (a.position ?? 0) - (b.position ?? 0)
    );
    let downloaded = 0;
    for (const image of ordered) {
      const source = imageSource(image.src);
      let storageId = known.get(source);
      if (!storageId) {
        // biome-ignore lint/performance/noAwaitInLoops: one download at a time stays under Shopify's rate limit
        const blob = await (await fetchWithRetry(image.src)).blob();
        storageId = await ctx.storage.store(blob);
        downloaded += 1;
      }
      images.push({
        storageId,
        alt: image.alt?.trim() || fields.title,
        source,
      });
    }
    const created = await ctx.runMutation(internal.shopImport.upsertProduct, {
      ...fields,
      images,
      categoryIds: args.categoryIds,
    });
    await ctx.runMutation(internal.shopImport.recordImport, {
      actor: "system",
      detail: `${created ? "Created" : "Updated"} ${fields.title}; ${downloaded} new images`,
    });
    return null;
  },
});

export const requireAdmin = internalQuery({
  args: {},
  returns: v.id("users"),
  handler: async (ctx) => {
    const actor = await staff(ctx);
    if (!actor.admin) {
      throw new ConvexError("Forbidden");
    }
    return actor.userId;
  },
});

/** The admin button: imports or refreshes every product from Shopify. */
export const importShopify = action({
  args: {
    domain: v.optional(v.string()),
    /** The text of products.json, for when Shopify refuses our servers. */
    catalog: v.optional(v.string()),
  },
  returns: summary,
  handler: async (ctx, args) => {
    const userId = await ctx.runQuery(internal.shopImport.requireAdmin, {});
    const result = await runImport(ctx, args.domain, args.catalog);
    await ctx.runMutation(internal.shopImport.recordImport, {
      actor: userId,
      detail: JSON.stringify(result),
    });
    return result;
  },
});

/** The same import from the CLI: \`bunx convex run shopImport:run\`. */
export const run = internalAction({
  args: { domain: v.optional(v.string()), catalog: v.optional(v.string()) },
  returns: summary,
  handler: async (ctx, args) => {
    const result = await runImport(ctx, args.domain, args.catalog);
    await ctx.runMutation(internal.shopImport.recordImport, {
      actor: "cli",
      detail: JSON.stringify(result),
    });
    return result;
  },
});

export const recordImport = internalMutation({
  args: { actor: v.string(), detail: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await audit(ctx, args.actor, "shop-shopify-import", "shop", args.detail);
    return null;
  },
});

export const storedImages = internalQuery({
  args: { shopifyId: v.string() },
  returns: v.array(
    v.object({ source: v.string(), storageId: v.id("_storage") })
  ),
  handler: async (ctx, args) => {
    const product = await ctx.db
      .query("shopProducts")
      .withIndex("by_shopifyId", (q) => q.eq("shopify.id", args.shopifyId))
      .unique();
    return (product?.images ?? []).flatMap((image) =>
      image.source ? [{ source: image.source, storageId: image.storageId }] : []
    );
  },
});

export const upsertCategory = internalMutation({
  args: { handle: v.string(), title: v.string() },
  returns: v.id("shopCategories"),
  handler: async (ctx, args) => {
    const existing =
      (await ctx.db
        .query("shopCategories")
        .filter((q) => q.eq(q.field("shopifyHandle"), args.handle))
        .first()) ??
      (await ctx.db
        .query("shopCategories")
        .withIndex("by_slug", (q) => q.eq("slug", args.handle))
        .unique());
    if (existing) {
      await ctx.db.patch(existing._id, { shopifyHandle: args.handle });
      return existing._id;
    }
    const last = await ctx.db
      .query("shopCategories")
      .withIndex("by_sortOrder")
      .order("desc")
      .first();
    return await ctx.db.insert("shopCategories", {
      title: args.title,
      slug: args.handle,
      shopifyHandle: args.handle,
      sortOrder: (last?.sortOrder ?? 0) + 1,
    });
  },
});

/**
 * Creates the product, or refreshes Shopify's fields on an earlier import.
 * Visibility, ordering, stock, and other shop-only settings are kept.
 * Returns whether it was created.
 */
export const upsertProduct = internalMutation({
  args: {
    title: v.string(),
    slug: v.string(),
    description: v.string(),
    options: v.array(
      v.object({ name: v.string(), values: v.array(v.string()) })
    ),
    variants: v.array(productVariant),
    images: v.array(
      v.object({
        storageId: v.id("_storage"),
        alt: v.string(),
        source: v.string(),
      })
    ),
    categoryIds: v.array(v.id("shopCategories")),
    shopify: v.object({ id: v.string(), handle: v.string() }),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const existing = await ctx.db
      .query("shopProducts")
      .withIndex("by_shopifyId", (q) => q.eq("shopify.id", args.shopify.id))
      .unique();
    if (existing) {
      const stock = new Map(existing.variants.map((x) => [x.id, x.stock]));
      const kept = existing.images.filter((image) => !image.source);
      await ctx.db.patch(existing._id, {
        title: args.title,
        description: args.description,
        options: args.options,
        variants: args.variants.map((variant) => ({
          ...variant,
          stock: stock.get(variant.id),
        })),
        images: [...args.images, ...kept],
        categoryIds: [
          ...new Set([...existing.categoryIds, ...args.categoryIds]),
        ],
        shopify: args.shopify,
        updatedAt: Date.now(),
      });
      return false;
    }
    const clash = await ctx.db
      .query("shopProducts")
      .withIndex("by_slug", (q) => q.eq("slug", args.slug))
      .unique();
    const last = await ctx.db
      .query("shopProducts")
      .withIndex("by_archived_and_sortOrder", (q) => q.eq("archived", false))
      .order("desc")
      .first();
    await ctx.db.insert("shopProducts", {
      ...args,
      slug: clash ? `${args.slug}-${args.shopify.id}` : args.slug,
      kind: "physical",
      taxCode: GOODS_TAX_CODE,
      active: true,
      archived: false,
      sortOrder: (last?.sortOrder ?? 0) + 1,
      instructorsOnly: false,
      updatedAt: Date.now(),
    });
    return true;
  },
});
