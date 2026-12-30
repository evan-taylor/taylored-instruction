import { ConvexError } from "convex/values";
import {
  type ExtraPayment,
  extraPaymentError,
  extraRefundable,
  outstandingExtras,
} from "../shared/registration/extra-payment";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { audit } from "./registrationHelpers";

type Order = Doc<"registrationOrders">;
type Refund = Doc<"registrationRefunds">;

export const OFFLINE_THEN_CARD =
  "Card payment received after offline settlement; refund or reconcile the extra payment";

/** Flags money that arrived on an invoice after its order was already settled. */
export async function recordExtraPayment(
  ctx: MutationCtx,
  order: Order,
  invoice: Doc<"registrationInvoices">,
  payment: { cents: number; paymentIntent?: string }
) {
  const extraPayments = [
    ...(order.extraPayments ?? []),
    {
      ...payment,
      invoiceId: invoice._id,
      number: invoice.number,
      at: Date.now(),
      refunded: 0,
      refundReserved: 0,
    },
  ];
  const before = order.beforeExtra ?? {
    status:
      order.status === "settled"
        ? ("settled" as const)
        : ("exception" as const),
    error: order.error,
  };
  await ctx.db.patch(order._id, {
    status: "exception",
    extraPayments,
    beforeExtra: before,
    error: extraPaymentError(
      outstandingExtras({ extraPayments }),
      before.error
    ),
  });
  await audit(
    ctx,
    "system",
    "invoice-extra-payment",
    order._id,
    `${invoice.number}: ${payment.paymentIntent ?? "no Stripe payment id"}`
  );
}

/** Reserves part of an extra payment for a refund; returns the payment to refund. */
export async function reserveExtraRefund(
  ctx: MutationCtx,
  order: Order,
  invoiceId: Id<"registrationInvoices">,
  cents: number
) {
  const extra = order.extraPayments?.find(
    (item) => item.invoiceId === invoiceId
  );
  if (!extra?.paymentIntent || cents > extraRefundable(extra)) {
    throw new ConvexError("Refund exceeds what is left of the extra payment");
  }
  await ctx.db.patch(order._id, {
    extraPayments: withExtra(order, invoiceId, {
      refundReserved: extra.refundReserved + cents,
    }),
  });
  return extra.paymentIntent;
}

function withExtra(
  order: Order,
  invoiceId: Id<"registrationInvoices">,
  patch: Partial<ExtraPayment>
) {
  return order.extraPayments?.map((extra) =>
    extra.invoiceId === invoiceId ? { ...extra, ...patch } : extra
  );
}

/** The card payment an offline-settled invoice also received is back in full. */
function duplicateReturned(order: Order, refunded: number) {
  return (
    order.source === "invoice-extra-payment" &&
    refunded >= order.total + (order.tax ?? 0)
  );
}

/** Clears the duplicate-payment exception unless another extra payment is left. */
export function duplicateReturnedPatch(order: Order, refunded: number) {
  return duplicateReturned(order, refunded) &&
    outstandingExtras(order).length === 0
    ? { status: "settled" as const, error: undefined }
    : {};
}

function afterExtraRefund(order: Order) {
  const left = outstandingExtras(order);
  if (left.length > 0) {
    return { error: extraPaymentError(left, order.beforeExtra?.error) };
  }
  if (order.source === "invoice-extra-payment") {
    return duplicateReturned(order, order.refunded)
      ? { status: "settled" as const, error: undefined, beforeExtra: undefined }
      : {
          status: "exception" as const,
          error: OFFLINE_THEN_CARD,
          beforeExtra: undefined,
        };
  }
  return {
    status: order.beforeExtra?.status ?? ("settled" as const),
    error: order.beforeExtra?.error,
    beforeExtra: undefined,
  };
}

/** The order's totals once Stripe confirms a refund. */
export function refundedPatch(order: Order, refund: Refund) {
  const extra = order.extraPayments?.find(
    (item) => item.invoiceId === refund.extraInvoiceId
  );
  if (extra) {
    const extraPayments = withExtra(order, extra.invoiceId, {
      refunded: extra.refunded + refund.cents,
      refundReserved: extra.refundReserved - refund.cents,
    });
    return { extraPayments, ...afterExtraRefund({ ...order, extraPayments }) };
  }
  const refunded = order.refunded + refund.cents;
  return {
    ...duplicateReturnedPatch(order, refunded),
    refunded,
    refundReserved: order.refundReserved - refund.cents,
  };
}

/** Frees the amount a failed refund had reserved. */
export function failedRefundPatch(order: Order, refund: Refund) {
  const extra = order.extraPayments?.find(
    (item) => item.invoiceId === refund.extraInvoiceId
  );
  return extra
    ? {
        extraPayments: withExtra(order, extra.invoiceId, {
          refundReserved: extra.refundReserved - refund.cents,
        }),
      }
    : { refundReserved: order.refundReserved - refund.cents };
}
