import type { OrderLine } from "./validators";

type Refund = { payment: "items" | "shipping"; cents: number };

type ProfitOrder = {
  lines: OrderLine[];
  subtotal: number;
  tax: number;
  shipping?: { state: string; cents?: number; tax?: number };
};

/** The pre-tax share of a refund on a payment of base plus tax. */
function pretax(refunded: number, base: number, tax: number) {
  return base + tax > 0 ? Math.round((refunded * base) / (base + tax)) : 0;
}

/**
 * Revenue, cost, and gross profit for one paid order. Sales tax is passed
 * through to the state, so it is never revenue; a refund takes back its
 * pre-tax share. Shipping is reported apart from gross profit because we
 * charge what the carrier charged us. Cost counts every sold unit, refunded
 * or not, since we already bought it; it is null when any line has no cost.
 */
export function orderProfit(order: ProfitOrder, refunds: Refund[]) {
  const refundedOn = (payment: Refund["payment"]) =>
    refunds
      .filter((refund) => refund.payment === payment)
      .reduce((sum, refund) => sum + refund.cents, 0);
  const shippingPaid =
    order.shipping?.state === "paid" ? (order.shipping.cents ?? 0) : 0;
  const shippingTax =
    order.shipping?.state === "paid" ? (order.shipping.tax ?? 0) : 0;
  const itemRefunds = pretax(refundedOn("items"), order.subtotal, order.tax);
  const shippingRefunds = pretax(
    refundedOn("shipping"),
    shippingPaid,
    shippingTax
  );
  const revenue = order.subtotal - itemRefunds;
  const unknownUnits = order.lines
    .filter((line) => line.costCents === undefined)
    .reduce((sum, line) => sum + line.quantity, 0);
  const knownCost = order.lines.reduce(
    (sum, line) => sum + (line.costCents ?? 0) * line.quantity,
    0
  );
  const cost = unknownUnits ? null : knownCost;
  return {
    sales: order.subtotal,
    refunds: itemRefunds,
    revenue,
    shipping: shippingPaid - shippingRefunds,
    cost,
    knownCost,
    unknownUnits,
    profit: cost === null ? null : revenue - cost,
  };
}

export type OrderProfit = ReturnType<typeof orderProfit>;

/** Splits an order's refunded revenue across its lines by their share of sales. */
export function lineRevenue(order: ProfitOrder, profit: OrderProfit) {
  const shares = order.lines.map((line) => {
    const sales = line.cents * line.quantity;
    return order.subtotal > 0
      ? Math.round((profit.refunds * sales) / order.subtotal)
      : 0;
  });
  const largest = order.lines.reduce(
    (best, line, index) =>
      line.cents * line.quantity >
      (order.lines[best]?.cents ?? 0) * (order.lines[best]?.quantity ?? 0)
        ? index
        : best,
    0
  );
  const remainder =
    profit.refunds - shares.reduce((sum, share) => sum + share, 0);
  return order.lines.map((line, index) => {
    const refunds = (shares[index] ?? 0) + (index === largest ? remainder : 0);
    return {
      line,
      revenue: line.cents * line.quantity - refunds,
      cost:
        line.costCents === undefined ? null : line.costCents * line.quantity,
    };
  });
}
