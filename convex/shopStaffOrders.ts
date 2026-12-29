import { ConvexError, v } from "convex/values";
import { cents, formatMoney } from "../shared/registration/domain";
import { registrationIsLive } from "../shared/registration/environment";
import {
  lineTotal,
  MAX_CART_LINES,
  MAX_LINE_QUANTITY,
  needsShipping,
} from "../shared/shop/domain";
import { type OrderLine, shippingAddress } from "../shared/shop/validators";
import { normalizeEmail } from "../shared/stripe-customer";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { completeStock, lineLimits, takeStock } from "./inventoryHelpers";
import { audit, staff } from "./registrationHelpers";
import { nextOrderNumber } from "./shop";
import { settlePaid } from "./shopFulfillment";
import { releaseStock, shopEmail, variantLabel } from "./shopHelpers";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;
const MAX_DAYS_DUE = 60;

async function admin(ctx: QueryCtx) {
  const actor = await staff(ctx);
  if (!actor.admin) {
    throw new ConvexError("Forbidden");
  }
  return actor;
}

/** The account already using an email, so staff can bill an existing customer. */
export const customerLookup = query({
  args: { email: v.string() },
  returns: v.union(
    v.object({ userId: v.id("users"), name: v.optional(v.string()) }),
    v.null()
  ),
  handler: async (ctx, args) => {
    await admin(ctx);
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", normalizeEmail(args.email)))
      .first();
    return user ? { userId: user._id, name: user.name } : null;
  },
});

/** Every product staff can bill, hidden and instructor-only ones included. */
export const billableProducts = query({
  args: {},
  returns: v.array(
    v.object({
      id: v.id("shopProducts"),
      title: v.string(),
      kind: v.string(),
      active: v.boolean(),
      variants: v.array(
        v.object({
          id: v.string(),
          title: v.string(),
          cents: v.number(),
          stock: v.optional(v.number()),
        })
      ),
    })
  ),
  handler: async (ctx) => {
    await admin(ctx);
    const products = await ctx.db
      .query("shopProducts")
      .withIndex("by_archived_and_sortOrder", (q) => q.eq("archived", false))
      .collect();
    return await Promise.all(
      products.map(async (product) => ({
        id: product._id,
        title: product.title,
        kind: product.kind,
        active: product.active,
        variants: await Promise.all(
          product.variants.map(async (variant) => ({
            id: variant.id,
            title: variantLabel(product, variant),
            cents: variant.cents,
            stock: await completeStock(ctx, {
              productId: product._id,
              variantId: variant.id,
            }),
          }))
        ),
      }))
    );
  },
});

const staffLine = v.object({
  productId: v.id("shopProducts"),
  variantId: v.string(),
  quantity: v.number(),
  /** Overrides the product price for this order only. */
  cents: v.optional(v.number()),
});

async function orderLines(
  ctx: QueryCtx,
  items: {
    productId: Id<"shopProducts">;
    variantId: string;
    quantity: number;
    cents?: number;
  }[]
) {
  if (!items.length) {
    throw new ConvexError("Add at least one product");
  }
  if (items.length > MAX_CART_LINES) {
    throw new ConvexError(`An order holds at most ${MAX_CART_LINES} items`);
  }
  const keys = new Set(items.map((i) => `${i.productId}:${i.variantId}`));
  if (keys.size !== items.length) {
    throw new ConvexError("Add each product variant once");
  }
  const limits = await lineLimits(ctx, items);
  return await Promise.all(
    items.map(async (item, index): Promise<OrderLine> => {
      const product = await ctx.db.get(item.productId);
      const variant = product?.variants.find((x) => x.id === item.variantId);
      if (!(product && variant) || product.archived) {
        throw new ConvexError("Choose a product that is still for sale");
      }
      if (
        !Number.isSafeInteger(item.quantity) ||
        item.quantity < 1 ||
        item.quantity > MAX_LINE_QUANTITY
      ) {
        throw new ConvexError(
          `Choose a quantity from 1 to ${MAX_LINE_QUANTITY} for ${product.title}`
        );
      }
      const limit = limits[index];
      if (limit !== undefined && limit < item.quantity) {
        throw new ConvexError(
          `Only ${limit} of ${product.title} left in stock`
        );
      }
      const price = item.cents ?? variant.cents;
      cents(price);
      if (price <= 0) {
        throw new ConvexError("Prices must be more than $0.00");
      }
      return {
        productId: product._id,
        variantId: variant.id,
        title: product.title,
        variantTitle: variantLabel(product, variant),
        kind: product.kind,
        sku: variant.sku,
        cents: price,
        quantity: item.quantity,
        taxCode: product.taxCode,
        materialId: product.kind === "keycode" ? product.materialId : undefined,
        costCents: variant.costCents,
      };
    })
  );
}

