import { type Infer, v } from "convex/values";
import { formatMoney } from "./domain";

/**
 * An invoice payment that arrived after its order was already settled. It is
 * kept apart from the order's own payment so refunding one never touches the
 * other.
 */
export const extraPayment = v.object({
  invoiceId: v.id("registrationInvoices"),
  number: v.string(),
  /** Missing when Stripe reports the invoice paid without a card or bank payment. */
  paymentIntent: v.optional(v.string()),
  cents: v.number(),
  at: v.number(),
  refunded: v.number(),
  refundReserved: v.number(),
});
export type ExtraPayment = Infer<typeof extraPayment>;

/** What the order goes back to once every extra payment is returned. */
export const beforeExtra = v.object({
  status: v.union(v.literal("settled"), v.literal("exception")),
  error: v.optional(v.string()),
});

export function extraRefundable(extra: ExtraPayment) {
  return extra.paymentIntent
    ? Math.max(0, extra.cents - extra.refunded - extra.refundReserved)
    : 0;
}

/** Extra payments the customer hasn't had back in full. */
export function outstandingExtras(order: { extraPayments?: ExtraPayment[] }) {
  return (order.extraPayments ?? []).filter(
    (extra) => extra.refunded < extra.cents
  );
}

/** Whether the order's own payment settled it, even while an extra one needs review. */
export function settledApartFromExtra(order: {
  status: string;
  beforeExtra?: Infer<typeof beforeExtra>;
}) {
  return (
    order.status === "settled" ||
    (order.status === "exception" && order.beforeExtra?.status === "settled")
  );
}

export function extraPaymentError(extras: ExtraPayment[], earlier?: string) {
  const payments = extras
    .map(
      (extra) =>
        `${formatMoney(extra.cents)} on invoice ${extra.number} (${extra.paymentIntent ?? "no Stripe payment id"})`
    )
    .join(", ");
  return [
    `Extra payment received after this order was already settled: ${payments}; refund or reconcile the extra payment`,
    earlier,
  ]
    .filter(Boolean)
    .join(". Also: ");
}
