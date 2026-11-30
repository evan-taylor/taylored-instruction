"use node";
import { ConvexError, v } from "convex/values";
import Stripe from "stripe";
import { analyticsContext } from "../shared/registration/analytics-validator";
import {
  assertRegistrationPaymentMode,
  registrationStripeKey,
} from "../shared/registration/environment";
import { needsShipping, SHIPPING_CONSENT } from "../shared/shop/domain";
import { cartItem } from "../shared/shop/validators";
import { internal } from "./_generated/api";
import { action, internalAction } from "./_generated/server";
import { stripeCustomerFor } from "./registrationCustomers";

/** Stripe's tax code for shipping charges. */
const SHIPPING_TAX_CODE = "txcd_92010001";
const NOTICE_POLL_MS = 60 * 1000;
/** Days a buyer without a saved card has to pay an emailed invoice. */
const SHIPPING_DAYS_DUE = 14;

function stripe() {
  return new Stripe(registrationStripeKey(), {
    apiVersion: "2026-09-30.endive",
  });
}

function siteUrl() {
  const url = process.env.SITE_URL;
  if (!url) {
    throw new Error("Configure SITE_URL");
  }
  return new URL(url).origin;
}

/**
 * Prices the cart into an order and opens a hosted Stripe Checkout page.
 * Items and tax are charged now. Physical orders also collect a US shipping
 * address and save the card for the shipping charge that follows.
 */
export const checkout = action({
  args: {
    items: v.array(cartItem),
    email: v.string(),
    name: v.string(),
    requestKey: v.string(),
    analytics: v.optional(analyticsContext),
    shippingConsent: v.optional(v.boolean()),
  },
  returns: v.object({ url: v.string() }),
  handler: async (ctx, args): Promise<{ url: string }> => {
    const orderId = await ctx.runMutation(internal.shop.createOrder, {
      items: args.items,
      email: args.email,
      name: args.name,
      requestKey: args.requestKey,
      analytics: args.analytics,
      shippingConsent: args.shippingConsent ? SHIPPING_CONSENT : undefined,
    });
    const order = await ctx.runQuery(internal.shopFulfillment.checkoutOrder, {
      orderId,
      requestKey: args.requestKey,
    });
    if (order.checkoutUrl) {
      return { url: order.checkoutUrl };
    }
    const physical = needsShipping(order.lines);
    try {
      const client = stripe();
      const customer = await stripeCustomerFor(ctx, client, {
        email: order.email,
        name: order.name,
      });
      const base = siteUrl();
      const session = await client.checkout.sessions.create(
        {
          mode: "payment",
          customer,
          customer_update: {
            address: "auto",
            name: "auto",
            ...(physical ? { shipping: "auto" as const } : {}),
          },
          client_reference_id: order._id,
          metadata: { shopOrder: order._id },
          allowed_payment_method_types: ["card"],
          billing_address_collection: "required",
          automatic_tax: { enabled: true },
          expires_at: Math.floor(order.expires / 1000),
          line_items: order.lines.map((line) => ({
            price_data: {
              currency: "usd",
              product_data: {
                name: line.variantTitle
                  ? `${line.title} (${line.variantTitle})`
                  : line.title,
                ...(line.taxCode ? { tax_code: line.taxCode } : {}),
              },
              unit_amount: line.cents,
              tax_behavior: "exclusive",
            },
            quantity: line.quantity,
          })),
          payment_intent_data: {
            metadata: { shopOrder: order._id },
            ...(physical ? { setup_future_usage: "off_session" as const } : {}),
          },
          ...(physical
            ? {
                shipping_address_collection: { allowed_countries: ["US"] },
                custom_text: { submit: { message: SHIPPING_CONSENT } },
              }
            : {}),
          success_url: `${base}/shop/order?session_id={CHECKOUT_SESSION_ID}`,
          cancel_url: `${base}/shop/cart?canceled=${encodeURIComponent(args.requestKey)}`,
        },
        { idempotencyKey: `shop:${order._id}:${order.expires}` }
      );
      assertRegistrationPaymentMode(session.livemode);
      if (!session.url) {
        throw new ConvexError(
          "Checkout could not be opened. Please try again."
        );
      }
      await ctx.runMutation(internal.shopFulfillment.attachCheckout, {
        orderId: order._id,
        session: session.id,
        url: session.url,
        customer,
      });
      return { url: session.url };
    } catch (error) {
      await ctx.runMutation(internal.shopFulfillment.checkoutFailed, {
        orderId: order._id,
      });
      throw error;
    }
  },
});

