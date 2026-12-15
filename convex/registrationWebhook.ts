import Stripe from "stripe";
import {
  registrationIsLive,
  registrationStripeKey,
} from "../shared/registration/environment";
import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { httpAction } from "./_generated/server";

const CHECKOUT_EVENTS = [
  "checkout.session.completed",
  "checkout.session.async_payment_succeeded",
  "checkout.session.expired",
  "checkout.session.async_payment_failed",
];
const INVOICE_CLOSED_EVENTS = [
  "invoice.voided",
  "invoice.marked_uncollectible",
];
/** Only shop shipping invoices act on these; registration invoices ignore them. */
const SHOP_INVOICE_EVENTS = [
  "invoice.payment_failed",
  "invoice.payment_action_required",
];

async function invoicePaymentIntent(client: Stripe, invoiceId: string) {
  // Let lookup failures fail the webhook so Stripe retries before recording the event.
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

const CARD_BRANDS: Record<string, string> = {
  amex: "American Express",
  diners: "Diners Club",
  discover: "Discover",
  jcb: "JCB",
  mastercard: "Mastercard",
  unionpay: "UnionPay",
  visa: "Visa",
};

/** The card and Stripe's receipt link from a payment's charge, for our receipt email. */
export function paymentReceipt(intent: Stripe.PaymentIntent | null) {
  const charge =
    typeof intent?.latest_charge === "object" ? intent.latest_charge : null;
  if (!charge) {
    return;
  }
  const card = charge.payment_method_details?.card;
  const bank = charge.payment_method_details?.us_bank_account;
  let method: string | undefined;
  if (card?.last4) {
    method = `${CARD_BRANDS[card.brand ?? ""] ?? "Card"} •••• ${card.last4}`;
  } else if (bank?.last4) {
    method = `${bank.bank_name ?? "Bank account"} •••• ${bank.last4}`;
  }
  return { method, url: charge.receipt_url ?? undefined };
}

function checkoutIntent(session: Stripe.Checkout.Session) {
  return typeof session.payment_intent === "string"
    ? session.payment_intent
    : session.payment_intent?.id;
}

/** A paid session's payment, with its charge for the receipt details. */
function paidIntent(client: Stripe, session: Stripe.Checkout.Session) {
  const intentId = checkoutIntent(session);
  return session.payment_status === "paid" && intentId
    ? client.paymentIntents.retrieve(intentId, { expand: ["latest_charge"] })
    : null;
}

function shippingAddress(session: Stripe.Checkout.Session) {
  const details = session.collected_information?.shipping_details;
  if (!details) {
    return;
  }
  const { address } = details;
  return {
    name: details.name,
    line1: address.line1 ?? "",
    line2: address.line2 ?? undefined,
    city: address.city ?? "",
    state: address.state ?? "",
    postalCode: address.postal_code ?? "",
    country: address.country ?? "",
    phone: session.customer_details?.phone ?? undefined,
  };
}

async function handleShopCheckout(
  ctx: ActionCtx,
  client: Stripe,
  event: Stripe.Event,
  orderId: string
) {
  const session = event.data.object as Stripe.Checkout.Session;
  const paid = session.payment_status === "paid";
  const intentId = checkoutIntent(session);
  const intent = await paidIntent(client, session);
  await ctx.runMutation(internal.shopFulfillment.paid, {
    eventId: event.id,
    type: event.type,
    orderId: orderId as Id<"shopOrders">,
    session: session.id,
    amount: session.amount_total ?? -1,
    tax: session.total_details?.amount_tax ?? 0,
    currency: session.currency ?? "",
    live: session.livemode,
    paid,
    paidAt: event.created * 1000,
    paymentIntent: intentId,
    paymentMethod:
      typeof intent?.payment_method === "string"
        ? intent.payment_method
        : intent?.payment_method?.id,
    paymentReceipt: paymentReceipt(intent),
    customer:
      typeof session.customer === "string"
        ? session.customer
        : session.customer?.id,
    shippingAddress: shippingAddress(session),
  });
}

async function handleCheckout(
  ctx: ActionCtx,
  client: Stripe,
  event: Stripe.Event
) {
  const session = event.data.object as Stripe.Checkout.Session;
  if (session.metadata?.shopOrder) {
    await handleShopCheckout(ctx, client, event, session.metadata.shopOrder);
    return;
  }
  const orderId = session.metadata?.registrationOrder;
  if (!orderId) {
    return;
  }
  const intent = await paidIntent(client, session);
  await ctx.runMutation(internal.registrationPayments.paymentEvent, {
    eventId: event.id,
    paidAt: event.created * 1000,
    orderId: orderId as Id<"registrationOrders">,
    session: session.id,
    amount: session.amount_total ?? -1,
    currency: session.currency ?? "",
    paid: session.payment_status === "paid",
    live: session.livemode,
    type: event.type,
    paymentIntent:
      typeof session.payment_intent === "string"
        ? session.payment_intent
        : undefined,
    tax: session.total_details?.amount_tax ?? 0,
    paymentReceipt: paymentReceipt(intent),
  });
}
function invoiceTax(invoice: Stripe.Invoice) {
  const preTax = invoice.total_excluding_tax ?? invoice.subtotal;
  return Math.max(0, invoice.total - preTax);
}

/** Tax Stripe charged on the shipping item of a staff order's invoice. */
async function shippingTax(client: Stripe, invoiceId: string) {
  let tax = 0;
  for await (const line of client.invoices.listLineItems(invoiceId)) {
    if (line.metadata?.shopShipping === "true") {
      tax += (line.taxes ?? []).reduce((sum, t) => sum + t.amount, 0);
    }
  }
  return tax;
}

/** A staff-created shop order's invoice was paid or closed. */
async function handleStaffInvoice(
  ctx: ActionCtx,
  client: Stripe,
  event: Stripe.Event
) {
  const invoice = event.data.object as Stripe.Invoice;
  if (event.type === "invoice.paid") {
    await ctx.runMutation(internal.shopStaffOrders.invoicePaid, {
      invoiceId: invoice.id,
      amount: invoice.amount_paid,
      tax: invoiceTax(invoice),
      shippingTax: await shippingTax(client, invoice.id),
      currency: invoice.currency,
      live: invoice.livemode,
      paidAt: event.created * 1000,
      paymentIntent: await invoicePaymentIntent(client, invoice.id),
    });
    return;
  }
  if (INVOICE_CLOSED_EVENTS.includes(event.type)) {
    await ctx.runMutation(internal.shopStaffOrders.invoiceClosed, {
      invoiceId: invoice.id,
    });
  }
}

/** A shop shipping invoice was paid, or its saved card needs the buyer. */
async function handleShopInvoice(
  ctx: ActionCtx,
  client: Stripe,
  event: Stripe.Event,
  orderId: string
) {
  const invoice = event.data.object as Stripe.Invoice;
  if (invoice.metadata?.shopInvoice === "order") {
    await handleStaffInvoice(ctx, client, event);
    return;
  }
  if (event.type === "invoice.paid") {
    await ctx.runMutation(internal.shopFulfillment.shippingPaid, {
      orderId: orderId as Id<"shopOrders">,
      invoiceId: invoice.id,
      amount: invoice.amount_paid,
      tax: invoiceTax(invoice),
      paymentIntent: await invoicePaymentIntent(client, invoice.id),
    });
    return;
  }
  if (SHOP_INVOICE_EVENTS.includes(event.type) && invoice.hosted_invoice_url) {
    await ctx.runMutation(internal.shopFulfillment.shippingNeedsPayment, {
      orderId: orderId as Id<"shopOrders">,
      invoiceId: invoice.id,
      hostedUrl: invoice.hosted_invoice_url,
      error: event.type,
    });
  }
}

async function handleInvoice(
  ctx: ActionCtx,
  client: Stripe,
  event: Stripe.Event
) {
  const invoice = event.data.object as Stripe.Invoice;
  if (invoice.metadata?.shopOrder) {
    await handleShopInvoice(ctx, client, event, invoice.metadata.shopOrder);
    return;
  }
  if (
    !invoice.metadata?.registrationInvoice ||
    SHOP_INVOICE_EVENTS.includes(event.type)
  ) {
    return;
  }
  if (event.type === "invoice.paid") {
    await ctx.runMutation(internal.registrationGroups.invoicePaid, {
      eventId: event.id,
      stripeInvoiceId: invoice.id,
      amount: invoice.amount_paid,
      tax: invoiceTax(invoice),
      currency: invoice.currency,
      live: invoice.livemode,
      paymentIntent: await invoicePaymentIntent(client, invoice.id),
    });
    return;
  }
  await ctx.runMutation(internal.registrationGroups.invoiceClosedEvent, {
    eventId: event.id,
    stripeInvoiceId: invoice.id,
    type: event.type,
  });
}

async function handleRefund(ctx: ActionCtx, event: Stripe.Event) {
  const refund = event.data.object as Stripe.Refund;
  const shopRefund = refund.metadata?.shopRefund;
  if (shopRefund && typeof refund.payment_intent === "string") {
    await ctx.runMutation(internal.shopFulfillment.refundSettled, {
      id: shopRefund as Id<"shopRefunds">,
      stripeId: refund.id,
      amount: refund.amount,
      paymentIntent: refund.payment_intent,
      succeeded: refund.status === "succeeded",
      failed: refund.status === "failed" || refund.status === "canceled",
    });
    return;
  }
  const operation = refund.metadata?.operation;
  if (operation && typeof refund.payment_intent === "string") {
    await ctx.runMutation(internal.registrationPayments.refundEvent, {
      id: operation as Id<"registrationRefunds">,
      stripeId: refund.id,
      amount: refund.amount,
      paymentIntent: refund.payment_intent,
      succeeded: refund.status === "succeeded",
      failed: refund.status === "failed" || refund.status === "canceled",
    });
  }
}

/**
 * The Stripe account can also take shop payments. A dispute is ours only when
 * the payment came from a registration Checkout Session or invoice.
 */
export async function isRegistrationPayment(
  client: Stripe,
  paymentIntent: string
) {
  const sessions = await client.checkout.sessions.list({
    payment_intent: paymentIntent,
    limit: 1,
  });
  if (sessions.data.some((session) => session.metadata?.registrationOrder)) {
    return true;
  }
  const payments = await client.invoicePayments.list({
    payment: { type: "payment_intent", payment_intent: paymentIntent },
    limit: 1,
    expand: ["data.invoice"],
  });
  return payments.data.some(
    (payment) =>
      typeof payment.invoice === "object" &&
      "metadata" in payment.invoice &&
      Boolean(payment.invoice.metadata?.registrationInvoice)
  );
}

export const stripeWebhook = httpAction(async (ctx, request) => {
  const secret = process.env.REGISTRATION_STRIPE_WEBHOOK_SECRET;
  const signature = request.headers.get("stripe-signature");
  if (!(secret && signature)) {
    return new Response("Webhook not configured", { status: 400 });
  }
  let key: string;
  try {
    key = registrationStripeKey();
  } catch {
    return new Response("Webhook not configured", { status: 400 });
  }
  const client = new Stripe(key, { apiVersion: "2026-09-30.endive" });
  let event: Stripe.Event;
  try {
    event = await client.webhooks.constructEventAsync(
      await request.text(),
      signature,
      secret
    );
  } catch {
    return new Response("Invalid signature", { status: 400 });
  }
  if (event.livemode !== registrationIsLive() || event.account) {
    return new Response("Unexpected payment account or mode", { status: 400 });
  }
  if (CHECKOUT_EVENTS.includes(event.type)) {
    await handleCheckout(ctx, client, event);
  } else if (
    event.type === "invoice.paid" ||
    INVOICE_CLOSED_EVENTS.includes(event.type) ||
    SHOP_INVOICE_EVENTS.includes(event.type)
  ) {
    await handleInvoice(ctx, client, event);
  } else if (
    event.type === "refund.updated" ||
    event.type === "refund.created"
  ) {
    await handleRefund(ctx, event);
  } else if (event.type === "charge.dispute.created") {
    const dispute = event.data.object as Stripe.Dispute;
    if (
      typeof dispute.payment_intent === "string" &&
      (await isRegistrationPayment(client, dispute.payment_intent))
    ) {
      await ctx.runMutation(internal.registrationDisputes.opened, {
        disputeId: dispute.id,
        paymentIntent: dispute.payment_intent,
      });
    }
  }
  return new Response("Accepted", { status: 200 });
});
