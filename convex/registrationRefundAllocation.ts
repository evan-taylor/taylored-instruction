import { ConvexError } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

type Order = Doc<"registrationOrders">;
type Refund = Doc<"registrationRefunds">;

export async function refundHistory(ctx: QueryCtx, order: Order) {
  const rows = await ctx.db
    .query("registrationRefunds")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .take(1000);
  if (rows.length === 1000) {
    throw new ConvexError("Refund history requires reconciliation");
  }
  return rows.filter((refund) => refund.state !== "failed");
}

/** Tax refunded for one attendee, kept apart from what their lines cost. */
function taxLine(attendee: string) {
  return `tax:${attendee}`;
}

/** Moves refunds already made to an attendee over to their corrected email. */
export function renameAllocations(
  allocations: NonNullable<Refund["allocations"]>,
  from: string,
  to: string
) {
  return allocations.map((entry) => {
    if (entry.email === from) {
      return { ...entry, email: to };
    }
    return entry.email === "order" && entry.lineId === taxLine(from)
      ? { ...entry, lineId: taxLine(to) }
      : entry;
  });
}

/**
 * What's left to refund on each attendee's lines and on their share of the
 * sales tax. Shares are cut from running totals so they add up to the tax.
 */
export function refundBalances(order: Order, history: Refund[]) {
  const consumed = new Map<string, number>();
  let taxRefunded = 0;
  for (const { email, lineId, cents } of history.flatMap(
    (refund) => refund.allocations ?? []
  )) {
    const key = `${email}:${lineId}`;
    consumed.set(key, (consumed.get(key) ?? 0) + cents);
    if (email === "order") {
      taxRefunded += cents;
    }
  }
  const tax = order.tax ?? 0;
  const taxLeft = Math.max(0, tax - taxRefunded);
  const taxThrough = (cents: number) =>
    order.total ? Math.round((tax * cents) / order.total) : 0;
  let running = 0;
  const seats = order.seats.map((seat) => {
    const { email } = seat.attendee;
    const lines = seat.lines.map((line) => ({
      lineId: line.id,
      cents: Math.max(
        0,
        line.cents - line.discount - (consumed.get(`${email}:${line.id}`) ?? 0)
      ),
    }));
    const before = taxThrough(running);
    running += seat.total;
    const share =
      taxThrough(running) -
      before -
      (consumed.get(`order:${taxLine(email)}`) ?? 0);
    return {
      email,
      lines,
      tax: Math.min(taxLeft, Math.max(0, share)),
    };
  });
  return { seats, taxLeft };
}

/** What's left of these attendees' share of the payment, with its sales tax. */
export function attendeeBalance(
  { seats, taxLeft }: ReturnType<typeof refundBalances>,
  emails: string[]
) {
  const chosen = seats.filter((seat) => emails.includes(seat.email));
  const lines = chosen
    .flatMap((seat) => seat.lines)
    .reduce((sum, line) => sum + line.cents, 0);
  const tax = chosen.reduce((sum, seat) => sum + seat.tax, 0);
  return lines + Math.min(tax, taxLeft);
}

// Stable seat/line order makes partial refunds reproducible and auditable.
export async function allocateRefund(
  ctx: MutationCtx,
  order: Order,
  amount: number,
  /** Attendees whose lines and share of the tax are refunded first. */
  first: string[] = []
) {
  const history = await refundHistory(ctx, order);
  if (history.some((refund) => !refund.allocations)) {
    throw new ConvexError(
      "Legacy refund requires line allocation reconciliation"
    );
  }
  const { seats, taxLeft } = refundBalances(order, history);
  let remaining = amount;
  let tax = taxLeft;
  const allocations: { email: string; lineId: string; cents: number }[] = [];
  const take = (email: string, lineId: string, available: number) => {
    const cents = Math.min(remaining, available);
    if (cents > 0) {
      allocations.push({ email, lineId, cents });
      remaining -= cents;
    }
    return cents;
  };
  const takeLines = (seat: (typeof seats)[number]) => {
    for (const line of seat.lines) {
      take(seat.email, line.lineId, line.cents);
    }
  };
  for (const seat of seats.filter((s) => first.includes(s.email))) {
    takeLines(seat);
    tax -= take("order", taxLine(seat.email), Math.min(tax, seat.tax));
  }
  for (const seat of seats.filter((s) => !first.includes(s.email))) {
    takeLines(seat);
  }
  // Collected sales tax is refundable alongside the lines it was charged on.
  take("order", "tax", tax);
  if (remaining) {
    throw new ConvexError("Refund exceeds unrefunded purchased lines");
  }
  return allocations;
}