function stripeMessage(error: unknown) {
  if (error instanceof Stripe.errors.StripeError) {
    return error.code ? `${error.code}: ${error.message}` : error.message;
  }
  return error instanceof Error ? error.message : "Unknown error";
}

/**
 * Closes the Checkout session a buyer backed out of, so the stock it held is
 * free when they return to the cart. A session Stripe already completed or
 * expired is left to its webhook.
 */
export const cancelCheckout = action({
  args: { requestKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const open = await ctx.runQuery(
      internal.shopFulfillment.openCheckout,
      args
    );
    if (!open) {
      return null;
    }
    try {
      await stripe().checkout.sessions.expire(open.session);
    } catch {
      return null;
    }
    await ctx.runMutation(internal.shopFulfillment.checkoutCanceled, {
      orderId: open.orderId,
    });
    return null;
  },
});

type ShippingAddress = Parameters<typeof shippingDetailsFor>[0];

/**
 * Creates and finalizes the shipping invoice: charged to the saved card, or
 * sent for the buyer to pay when there is none. A failure leaves nothing open.
 */
async function createShippingInvoice(
  client: Stripe,
  order: {
    _id: string;
    number: string;
    customer: string;
    paymentMethod?: string;
    shippingAddress?: ShippingAddress;
    cents: number;
    at: number;
  }
) {
  const card = order.paymentMethod;
  const shippingDetails = order.shippingAddress
    ? shippingDetailsFor(order.shippingAddress)
    : undefined;
  const key = `shop-shipping:${order._id}:${order.at}`;
  let invoice: Stripe.Invoice | undefined;
  try {
    if (shippingDetails) {
      await client.customers.update(order.customer, {
        shipping: shippingDetails,
      });
    }
    invoice = await client.invoices.create(
      {
        customer: order.customer,
        ...(card
          ? {
              collection_method: "charge_automatically" as const,
              default_payment_method: card,
            }
          : {
              collection_method: "send_invoice" as const,
              days_until_due: SHIPPING_DAYS_DUE,
            }),
        auto_advance: false,
        automatic_tax: { enabled: true },
        description: `Shipping for order ${order.number}`,
        metadata: { shopOrder: order._id },
        pending_invoice_items_behavior: "exclude",
        shipping_details: shippingDetails,
      },
      { idempotencyKey: `${key}:invoice` }
    );
    await client.invoiceItems.create(
      {
        customer: order.customer,
        invoice: invoice.id,
        amount: order.cents,
        currency: "usd",
        description: `Shipping for order ${order.number}`,
        tax_behavior: "exclusive",
        tax_code: SHIPPING_TAX_CODE,
      },
      { idempotencyKey: `${key}:item` }
    );
    return await client.invoices.finalizeInvoice(invoice.id, {
      auto_advance: false,
    });
  } catch (error) {
    if (invoice) {
      await discardInvoice(client, invoice.id);
    }
    throw error;
  }
}

/**
 * Bills shipping as a Stripe invoice so Stripe Tax applies to it and the
 * buyer gets a receipt, then pays it off-session with the card saved at
 * checkout. A decline or an authentication request leaves the invoice open
 * and the buyer is emailed its hosted payment page.
 */