function checkAddress(
  address: Doc<"shopOrders">["shippingAddress"],
  kind: "shipping" | "billing"
) {
  if (
    !(
      address?.name.trim() &&
      address.line1.trim() &&
      address.city.trim() &&
      address.state.trim() &&
      address.postalCode.trim()
    )
  ) {
    throw new ConvexError(`Enter the full ${kind} address`);
  }
  if (address.country !== "US") {
    throw new ConvexError("Use a US address");
  }
}

/**
 * Staff build an order for a customer and bill it with a Stripe invoice. It
 * joins the normal orders list and is fulfilled like checkout once paid.
 */
export const createStaffOrder = mutation({
  args: {
    email: v.string(),
    name: v.string(),
    lines: v.array(staffLine),
    shippingAddress: v.optional(shippingAddress),
    /** Required when nothing ships, so Stripe Tax can locate the buyer. */
    billingAddress: v.optional(shippingAddress),
    /** Shipping billed on the invoice; absent to charge it later. */
    shippingCents: v.optional(v.number()),
    daysUntilDue: v.number(),
    notes: v.optional(v.string()),
  },
  returns: v.id("shopOrders"),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const email = normalizeEmail(args.email);
    const name = args.name.trim().slice(0, 120);
    if (!EMAIL.test(email)) {
      throw new ConvexError("Enter the customer's email address");
    }
    if (!name) {
      throw new ConvexError("Enter the customer's name");
    }
    if (
      !Number.isSafeInteger(args.daysUntilDue) ||
      args.daysUntilDue < 1 ||
      args.daysUntilDue > MAX_DAYS_DUE
    ) {
      throw new ConvexError(`Payment is due in 1 to ${MAX_DAYS_DUE} days`);
    }
    const lines = await orderLines(ctx, args.lines);
    const physical = needsShipping(lines);
    if (physical) {
      checkAddress(args.shippingAddress, "shipping");
    } else {
      checkAddress(args.billingAddress, "billing");
    }
    if (args.shippingCents !== undefined) {
      cents(args.shippingCents);
      if (!physical) {
        throw new ConvexError("Only orders with physical items have shipping");
      }
    }
    const user = await ctx.db
      .query("users")
      .withIndex("email", (q) => q.eq("email", email))
      .first();
    const now = Date.now();
    const id = await ctx.db.insert("shopOrders", {
      number: await nextOrderNumber(ctx),
      email,
      name,
      userId: user?._id,
      lines,
      subtotal: lineTotal(lines),
      tax: 0,
      status: "invoiced",
      requestKey: `staff:${crypto.randomUUID()}`,
      expires: now,
      live: registrationIsLive(),
      shippingAddress: physical ? args.shippingAddress : undefined,
      waitingCodes: 0,
      refunded: 0,
      refundReserved: 0,
      notes: args.notes?.trim().slice(0, 4000) || undefined,
      staffCreated: {
        actor: actor.userId,
        at: now,
        state: "sending",
        shippingCents: physical ? args.shippingCents : undefined,
        billingAddress: physical ? undefined : args.billingAddress,
        daysUntilDue: args.daysUntilDue,
      },
    });
    const held = await takeStock(ctx, lines, {
      kind: "shop-sale",
      orderId: id,
      actor: actor.userId,
    });
    if (held.length) {
      await ctx.db.patch(id, { heldStock: held });
    }
    await audit(ctx, actor.userId, "shop-staff-order-created", id, "");
    await ctx.scheduler.runAfter(0, internal.shopCheckout.sendStaffInvoice, {
      orderId: id,
    });
    return id;
  },
});

async function staffOrder(ctx: QueryCtx, id: Id<"shopOrders">) {
  const order = await ctx.db.get(id);
  if (!order?.staffCreated) {
    throw new ConvexError("This order wasn't created by staff");
  }
  return { ...order, staffCreated: order.staffCreated };
}

