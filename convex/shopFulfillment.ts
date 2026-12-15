import { ConvexError, v } from "convex/values";
import { doc } from "convex-helpers/validators";
import { BUSINESS } from "../lib/business";
import { ADMIN_EMAILS } from "../shared/adminEmails";
import { BATCH, formatMoney } from "../shared/registration/domain";
import { assertRegistrationPaymentMode } from "../shared/registration/environment";
import { paymentReceipt } from "../shared/registration/validators";
import { needsShipping } from "../shared/shop/domain";
import { shippingAddress } from "../shared/shop/validators";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery } from "./_generated/server";
import { adjustStock } from "./inventoryHelpers";
import { audit, enqueue } from "./registrationHelpers";
import schema from "./schema";
import { orderDownloads } from "./shop";
import {
  cancelShopEmail,
  fillShopCodes,
  itemSummary,
  refreshStatus,
  releaseStock,
  reportShortage,
  shippingLinkKey,
  shippingNoticeKey,
  shopEmail,
  waiveShippingCharge,
} from "./shopHelpers";

/** The outbox retries for a while; past this, staff decide what to do. */
const NOTICE_TIMEOUT_MS = 30 * 60 * 1000;
/** Stripe reports expired sessions itself; this catches a missed event. */
const CHECKOUT_SWEEP_GRACE_MS = 60 * 60 * 1000;
/** A refund request still unanswered after this is retried. */
const REFUND_RETRY_MS = 5 * 60 * 1000;

export const checkoutOrder = internalQuery({
  args: { orderId: v.id("shopOrders"), requestKey: v.string() },
  returns: doc(schema, "shopOrders"),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order || order.requestKey !== args.requestKey) {
      throw new ConvexError("Order not found");
    }
    if (order.status !== "checkout" || order.expires <= Date.now()) {
      throw new ConvexError("This checkout has ended. Refresh your cart.");
    }
    return order;
  },
});

export const attachCheckout = internalMutation({
  args: {
    orderId: v.id("shopOrders"),
    session: v.string(),
    url: v.string(),
    customer: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (
      !order ||
      (order.stripeSession && order.stripeSession !== args.session)
    ) {
      throw new ConvexError("Checkout mismatch");
    }
    await ctx.db.patch(order._id, {
      stripeSession: args.session,
      checkoutUrl: args.url,
      stripeCustomerId: args.customer,
    });
    return null;
  },
});

export const openCheckout = internalQuery({
  args: { requestKey: v.string() },
  returns: v.union(
    v.object({ orderId: v.id("shopOrders"), session: v.string() }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const order = await ctx.db
      .query("shopOrders")
      .withIndex("by_requestKey", (q) => q.eq("requestKey", args.requestKey))
      .unique();
    return order?.status === "checkout" && order.stripeSession
      ? { orderId: order._id, session: order.stripeSession }
      : null;
  },
});

/** The buyer left Checkout and Stripe closed the session: give its stock back. */
export const checkoutCanceled = internalMutation({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (order?.status === "checkout" && order.paidAt === undefined) {
      await ctx.db.patch(order._id, { status: "expired" });
      await releaseStock(ctx, order);
    }
    return null;
  },
});

export const checkoutFailed = internalMutation({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (order?.status === "checkout" && !order.stripeSession) {
      await ctx.db.patch(order._id, { status: "expired" });
      await releaseStock(ctx, order);
    }
    return null;
  },
});

async function seen(ctx: MutationCtx, eventId: string) {
  const event = await ctx.db
    .query("shopEvents")
    .withIndex("by_eventId", (q) => q.eq("eventId", eventId))
    .unique();
  return event !== null;
}

async function record(
  ctx: MutationCtx,
  eventId: string,
  orderId: Id<"shopOrders">,
  type: string
) {
  await ctx.db.insert("shopEvents", { eventId, orderId, type, at: Date.now() });
}

/** One pending grant per keycode bought, then fill what the pool holds. */
/** The materials on these lines that hand out keycodes from a pool. */
async function keycodePools(ctx: QueryCtx, lines: Doc<"shopOrders">["lines"]) {
  const ids = [
    ...new Set(
      lines.flatMap((line) =>
        line.kind === "keycode" && line.materialId ? [line.materialId] : []
      )
    ),
  ];
  const materials = await Promise.all(ids.map((id) => ctx.db.get(id)));
  return new Set(
    materials.flatMap((m) => (m?.kind === "keycode" ? [m._id] : []))
  );
}