export const chargeShipping = internalAction({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.runQuery(
      internal.shopFulfillment.shippingOrder,
      args
    );
    const { shipping } = order;
    if (!(shipping && order.stripeCustomerId)) {
      throw new ConvexError("This order has no Stripe customer");
    }
    if (!shipping.invoiceId) {
      const notice = await ctx.runQuery(
        internal.shopFulfillment.shippingNotice,
        args
      );
      if (notice === "waiting") {
        await ctx.scheduler.runAfter(
          NOTICE_POLL_MS,
          internal.shopCheckout.chargeShipping,
          args
        );
        return null;
      }
      if (notice === "failed") {
        await ctx.runMutation(internal.shopFulfillment.shippingFailed, {
          orderId: order._id,
          error: "The shipping email didn't send, so the card wasn't charged",
        });
        return null;
      }
    }
    const client = stripe();
    let invoice: Stripe.Invoice;
    try {
      invoice = await createShippingInvoice(client, {
        ...order,
        customer: order.stripeCustomerId,
        cents: shipping.cents ?? 0,
        at: shipping.at ?? 0,
      });
    } catch (error) {
      await ctx.runMutation(internal.shopFulfillment.shippingFailed, {
        orderId: order._id,
        error: stripeMessage(error),
      });
      return null;
    }
    await ctx.runMutation(internal.shopFulfillment.shippingInvoice, {
      orderId: order._id,
      invoiceId: invoice.id,
      hostedUrl: invoice.hosted_invoice_url ?? undefined,
    });
    if (!order.paymentMethod) {
      await ctx.runMutation(internal.shopFulfillment.shippingNeedsPayment, {
        orderId: order._id,
        invoiceId: invoice.id,
        hostedUrl: invoice.hosted_invoice_url ?? "",
        error: "",
      });
      return null;
    }
    try {
      invoice = await client.invoices.pay(
        invoice.id,
        { off_session: true },
        { idempotencyKey: `shop-shipping:${order._id}:${shipping.at ?? 0}:pay` }
      );
    } catch (error) {
      await ctx.runMutation(internal.shopFulfillment.shippingNeedsPayment, {
        orderId: order._id,
        invoiceId: invoice.id,
        hostedUrl: invoice.hosted_invoice_url ?? "",
        error: stripeMessage(error),
      });
      return null;
    }
    if (invoice.status === "paid") {
      await ctx.runMutation(internal.shopFulfillment.shippingPaid, {
        orderId: order._id,
        invoiceId: invoice.id,
        amount: invoice.amount_paid,
        tax: invoiceTax(invoice),
        paymentIntent: await invoicePaymentIntent(client, invoice.id),
      });
    }
    return null;
  },
});

/**
 * Voids the open shipping invoice before a waiver, so the emailed payment
 * link stops working. An invoice that is already void counts as success.
 */
export const voidShipping = internalAction({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { invoiceId } = await ctx.runQuery(
      internal.shopFulfillment.voidingOrder,
      args
    );
    const client = stripe();
    try {
      await client.invoices.voidInvoice(invoiceId);
    } catch (error) {
      if ((await invoiceStatus(client, invoiceId)) !== "void") {
        await ctx.runMutation(internal.shopFulfillment.shippingVoidFailed, {
          orderId: args.orderId,
          error: stripeMessage(error),
        });
        return null;
      }
    }
    await ctx.runMutation(internal.shopFulfillment.shippingVoided, args);
    return null;
  },
});

function shippingDetailsFor(address: {
  name: string;
  phone?: string;
  line1: string;
  line2?: string;
  city: string;
  state: string;
  postalCode: string;
  country: string;
}) {
  return {
    name: address.name,
    phone: address.phone,
    address: {
      line1: address.line1,
      line2: address.line2,
      city: address.city,
      state: address.state,
      postal_code: address.postalCode,
      country: address.country,
    },
  };
}

/**
 * Bills a staff-created order with a Stripe invoice: one item per line, plus
 * shipping when staff entered it. Stripe Tax applies to every item and the
 * customer is emailed the hosted payment page.
 */
