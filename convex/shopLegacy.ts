import { ConvexError, type Infer, v } from "convex/values";
import Stripe from "stripe";
import { registrationStripeKey } from "../shared/registration/environment";
import { internal } from "./_generated/api";
import { action, internalQuery } from "./_generated/server";
import { staff } from "./registrationHelpers";

/**
 * The retired eCard catalog. #156 removed its pages and queries but kept the
 * `products` table, so staff can copy the rows into the shop. Prices lived in
 * hand-made Stripe Prices, so they are read back from Stripe.
 */
const MAX_ROWS = 500;
const LIST_SEPARATOR = /[,\s]+/u;

const legacyRow = v.object({
  id: v.id("products"),
  name: v.string(),
  description: v.optional(v.string()),
  type: v.string(),
  requiresInstructor: v.boolean(),
  sku: v.optional(v.string()),
  categories: v.optional(v.array(v.string())),
  imageUrls: v.array(v.string()),
  stripePriceId: v.optional(v.string()),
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

export const rows = internalQuery({
  args: {},
  returns: v.array(legacyRow),
  handler: async (ctx) => {
    const products = await ctx.db.query("products").take(MAX_ROWS);
    return products.map((product) => ({
      id: product._id,
      name: product.name,
      description: product.description,
      type: product.type,
      requiresInstructor: product.requiresInstructor,
      sku: product.sku,
      categories: product.categories,
      imageUrls: (product.imageUrls ?? "")
        .split(LIST_SEPARATOR)
        .filter(Boolean),
      stripePriceId: product.stripePriceId,
    }));
  },
});

const stripePrice = v.object({
  cents: v.optional(v.number()),
  currency: v.optional(v.string()),
  active: v.optional(v.boolean()),
  productName: v.optional(v.string()),
  productActive: v.optional(v.boolean()),
  productImages: v.optional(v.array(v.string())),
  error: v.optional(v.string()),
});

async function lookUpPrice(client: Stripe, id: string) {
  try {
    const price = await client.prices.retrieve(id, { expand: ["product"] });
    const product =
      typeof price.product === "object" && !price.product.deleted
        ? price.product
        : null;
    return {
      cents: price.unit_amount ?? undefined,
      currency: price.currency,
      active: price.active,
      productName: product?.name,
      productActive: product?.active,
      productImages: product?.images,
    };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

/** Every legacy row with its Stripe price, for the MCP legacy_ecard_products tool. */
export const ecardProducts = action({
  args: {},
  returns: v.object({
    total: v.number(),
    stripe: v.optional(v.string()),
    products: v.array(
      v.object({
        ...legacyRow.fields,
        price: v.optional(stripePrice),
      })
    ),
  }),
  handler: async (ctx) => {
    await ctx.runQuery(internal.shopLegacy.requireAdmin, {});
    const products: Infer<typeof legacyRow>[] = await ctx.runQuery(
      internal.shopLegacy.rows,
      {}
    );
    let client: Stripe;
    try {
      client = new Stripe(registrationStripeKey(), {
        apiVersion: "2026-09-30.endive",
      });
    } catch (error) {
      return {
        total: products.length,
        stripe: `Prices not read: ${error instanceof Error ? error.message : String(error)}`,
        products,
      };
    }
    const priced = await Promise.all(
      products.map(async (product) => ({
        ...product,
        price: product.stripePriceId
          ? await lookUpPrice(client, product.stripePriceId)
          : undefined,
      }))
    );
    return { total: products.length, products: priced };
  },
});