async function grantCodes(ctx: MutationCtx, order: Doc<"shopOrders">) {
  const paidAt = order.paidAt ?? Date.now();
  const pools = await keycodePools(ctx, order.lines);
  const keycodeLines = order.lines
    .map((line, index) => ({ line, index }))
    .filter(({ line }) => line.materialId && pools.has(line.materialId));
  let total = 0;
  for (const { line, index } of keycodeLines) {
    const materialId = line.materialId as Id<"registrationMaterials">;
    for (let unit = 0; unit < line.quantity; unit += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: grants keep their paid order
      await ctx.db.insert("shopCodeGrants", {
        orderId: order._id,
        materialId,
        line: index,
        title: line.variantTitle
          ? `${line.title} (${line.variantTitle})`
          : line.title,
        state: "pending",
        paidAt,
      });
      total += 1;
    }
  }
  if (!total) {
    return;
  }
  await ctx.db.patch(order._id, { waitingCodes: total });
  const materials = [
    ...new Set(keycodeLines.map(({ line }) => line.materialId)),
  ] as Id<"registrationMaterials">[];
  const continuing = new Set<Id<"registrationMaterials">>();
  for (const materialId of materials) {
    // biome-ignore lint/performance/noAwaitInLoops: each pool is filled after the last one wrote
    if ((await fillShopCodes(ctx, materialId, order._id)) === BATCH) {
      continuing.add(materialId);
      await ctx.scheduler.runAfter(0, internal.shopFulfillment.continueCodes, {
        orderId: order._id,
        materialId,
      });
    }
  }
  const grants = await ctx.db
    .query("shopCodeGrants")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .collect();
  await Promise.all(
    materials.map(async (materialId) => {
      const waiting = grants.filter(
        (g) => g.materialId === materialId && g.state === "pending"
      ).length;
      const material = await ctx.db.get(materialId);
      if (waiting && material && !continuing.has(materialId)) {
        await reportShortage(ctx, order, material, waiting);
      }
    })
  );
}

/**
 * Keeps filling a large keycode order one batch at a time, and tells staff
 * about any shortfall once the pool stops keeping up.
 */
export const continueCodes = internalMutation({
  args: {
    orderId: v.id("shopOrders"),
    materialId: v.id("registrationMaterials"),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    if ((await fillShopCodes(ctx, args.materialId)) === BATCH) {
      await ctx.scheduler.runAfter(
        0,
        internal.shopFulfillment.continueCodes,
        args
      );
      return null;
    }
    const [order, material, grants] = await Promise.all([
      ctx.db.get(args.orderId),
      ctx.db.get(args.materialId),
      ctx.db
        .query("shopCodeGrants")
        .withIndex("by_orderId", (q) => q.eq("orderId", args.orderId))
        .collect(),
    ]);
    const waiting = grants.filter(
      (g) => g.materialId === args.materialId && g.state === "pending"
    ).length;
    if (order && material && waiting) {
      await reportShortage(ctx, order, material, waiting);
    }
    return null;
  },
});

/** The receipt's shipping note: what happens next, and where it ships. */
function receiptShipping(order: Doc<"shopOrders">) {
  if (!needsShipping(order.lines)) {
    return "";
  }
  const address = order.shippingAddress;
  const lines = [
    order.shipping?.state === "paid" || order.shipping?.state === "waived"
      ? ""
      : laterShippingNote(order),
    address
      ? `Shipping to: ${address.name}, ${address.line1}${address.line2 ? `, ${address.line2}` : ""}, ${address.city}, ${address.state} ${address.postalCode}`
      : "",
  ];
  return lines.filter(Boolean).join("\n");
}

function laterShippingNote(order: Doc<"shopOrders">) {
  return order.paymentMethod
    ? "Shipping is calculated after we order from our distributor and will be charged to the card you used. We'll email you the amount first."
    : "Shipping is calculated after we order from our distributor. We'll email you the amount and a link to pay it.";
}

/** When and how the order was paid. */
function paymentLine(order: Doc<"shopOrders">) {
  const date = new Date(order.paidAt ?? Date.now()).toLocaleDateString(
    "en-US",
    { dateStyle: "long", timeZone: "America/Los_Angeles" }
  );
  const method = order.paymentReceipt?.method;
  return method ? `Paid ${date} with ${method}.` : `Paid ${date}.`;
}