export const sendStaffInvoice = internalAction({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.runQuery(
      internal.shopStaffOrders.invoiceOrder,
      args
    );
    if (order.state !== "sending") {
      return null;
    }
    const client = stripe();
    if (order.invoiceId && !(await discardInvoice(client, order.invoiceId))) {
      if ((await invoiceStatus(client, order.invoiceId)) !== "paid") {
        await ctx.runMutation(internal.shopStaffOrders.invoiceFailed, {
          orderId: order._id,
          invoiceId: order.invoiceId,
          error:
            "The earlier invoice is still payable in Stripe. Void it there, then send again.",
        });
      }
      return null;
    }
    const key = `shop-staff-invoice:${order._id}:${order.at}`;
    const shippingDetails = order.shippingAddress
      ? shippingDetailsFor(order.shippingAddress)
      : undefined;
    let invoice: Stripe.Invoice | undefined;
    let customer: string | undefined;
    try {
      customer = await stripeCustomerFor(ctx, client, {
        email: order.email,
        name: order.name,
      });
      if (shippingDetails) {
        await client.customers.update(customer, { shipping: shippingDetails });
      } else if (order.billingAddress) {
        await client.customers.update(customer, {
          address: shippingDetailsFor(order.billingAddress).address,
        });
      }
      invoice = await client.invoices.create(
        {
          customer,
          collection_method: "send_invoice",
          days_until_due: order.daysUntilDue,
          auto_advance: false,
          automatic_tax: { enabled: true },
          description: `Order ${order.number}`,
          metadata: { shopOrder: order._id, shopInvoice: "order" },
          pending_invoice_items_behavior: "exclude",
          shipping_details: shippingDetails,
        },
        { idempotencyKey: `${key}:invoice` }
      );
      const invoiceId = invoice.id;
      await Promise.all([
        ...order.lines.map((line, index) =>
          client.invoiceItems.create(
            {
              customer,
              invoice: invoiceId,
              amount: line.cents * line.quantity,
              currency: "usd",
              description: `${line.variantTitle ? `${line.title} (${line.variantTitle})` : line.title} × ${line.quantity}`,
              tax_behavior: "exclusive",
              ...(line.taxCode ? { tax_code: line.taxCode } : {}),
            },
            { idempotencyKey: `${key}:line:${index}` }
          )
        ),
        ...(order.shippingCents
          ? [
              client.invoiceItems.create(
                {
                  customer,
                  invoice: invoiceId,
                  amount: order.shippingCents,
                  currency: "usd",
                  description: "Shipping",
                  tax_behavior: "exclusive",
                  tax_code: SHIPPING_TAX_CODE,
                  metadata: { shopShipping: "true" },
                },
                { idempotencyKey: `${key}:shipping` }
              ),
            ]
          : []),
      ]);
      invoice = await client.invoices.finalizeInvoice(invoiceId, {
        auto_advance: false,
      });
      assertRegistrationPaymentMode(invoice.livemode);
      const preTax = invoice.total_excluding_tax ?? invoice.subtotal;
      if (preTax !== order.subtotal + (order.shippingCents ?? 0)) {
        throw new ConvexError(
          "The Stripe invoice total didn't match the order"
        );
      }
      if (!invoice.hosted_invoice_url) {
        throw new ConvexError("Stripe didn't return a payment page");
      }
      await ctx.runMutation(internal.shopStaffOrders.invoiceOpen, {
        orderId: order._id,
        invoiceId,
        hostedUrl: invoice.hosted_invoice_url,
        customer,
        total: invoice.total,
      });
    } catch (error) {
      const kept =
        invoice && !(await discardInvoice(client, invoice.id))
          ? invoice.id
          : undefined;
      await ctx.runMutation(internal.shopStaffOrders.invoiceFailed, {
        orderId: order._id,
        invoiceId: kept,
        customer: kept ? customer : undefined,
        error: stripeMessage(error),
      });
    }
    return null;
  },
});

