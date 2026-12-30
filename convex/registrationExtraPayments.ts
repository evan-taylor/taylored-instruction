import { ConvexError } from "convex/values";
import {
  type ExtraPayment,
  extraPaymentError,
  extraPaymentSource,
  extraRefundable,
  outstandingExtras,
} from "../shared/registration/extra-payment";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx } from "./_generated/server";
import { audit } from "./registrationHelpers";

type Order = Doc<"registrationOrders">;
type Refund = Doc<"registrationRefunds">;

export const OFFLINE_THEN_CARD =
  "Card payment received after offline settlement; refund or reconcile the extra payment";

/** Flags money that arrived after its order was already settled another way. */
export async function recordExtraPayment(
  ctx: MutationCtx,
  order: Order,
  payment: Pick<
    ExtraPayment,
    "cents" | "paymentIntent" | "invoiceId" | "number"
  >
) {
  const extraPayments = [
    ...(order.extraPayments ?? []),
    {
      ...payment,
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
    payment.invoiceId ? "invoice-extra-payment" : "checkout-extra-payment",
    order._id,
    `${payment.number ?? extraPaymentSource(payment)}: ${payment.paymentIntent ?? "no Stripe payment id"}`
  );
}

/** Reserves part of an extra payment for a refund. */
export async function reserveExtraRefund(
  ctx: MutationCtx,
  order: Order,
  paymentIntent: string,
  cents: number
) {
  const extra = extraByIntent(order, paymentIntent);
  if (!extra || cents > extraRefundable(extra)) {
    throw new ConvexError("Refund exceeds what is left of the extra payment");
  }
  await ctx.db.patch(order._id, {
    extraPayments: withExtra(order, paymentIntent, {
      refundReserved: extra.refundReserved + cents,
    }),
  });
}

function extraByIntent(order: Order, paymentIntent: string | undefined) {
  return paymentIntent
    ? order.extraPayments?.find((item) => item.paymentIntent === paymentIntent)
    : undefined;
}

function withExtra(
  order: Order,
  paymentIntent: string | undefined,
  patch: Partial<ExtraPayment>
) {
  return order.extraPayments?.map((extra) =>
    extra.paymentIntent === paymentIntent ? { ...extra, ...patch } : extra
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
  const extra = extraByIntent(order, refund.paymentIntent);
  if (extra) {
    const extraPayments = withExtra(order, extra.paymentIntent, {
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
  const extra = extraByIntent(order, refund.paymentIntent);
  return extra
    ? {
        extraPayments: withExtra(order, extra.paymentIntent, {
          refundReserved: extra.refundReserved - refund.cents,
        }),
      }
    : { refundReserved: order.refundReserved - refund.cents };
}