/** Stripe's own record of the payment, when it made one. */
function stripeCopy(order: Doc<"shopOrders">) {
  if (order.paymentReceipt?.url) {
    return `[View your Stripe receipt](${order.paymentReceipt.url})`;
  }
  const invoice = order.staffCreated?.hostedUrl;
  return invoice ? `[View your paid invoice](${invoice})` : "";
}

async function receipt(ctx: MutationCtx, order: Doc<"shopOrders">) {
  const downloads = await orderDownloads(ctx, order);
  const grants = await ctx.db
    .query("shopCodeGrants")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .collect();
  const ready = grants.filter((grant) => grant.state === "ready");
  const waiting = grants.length - ready.length;
  const manual = order.lines.some((line) => line.kind === "manual");
  const billedShipping =
    order.shipping?.state === "paid" ? order.shipping : undefined;
  const body = [
    `Thank you for your order, ${order.name}. Keep this receipt for your records.`,
    itemSummary(order.lines),
    `Subtotal: ${formatMoney(order.subtotal)}`,
    billedShipping ? `Shipping: ${formatMoney(billedShipping.cents ?? 0)}` : "",
    `Sales tax: ${formatMoney(order.tax + (billedShipping?.tax ?? 0))}`,
    `Total paid: ${formatMoney(order.subtotal + order.tax + (billedShipping ? (billedShipping.cents ?? 0) + (billedShipping.tax ?? 0) : 0))}`,
    paymentLine(order),
    stripeCopy(order),
    receiptShipping(order),
    ready.length || downloads.length
      ? [
          "Your materials:",
          ...ready.map((grant) => `- ${grant.title}: ${grant.url}`),
          ...downloads.map((d) => `- ${d.title}: ${d.url}`),
        ].join("\n")
      : "",
    waiting
      ? `${waiting} more ${waiting === 1 ? "keycode is" : "keycodes are"} on the way. We'll email ${waiting === 1 ? "it" : "them"} as soon as ${waiting === 1 ? "it's" : "they're"} ready.`
      : "",
    manual
      ? "Our staff deliver some of your items by hand, such as eCards, and will email you once they're delivered."
      : "",
    ready.length || downloads.length
      ? "Everything is also saved in your order history when you sign in with this email address."
      : "",
    `Order ${order.number}, sold by ${BUSINESS.legalName}, ${BUSINESS.address.streetAddress}, ${BUSINESS.address.locality}, ${BUSINESS.address.region} ${BUSINESS.address.postalCode}.`,
  ].filter(Boolean);
  await shopEmail(
    ctx,
    order,
    `shop-receipt:${order._id}`,
    `Order ${order.number} confirmed`,
    body.join("\n")
  );
}

/** Asks staff to deliver the items nobody can send automatically, like eCards. */
async function staffDeliveryNotice(ctx: MutationCtx, order: Doc<"shopOrders">) {
  const manual = order.lines.filter((line) => line.kind === "manual");
  if (!manual.length) {
    return;
  }
  await enqueue(ctx, {
    key: `shop-deliver:${order._id}`,
    kind: "email",
    recipient: process.env.REGISTRATION_ADMIN_EMAIL ?? ADMIN_EMAILS[0] ?? "",
    subject: `Deliver order ${order.number} for ${order.name}`,
    body: [
      `${order.name} (${order.email}) paid for shop order ${order.number}. Deliver these by hand, then mark the order delivered in Admin → Shop → Orders:`,
      itemSummary(manual),
    ].join("\n"),
    due: Date.now(),
  });
}

async function trackPaid(ctx: MutationCtx, order: Doc<"shopOrders">) {
  if (!order.analytics) {
    return;
  }
  const kinds = new Set(order.lines.map((line) => line.kind));
  await ctx.scheduler.runAfter(
    0,
    internal.registrationExternal.captureAnalytics,
    {
      event: "shop_order_paid",
      analytics: order.analytics,
      shop: true,
      properties: {
        order_id: order._id,
        line_count: order.lines.length,
        item_count: order.lines.reduce((sum, line) => sum + line.quantity, 0),
        subtotal_cents: order.subtotal,
        tax_cents: order.tax,
        currency: "usd",
        has_physical: kinds.has("physical"),
        has_keycode: kinds.has("keycode"),
        has_file: kinds.has("file"),
      },
    }
  );
}

/**
 * Fulfils an order just marked paid, by checkout or by a staff invoice: takes
 * stock it didn't hold, grants codes, and sends the receipt and staff notices.
 */