export const voidStaffInvoice = internalAction({
  args: { orderId: v.id("shopOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.runQuery(
      internal.shopStaffOrders.invoiceOrder,
      args
    );
    if (!(order.state === "voiding" && order.invoiceId)) {
      return null;
    }
    const client = stripe();
    try {
      await client.invoices.voidInvoice(order.invoiceId);
    } catch (error) {
      if ((await invoiceStatus(client, order.invoiceId)) !== "void") {
        await ctx.runMutation(internal.shopStaffOrders.invoiceVoidFailed, {
          orderId: order._id,
          error: stripeMessage(error),
        });
        return null;
      }
    }
    await ctx.runMutation(internal.shopStaffOrders.invoiceVoided, args);
    return null;
  },
});

/**
 * Removes a shipping invoice that never got as far as a payment attempt, so
 * a retry doesn't leave it behind: drafts are deleted, finalized ones voided.
 */
/** Deletes a draft or voids a finalized invoice; true once Stripe confirms it can't be paid. */
async function discardInvoice(client: Stripe, invoiceId: string) {
  try {
    await client.invoices.del(invoiceId);
    return true;
  } catch {
    /* Finalized invoices can't be deleted; void it instead. */
  }
  try {
    await client.invoices.voidInvoice(invoiceId);
    return true;
  } catch {
    /* Already closed, or Stripe is unreachable. */
  }
  return (await invoiceStatus(client, invoiceId)) === "void";
}

async function invoiceStatus(client: Stripe, invoiceId: string) {
  try {
    return (await client.invoices.retrieve(invoiceId)).status;
  } catch {
    return null;
  }
}

function invoiceTax(invoice: Stripe.Invoice) {
  const preTax = invoice.total_excluding_tax ?? invoice.subtotal;
  return Math.max(0, invoice.total - preTax);
}

async function invoicePaymentIntent(client: Stripe, invoiceId: string) {
  const payments = await client.invoicePayments.list({
    invoice: invoiceId,
    status: "paid",
  });
  for (const payment of payments.data) {
    const intent = payment.payment.payment_intent;
    if (typeof intent === "string") {
      return intent;
    }
    if (intent?.id) {
      return intent.id;
    }
  }
}

export const refund = internalAction({
  args: { id: v.id("shopRefunds") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const intent = await ctx.runQuery(
      internal.shopFulfillment.refundData,
      args
    );
    if (intent.state !== "pending") {
      return null;
    }
    const client = stripe();
    try {
      const earlier = await client.refunds.list({
        payment_intent: intent.paymentIntent,
        limit: 100,
      });
      const result =
        earlier.data.find((r) => r.metadata?.shopRefund === intent._id) ??
        (await client.refunds.create(
          {
            payment_intent: intent.paymentIntent,
            amount: intent.cents,
            metadata: { shopRefund: intent._id },
          },
          { idempotencyKey: `shop-refund:${intent._id}` }
        ));
      await ctx.runMutation(internal.shopFulfillment.refundSettled, {
        id: intent._id,
        stripeId: result.id,
        amount: result.amount,
        paymentIntent: intent.paymentIntent,
        succeeded: result.status === "succeeded",
        failed: result.status === "failed" || result.status === "canceled",
      });
    } catch (error) {
      // Only a definite rejection fails the refund; anything else stays
      // pending and the refund webhook settles it.
      if (
        !(
          error instanceof Stripe.errors.StripeInvalidRequestError ||
          error instanceof Stripe.errors.StripeCardError
        )
      ) {
        throw error;
      }
      await ctx.runMutation(internal.shopFulfillment.refundSettled, {
        id: intent._id,
        stripeId: "",
        amount: intent.cents,
        paymentIntent: intent.paymentIntent,
        succeeded: false,
        failed: true,
        error: stripeMessage(error),
      });
    }
    return null;
  },
});