export const retryStaffInvoice = mutation({
  args: { id: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const order = await staffOrder(ctx, args.id);
    if (order.staffCreated.state !== "failed") {
      throw new ConvexError("Only a failed invoice can be sent again");
    }
    await ctx.db.patch(order._id, {
      staffCreated: {
        ...order.staffCreated,
        state: "sending",
        at: Date.now(),
        error: undefined,
      },
    });
    await audit(ctx, actor.userId, "shop-staff-invoice-retried", order._id, "");
    await ctx.scheduler.runAfter(0, internal.shopCheckout.sendStaffInvoice, {
      orderId: order._id,
    });
    return null;
  },
});

/** Cancels an unpaid staff order; its open Stripe invoice is voided first. */
export const voidStaffOrder = mutation({
  args: { id: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await admin(ctx);
    const order = await staffOrder(ctx, args.id);
    const { state, invoiceId } = order.staffCreated;
    if (order.paidAt !== undefined || state === "paid") {
      throw new ConvexError("This invoice is paid. Refund the order instead.");
    }
    if (state === "sending" || state === "voiding") {
      throw new ConvexError(
        "The invoice is still being updated. Try again shortly."
      );
    }
    if (state === "void") {
      return null;
    }
    await audit(ctx, actor.userId, "shop-staff-invoice-voided", order._id, "");
    if (!invoiceId) {
      await markVoid(ctx, order);
      return null;
    }
    await ctx.db.patch(order._id, {
      staffCreated: {
        ...order.staffCreated,
        state: "voiding",
        error: undefined,
      },
    });
    await ctx.scheduler.runAfter(0, internal.shopCheckout.voidStaffInvoice, {
      orderId: order._id,
    });
    return null;
  },
});

async function markVoid(
  ctx: MutationCtx,
  order: Doc<"shopOrders"> & {
    staffCreated: NonNullable<Doc<"shopOrders">["staffCreated"]>;
  }
) {
  await ctx.db.patch(order._id, {
    status: "voided",
    staffCreated: { ...order.staffCreated, state: "void", error: undefined },
  });
  await releaseStock(ctx, order);
}