export async function settlePaid(ctx: MutationCtx, order: Doc<"shopOrders">) {
  if (!order.heldStock) {
    const taken = await adjustStock(ctx, order.lines, -1, {
      kind: "shop-sale",
      orderId: order._id,
    });
    await ctx.db.patch(order._id, {
      heldStock: taken.length ? taken : undefined,
    });
  }
  const settled = (await ctx.db.get(order._id)) as Doc<"shopOrders">;
  await grantCodes(ctx, settled);
  await refreshStatus(ctx, order._id);
  await receipt(ctx, settled);
  await staffDeliveryNotice(ctx, settled);
  await audit(
    ctx,
    "system",
    "shop-order-paid",
    order._id,
    formatMoney(settled.subtotal + settled.tax)
  );
  await trackPaid(ctx, settled);
}

/** Settles a paid Checkout Session; duplicate and replayed events do nothing. */
export const paid = internalMutation({
  args: {
    eventId: v.string(),
    type: v.string(),
    orderId: v.id("shopOrders"),
    session: v.string(),
    amount: v.number(),
    tax: v.number(),
    currency: v.string(),
    live: v.boolean(),
    paid: v.boolean(),
    paidAt: v.number(),
    paymentIntent: v.optional(v.string()),
    paymentMethod: v.optional(v.string()),
    paymentReceipt: v.optional(paymentReceipt),
    customer: v.optional(v.string()),
    shippingAddress: v.optional(shippingAddress),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    assertRegistrationPaymentMode(args.live);
    if (await seen(ctx, args.eventId)) {
      return null;
    }
    const order = await ctx.db.get(args.orderId);
    if (
      !order ||
      (order.stripeSession && order.stripeSession !== args.session) ||
      args.currency !== "usd" ||
      args.tax < 0 ||
      order.subtotal + args.tax !== args.amount
    ) {
      throw new ConvexError("Payment does not match the shop order");
    }
    if (
      args.type === "checkout.session.expired" ||
      args.type === "checkout.session.async_payment_failed"
    ) {
      if (order.status === "checkout") {
        await ctx.db.patch(order._id, { status: "expired" });
        await releaseStock(ctx, order);
      }
      await record(ctx, args.eventId, order._id, args.type);
      return null;
    }
    if (!args.paid) {
      return null;
    }
    await record(ctx, args.eventId, order._id, args.type);
    if (order.paidAt !== undefined) {
      return null;
    }
    await ctx.db.patch(order._id, {
      stripeSession: args.session,
      paidAt: args.paidAt,
      tax: args.tax,
      status: "paid",
      paymentIntent: args.paymentIntent,
      paymentMethod: args.paymentMethod,
      paymentReceipt: args.paymentReceipt,
      stripeCustomerId: args.customer ?? order.stripeCustomerId,
      shippingAddress: args.shippingAddress,
      shipping: needsShipping(order.lines) ? { state: "pending" } : undefined,
    });
    await settlePaid(ctx, order);
    return null;
  },
});

export const shippingOrder = internalQuery({
  args: { orderId: v.id("shopOrders") },
  returns: doc(schema, "shopOrders"),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (order?.shipping?.state !== "charging" || !order.shipping.cents) {
      throw new ConvexError("No shipping charge is in progress");
    }
    return order;
  },
});

/**
 * Whether the buyer has been told the shipping amount. The charge waits for
 * the outbox to send it and gives up if it can't.
 */
export const shippingNotice = internalQuery({
  args: { orderId: v.id("shopOrders") },
  returns: v.union(
    v.literal("sent"),
    v.literal("waiting"),
    v.literal("failed")
  ),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    const at = order?.shipping?.at;
    if (at === undefined) {
      return "failed";
    }
    const job = await ctx.db
      .query("registrationJobs")
      .withIndex("by_key", (q) =>
        q.eq("key", shippingNoticeKey(args.orderId, at))
      )
      .unique();
    if (job?.state === "sent") {
      return "sent";
    }
    const pending = job?.state === "pending" || job?.state === "sending";
    return pending && Date.now() - at < NOTICE_TIMEOUT_MS
      ? "waiting"
      : "failed";
  },
});