export const invoiceOrder = internalQuery({
  args: { orderId: v.id("shopOrders") },
  returns: v.object({
    _id: v.id("shopOrders"),
    number: v.string(),
    email: v.string(),
    name: v.string(),
    lines: v.array(
      v.object({
        title: v.string(),
        variantTitle: v.string(),
        cents: v.number(),
        quantity: v.number(),
        taxCode: v.optional(v.string()),
      })
    ),
    subtotal: v.number(),
    shippingAddress: v.optional(shippingAddress),
    billingAddress: v.optional(shippingAddress),
    shippingCents: v.optional(v.number()),
    daysUntilDue: v.number(),
    at: v.number(),
    state: v.string(),
    invoiceId: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    const order = await staffOrder(ctx, args.orderId);
    return {
      _id: order._id,
      number: order.number,
      email: order.email,
      name: order.name,
      lines: order.lines.map((line) => ({
        title: line.title,
        variantTitle: line.variantTitle,
        cents: line.cents,
        quantity: line.quantity,
        taxCode: line.taxCode,
      })),
      subtotal: order.subtotal,
      shippingAddress: order.shippingAddress,
      billingAddress: order.staffCreated.billingAddress,
      shippingCents: order.staffCreated.shippingCents,
      daysUntilDue: order.staffCreated.daysUntilDue,
      at: order.staffCreated.at,
      state: order.staffCreated.state,
      invoiceId: order.staffCreated.invoiceId,
    };
  },
});

/** The invoice is finalized: email the customer its payment page. */
export const invoiceOpen = internalMutation({
  args: {
    orderId: v.id("shopOrders"),
    invoiceId: v.string(),
    hostedUrl: v.string(),
    customer: v.string(),
    total: v.number(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await staffOrder(ctx, args.orderId);
    if (order.staffCreated.state !== "sending") {
      return null;
    }
    await ctx.db.patch(order._id, {
      stripeCustomerId: args.customer,
      staffCreated: {
        ...order.staffCreated,
        state: "open",
        invoiceId: args.invoiceId,
        hostedUrl: args.hostedUrl,
      },
    });
    await shopEmail(
      ctx,
      order,
      `shop-staff-invoice:${args.invoiceId}`,
      `Invoice for order ${order.number}: ${formatMoney(args.total)}`,
      [
        `Hi ${order.name}, here is your invoice for order ${order.number}.`,
        `Total due: ${formatMoney(args.total)}, including any sales tax. It's due within ${order.staffCreated.daysUntilDue} days.`,
        needsShipping(order.lines) &&
        order.staffCreated.shippingCents === undefined
          ? "Shipping is billed separately once we order your items."
          : "",
        "Pay securely with the button below. We'll start on your order as soon as it's paid.",
      ]
        .filter(Boolean)
        .join("\n"),
      { label: "Pay invoice", url: args.hostedUrl }
    );
    await audit(
      ctx,
      "system",
      "shop-staff-invoice-sent",
      order._id,
      args.invoiceId
    );
    return null;
  },
});

export const invoiceFailed = internalMutation({
  args: {
    orderId: v.id("shopOrders"),
    error: v.string(),
    /** An invoice Stripe couldn't close: kept so a payment on it still settles this order. */
    invoiceId: v.optional(v.string()),
    /** The kept invoice's customer, so shipping can be billed once it's paid. */
    customer: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await staffOrder(ctx, args.orderId);
    await ctx.db.patch(order._id, {
      stripeCustomerId: args.customer ?? order.stripeCustomerId,
      staffCreated: {
        ...order.staffCreated,
        state: "failed",
        invoiceId: args.invoiceId,
        hostedUrl: args.invoiceId ? order.staffCreated.hostedUrl : undefined,
        error: args.error.slice(0, 500),
      },
    });
    await audit(
      ctx,
      "system",
      "shop-staff-invoice-failed",
      order._id,
      args.error
    );
    return null;
  },
});

export const invoiceVoided = internalMutation({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await staffOrder(ctx, args.orderId);
    if (order.paidAt === undefined) {
      await markVoid(ctx, order);
    }
    return null;
  },
});

export const invoiceVoidFailed = internalMutation({
  args: { orderId: v.id("shopOrders"), error: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await staffOrder(ctx, args.orderId);
    if (order.staffCreated.state !== "voiding") {
      return null;
    }
    await ctx.db.patch(order._id, {
      staffCreated: {
        ...order.staffCreated,
        state: "open",
        error: `Voiding failed: ${args.error}`.slice(0, 500),
      },
    });
    return null;
  },
});

/** Stripe closed the invoice outside the admin, for example voided in the dashboard. */
export const invoiceClosed = internalMutation({
  args: { invoiceId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const found = await ctx.db
      .query("shopOrders")
      .withIndex("by_staffInvoice", (q) =>
        q.eq("staffCreated.invoiceId", args.invoiceId)
      )
      .unique();
    if (
      found?.staffCreated &&
      found.paidAt === undefined &&
      found.staffCreated.state !== "sending"
    ) {
      await markVoid(ctx, { ...found, staffCreated: found.staffCreated });
    }
    return null;
  },
});

/** Settles a paid staff invoice exactly like a paid checkout. */
export const invoicePaid = internalMutation({
  args: {
    invoiceId: v.string(),
    amount: v.number(),
    tax: v.number(),
    shippingTax: v.number(),
    currency: v.string(),
    live: v.boolean(),
    paidAt: v.number(),
    paymentIntent: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const found = await ctx.db
      .query("shopOrders")
      .withIndex("by_staffInvoice", (q) =>
        q.eq("staffCreated.invoiceId", args.invoiceId)
      )
      .unique();
    const created = found?.staffCreated;
    if (!(found && created)) {
      throw new ConvexError("Invoice does not match a shop order");
    }
    if (found.paidAt !== undefined) {
      return null;
    }
    const shippingCents = created.shippingCents ?? 0;
    if (
      args.currency !== "usd" ||
      args.live !== found.live ||
      args.tax < args.shippingTax ||
      args.shippingTax < 0 ||
      found.subtotal + shippingCents + args.tax !== args.amount
    ) {
      throw new ConvexError("Payment does not match the shop order");
    }
    const physical = needsShipping(found.lines);
    const shipping = () => {
      if (!physical) {
        return;
      }
      if (created.shippingCents === undefined) {
        return { state: "pending" as const };
      }
      return created.shippingCents > 0
        ? {
            state: "paid" as const,
            cents: created.shippingCents,
            tax: args.shippingTax,
            invoiceId: args.invoiceId,
            paymentIntent: args.paymentIntent,
            at: args.paidAt,
          }
        : {
            state: "waived" as const,
            at: args.paidAt,
            note: "No shipping charge",
          };
    };
    await ctx.db.patch(found._id, {
      paidAt: args.paidAt,
      tax: args.tax - args.shippingTax,
      status: "paid",
      paymentIntent: args.paymentIntent,
      shipping: shipping(),
      staffCreated: { ...created, state: "paid", error: undefined },
    });
    await settlePaid(ctx, found);
    return null;
  },
});