/** Shipping was collected, from the saved card or the emailed payment link. */
export const shippingPaid = internalMutation({
  args: {
    orderId: v.id("shopOrders"),
    invoiceId: v.string(),
    amount: v.number(),
    tax: v.number(),
    paymentIntent: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    const shipping = order?.shipping;
    if (!(order && shipping) || shipping.invoiceId !== args.invoiceId) {
      throw new ConvexError("Shipping charge does not match the order");
    }
    if (shipping.state === "paid") {
      return null;
    }
    if (args.amount !== (shipping.cents ?? 0) + args.tax) {
      throw new ConvexError("Shipping amount does not match the order");
    }
    await cancelShopEmail(ctx, shippingLinkKey(order._id, args.invoiceId));
    await ctx.db.patch(order._id, {
      shipping: {
        ...shipping,
        state: "paid",
        tax: args.tax,
        paymentIntent: args.paymentIntent,
        error: undefined,
      },
    });
    await refreshStatus(ctx, order._id);
    await shopEmail(
      ctx,
      order,
      `shop-shipping-paid:${order._id}`,
      `Shipping charged for order ${order.number}`,
      [
        `We charged ${formatMoney(args.amount)} for shipping on order ${order.number}${args.tax ? `, including ${formatMoney(args.tax)} sales tax` : ""}. Keep this receipt for your records.`,
        "We'll email you tracking details when your order ships.",
      ].join("\n")
    );
    await audit(
      ctx,
      "system",
      "shop-shipping-paid",
      order._id,
      formatMoney(args.amount)
    );
    return null;
  },
});

/** Stripe gave the invoice: remember it before trying the saved card. */
export const shippingInvoice = internalMutation({
  args: {
    orderId: v.id("shopOrders"),
    invoiceId: v.string(),
    hostedUrl: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (!order?.shipping) {
      throw new ConvexError("Order not found");
    }
    await ctx.db.patch(order._id, {
      shipping: {
        ...order.shipping,
        invoiceId: args.invoiceId,
        hostedUrl: args.hostedUrl,
      },
    });
    return null;
  },
});

/**
 * The saved card was declined or needs the buyer to authenticate, so the
 * buyer gets Stripe's hosted invoice page to pay instead.
 */
export const shippingNeedsPayment = internalMutation({
  args: {
    orderId: v.id("shopOrders"),
    invoiceId: v.string(),
    hostedUrl: v.string(),
    error: v.string(),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    const shipping = order?.shipping;
    if (!(order && shipping) || shipping.invoiceId !== args.invoiceId) {
      throw new ConvexError("Shipping charge does not match the order");
    }
    if (shipping.state !== "charging") {
      return null;
    }
    await ctx.db.patch(order._id, {
      shipping: {
        ...shipping,
        state: "link_sent",
        hostedUrl: args.hostedUrl,
        error: args.error,
      },
    });
    await shopEmail(
      ctx,
      order,
      shippingLinkKey(order._id, args.invoiceId),
      `Action needed: shipping payment for order ${order.number}`,
      [
        order.paymentMethod
          ? `Shipping for order ${order.number} is ${formatMoney(shipping.cents ?? 0)} plus any sales tax, but we couldn't charge the card you used at checkout.`
          : `Shipping for order ${order.number} is ${formatMoney(shipping.cents ?? 0)} plus any sales tax.`,
        "Pay securely with the button below. We'll ship your order once it's paid.",
      ].join("\n"),
      { label: "Pay for shipping", url: args.hostedUrl }
    );
    await audit(
      ctx,
      "system",
      "shop-shipping-link-sent",
      order._id,
      args.error
    );
    return null;
  },
});

export const voidingOrder = internalQuery({
  args: { orderId: v.id("shopOrders") },
  returns: v.object({ invoiceId: v.string() }),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    const shipping = order?.shipping;
    if (shipping?.state !== "voiding" || !shipping.invoiceId) {
      throw new ConvexError("No shipping invoice is being voided");
    }
    return { invoiceId: shipping.invoiceId };
  },
});

/** Stripe voided the shipping invoice, so the waiver can take effect. */
export const shippingVoided = internalMutation({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    const shipping = order?.shipping;
    if (!(order && shipping?.state === "voiding" && shipping.actor)) {
      return null;
    }
    await waiveShippingCharge(ctx, order, shipping.actor, shipping.note);
    return null;
  },
});

/**
 * Stripe would not void the invoice, usually because the buyer just paid it.
 * The payment link stays in place; a payment settles through `invoice.paid`.
 */
export const shippingVoidFailed = internalMutation({
  args: { orderId: v.id("shopOrders"), error: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    const shipping = order?.shipping;
    if (!(order && shipping?.state === "voiding")) {
      return null;
    }
    await ctx.db.patch(order._id, {
      shipping: {
        ...shipping,
        state: "link_sent",
        error: `Couldn't waive shipping: ${args.error}`,
        note: undefined,
      },
    });
    await audit(
      ctx,
      "system",
      "shop-shipping-void-failed",
      order._id,
      args.error
    );
    return null;
  },
});

/** A Stripe error before any invoice existed; staff can try again. */
export const shippingFailed = internalMutation({
  args: { orderId: v.id("shopOrders"), error: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (order?.shipping?.state !== "charging" || order.shipping.invoiceId) {
      return null;
    }
    await ctx.db.patch(order._id, {
      shipping: { state: "pending", error: args.error },
    });
    const { at } = order.shipping;
    if (at !== undefined) {
      await cancelShopEmail(ctx, shippingNoticeKey(order._id, at));
    }
    await audit(ctx, "system", "shop-shipping-failed", order._id, args.error);
    return null;
  },
});

export const refundData = internalQuery({
  args: { id: v.id("shopRefunds") },
  returns: doc(schema, "shopRefunds"),
  handler: async (ctx, args) => {
    const refund = await ctx.db.get(args.id);
    if (!refund) {
      throw new ConvexError("Refund not found");
    }
    return refund;
  },
});

/** Codes not yet assigned to a fully refunded order are no longer owed. */
async function afterRefund(ctx: MutationCtx, orderId: Id<"shopOrders">) {
  const order = await refreshStatus(ctx, orderId);
  if (order?.status !== "refunded") {
    return;
  }
  const grants = await ctx.db
    .query("shopCodeGrants")
    .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
    .collect();
  await Promise.all(
    grants
      .filter((grant) => grant.state === "pending")
      .map((grant) => ctx.db.patch(grant._id, { state: "canceled" }))
  );
  await ctx.db.patch(orderId, { waitingCodes: 0 });
}

/** Gives back stock held by checkouts that ended without a payment. */
export const expireCheckouts = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const stale = await ctx.db
      .query("shopOrders")
      .withIndex("by_status_and_expires", (q) =>
        q
          .eq("status", "checkout")
          .lt("expires", Date.now() - CHECKOUT_SWEEP_GRACE_MS)
      )
      .take(BATCH);
    for (const order of stale) {
      // biome-ignore lint/performance/noAwaitInLoops: orders can share a product, and each release rewrites its variants
      await ctx.db.patch(order._id, { status: "expired" });
      await releaseStock(ctx, order);
    }
    return null;
  },
});

/**
 * Retries refunds whose request never reached Stripe. The action looks for
 * an earlier refund first, so a retry never refunds twice.
 */
export const retryRefunds = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const pending = await ctx.db
      .query("shopRefunds")
      .withIndex("by_state", (q) => q.eq("state", "pending"))
      .take(BATCH);
    const stale = pending.filter(
      (refund) =>
        !refund.stripeId && Date.now() - refund._creationTime > REFUND_RETRY_MS
    );
    await Promise.all(
      stale.map((refund) =>
        ctx.scheduler.runAfter(0, internal.shopCheckout.refund, {
          id: refund._id,
        })
      )
    );
    return null;
  },
});

export const refundSettled = internalMutation({
  args: {
    id: v.id("shopRefunds"),
    stripeId: v.string(),
    amount: v.number(),
    paymentIntent: v.string(),
    succeeded: v.boolean(),
    failed: v.boolean(),
    error: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const refund = await ctx.db.get(args.id);
    const order = refund ? await ctx.db.get(refund.orderId) : null;
    if (
      !(refund && order) ||
      refund.cents !== args.amount ||
      refund.paymentIntent !== args.paymentIntent
    ) {
      throw new ConvexError("Refund event mismatch");
    }
    if (refund.state !== "pending" || !(args.succeeded || args.failed)) {
      return null;
    }
    await ctx.db.patch(refund._id, {
      state: args.succeeded ? "succeeded" : "failed",
      stripeId: args.stripeId,
      error: args.failed ? (args.error ?? "Stripe refund failed") : undefined,
    });
    await ctx.db.patch(order._id, {
      refunded: order.refunded + (args.succeeded ? refund.cents : 0),
      refundReserved: order.refundReserved - refund.cents,
    });
    await audit(
      ctx,
      refund.actor,
      args.succeeded ? "shop-refund-completed" : "shop-refund-failed",
      order._id,
      formatMoney(refund.cents)
    );
    if (args.succeeded) {
      await afterRefund(ctx, order._id);
    }
    return null;
  },
});
