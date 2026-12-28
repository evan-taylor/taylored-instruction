import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { doc } from "convex-helpers/validators";
import {
  type CreditMail,
  creditCodeFrom,
  creditPrice,
  creditRefundable,
  creditSource,
  creditSubject,
  endOfPacificDay,
  normalizeCreditCode,
  REMINDER_MS,
  taxStaysFiled,
} from "../shared/registration/credit";
import {
  BATCH,
  cents,
  email,
  formatMoney,
} from "../shared/registration/domain";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
} from "./_generated/server";
import {
  creditsForEmail,
  recordEntry,
  scheduleTaxReversal,
  setHold,
  spendable,
  verifiedEmail,
} from "./registrationCreditLedger";
import { audit, enqueue, rate, settle, staff } from "./registrationHelpers";
import { cancelOne } from "./registrationOperations";
import { payableOrder } from "./registrationPayments";
import {
  allocateRefund,
  attendeeBalance,
  refundBalances,
  refundHistory,
} from "./registrationRefundAllocation";
import schema from "./schema";

const CODE_CHECKS = 10;
const PRICE_CHECKS = 20;
const MAX_CREDIT_CENTS = 1_000_000;

type Credit = Doc<"registrationCredits">;

/** Client address for guest rate limits; one shared bucket when it's unknown. */
async function caller(ctx: MutationCtx) {
  return (await ctx.meta.getRequestMetadata()).ip ?? "unknown";
}

function expiration(date: string | null) {
  if (date === null) {
    return;
  }
  const expires = endOfPacificDay(date);
  if (expires === null) {
    throw new ConvexError("Enter the expiration as a date like 2027-12-31");
  }
  if (expires <= Date.now()) {
    throw new ConvexError("Choose an expiration date in the future");
  }
  return expires;
}

function creditAmount(value: number) {
  cents(value);
  if (value <= 0 || value > MAX_CREDIT_CENTS) {
    throw new ConvexError(
      `Enter an amount between $0.01 and ${formatMoney(MAX_CREDIT_CENTS)}`
    );
  }
  return value;
}

function required(reason: string) {
  const trimmed = reason.trim();
  if (!trimmed) {
    throw new ConvexError("Reason required");
  }
  return trimmed;
}

async function creditByCode(ctx: MutationCtx, code: string) {
  return await ctx.db
    .query("registrationCredits")
    .withIndex("by_code", (q) => q.eq("code", code))
    .unique();
}

async function newCode(ctx: MutationCtx, tries = 3): Promise<string> {
  const code = creditCodeFrom(crypto.getRandomValues(new Uint8Array(8)));
  if (!(await creditByCode(ctx, code))) {
    return code;
  }
  if (tries <= 0) {
    throw new ConvexError("Please try issuing the credit again");
  }
  return await newCode(ctx, tries - 1);
}

/** Queues a credit email; the mailer fills in the balance as it sends. */
async function notifyHolder(
  ctx: MutationCtx,
  credit: Credit,
  event: CreditMail["event"]
) {
  const subject = creditSubject({
    event,
    balance: credit.available,
    code: credit.code,
  });
  await enqueue(ctx, {
    key: `credit:${credit._id}:${event}:${Date.now()}`,
    kind: "email",
    recipient: credit.email,
    subject,
    body: subject,
    due: Date.now(),
  });
}

type NewCredit = {
  requestKey: string;
  email: string;
  cents: number;
  expires: number | undefined;
  source: Credit["source"];
  reason: string;
  orderId?: Id<"registrationOrders">;
  notify: boolean;
};

async function issueCredit(
  ctx: MutationCtx,
  actor: Id<"users">,
  input: NewCredit
) {
  const now = Date.now();
  const id = await ctx.db.insert("registrationCredits", {
    requestKey: input.requestKey,
    email: input.email,
    code: await newCode(ctx),
    token: `${crypto.randomUUID()}${crypto.randomUUID()}`,
    amount: input.cents,
    available: input.cents,
    held: 0,
    lapsed: 0,
    state: "active",
    expires: input.expires,
    // The issue email already names a date this close.
    remindedFor:
      input.expires !== undefined && input.expires - now <= REMINDER_MS
        ? input.expires
        : undefined,
    source: input.source,
    reason: input.reason,
    orderId: input.orderId,
    createdBy: actor,
  });
  await recordEntry(ctx, {
    creditId: id,
    kind: "issued",
    cents: input.cents,
    balance: input.cents,
    orderId: input.orderId,
    actor,
    note: input.reason,
  });
  const credit = await ctx.db.get(id);
  if (!credit) {
    throw new Error("Credit insert failed");
  }
  if (input.notify) {
    await notifyHolder(ctx, credit, "issued");
  }
  await audit(
    ctx,
    actor,
    "credit-issued",
    id,
    `${formatMoney(input.cents)} to ${input.email}: ${input.reason}; notify=${input.notify}`
  );
  return credit;
}

const creditRow = doc(schema, "registrationCredits").omit("token");

function withoutToken({ token: _token, ...credit }: Credit) {
  return credit;
}

/** Every credit, newest first, or those whose email starts with `search`. */
export const list = query({
  args: {
    search: v.optional(v.string()),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(creditRow),
  handler: async (ctx, args) => {
    await staff(ctx);
    const search = args.search?.trim().toLowerCase();
    const credits = ctx.db.query("registrationCredits");
    const result = await (search
      ? credits.withIndex("by_email", (q) =>
          q.gte("email", search).lt("email", `${search}\uffff`)
        )
      : credits.order("desc")
    ).paginate(args.paginationOpts);
    return { ...result, page: result.page.map(withoutToken) };
  },
});

/** One credit's history, newest first. */
export const ledger = query({
  args: {
    id: v.id("registrationCredits"),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(
    doc(schema, "registrationCreditEntries").extend({
      actorName: v.string(),
      orderTitle: v.optional(v.string()),
    })
  ),
  handler: async (ctx, args) => {
    await staff(ctx);
    const result = await ctx.db
      .query("registrationCreditEntries")
      .withIndex("by_creditId", (q) => q.eq("creditId", args.id))
      .order("desc")
      .paginate(args.paginationOpts);
    return {
      ...result,
      page: await Promise.all(
        result.page.map(async (entry) => {
          const userId = ctx.db.normalizeId("users", entry.actor);
          const [user, order] = await Promise.all([
            userId ? ctx.db.get(userId) : null,
            entry.orderId ? ctx.db.get(entry.orderId) : null,
          ]);
          return {
            ...entry,
            actorName: user?.name ?? user?.email ?? "Automatic",
            orderTitle: order?.title,
          };
        })
      ),
    };
  },
});

export const issue = mutation({
  args: {
    requestKey: v.string(),
    email: v.string(),
    cents: v.number(),
    /** Last day it works, "YYYY-MM-DD" Pacific; null never expires. */
    expires: v.union(v.string(), v.null()),
    source: creditSource,
    reason: v.string(),
    notify: v.optional(v.boolean()),
  },
  returns: v.object({ id: v.id("registrationCredits"), code: v.string() }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (args.requestKey.length < 24) {
      throw new ConvexError("Operation key required");
    }
    const previous = await ctx.db
      .query("registrationCredits")
      .withIndex("by_requestKey", (q) => q.eq("requestKey", args.requestKey))
      .unique();
    if (previous) {
      return { id: previous._id, code: previous.code };
    }
    const credit = await issueCredit(ctx, actor.userId, {
      requestKey: args.requestKey,
      email: email(args.email),
      cents: creditAmount(args.cents),
      expires: expiration(args.expires),
      source: args.source,
      reason: required(args.reason),
      notify: args.notify ?? true,
    });
    return { id: credit._id, code: credit.code };
  },
});

/** The balance after a new expiration, which revives what an expired credit forfeited. */
async function extend(
  ctx: MutationCtx,
  credit: Credit,
  expires: number | undefined,
  actor: string,
  note: string
) {
  if (credit.state !== "expired") {
    return credit.available;
  }
  const available = credit.available + credit.lapsed;
  await ctx.db.patch(credit._id, { state: "active", lapsed: 0, available });
  await recordEntry(ctx, {
    creditId: credit._id,
    kind: "reinstated",
    cents: credit.lapsed,
    balance: available,
    actor,
    note: expires === undefined ? `${note} (no expiration)` : note,
  });
  return available;
}

export const adjust = mutation({
  args: {
    id: v.id("registrationCredits"),
    /** New spendable balance. */
    available: v.optional(v.number()),
    /** New last day, or null for none; omit to leave it alone. */
    expires: v.optional(v.union(v.string(), v.null())),
    reason: v.string(),
    notify: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const reason = required(args.reason);
    const credit = await ctx.db.get(args.id);
    if (!credit || credit.state === "voided") {
      throw new ConvexError("This credit was voided; issue a new one instead");
    }
    if (args.available === undefined && args.expires === undefined) {
      throw new ConvexError("Change the balance or the expiration");
    }
    if (credit.state === "expired" && args.expires === undefined) {
      throw new ConvexError(
        "This credit has expired. Set a new expiration to bring it back"
      );
    }
    let balance = credit.available;
    if (args.expires !== undefined) {
      const expires = expiration(args.expires);
      balance = await extend(ctx, credit, expires, actor.userId, reason);
      await ctx.db.patch(credit._id, { expires, remindedFor: undefined });
    }
    if (args.available !== undefined && args.available !== balance) {
      cents(args.available);
      if (args.available > MAX_CREDIT_CENTS) {
        creditAmount(args.available);
      }
      await ctx.db.patch(credit._id, { available: args.available });
      await recordEntry(ctx, {
        creditId: credit._id,
        kind: "adjusted",
        cents: args.available - balance,
        balance: args.available,
        actor: actor.userId,
        note: reason,
      });
    }
    const saved = await ctx.db.get(credit._id);
    if (saved && (args.notify ?? true)) {
      await notifyHolder(ctx, saved, "updated");
    }
    await audit(
      ctx,
      actor.userId,
      "credit-adjusted",
      credit._id,
      `${formatMoney(credit.available)} to ${formatMoney(saved?.available ?? 0)}${args.expires === undefined ? "" : `; expires ${args.expires ?? "never"}`}: ${reason}`
    );
    return null;
  },
});

/** Ends a credit for good. An unfinished checkout keeps what it already holds. */
export const voidCredit = mutation({
  args: {
    id: v.id("registrationCredits"),
    reason: v.string(),
    notify: v.optional(v.boolean()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const reason = required(args.reason);
    const credit = await ctx.db.get(args.id);
    if (!credit) {
      throw new ConvexError("Credit not found");
    }
    if (credit.state === "voided") {
      return null;
    }
    await ctx.db.patch(credit._id, { state: "voided", available: 0 });
    await recordEntry(ctx, {
      creditId: credit._id,
      kind: "voided",
      cents: credit.available,
      balance: 0,
      actor: actor.userId,
      note: reason,
    });
    if (args.notify ?? true) {
      await notifyHolder(ctx, credit, "voided");
    }
    await audit(
      ctx,
      actor.userId,
      "credit-voided",
      credit._id,
      `${formatMoney(credit.available)}: ${reason}`
    );
    return null;
  },
});

async function refundSeats(
  ctx: QueryCtx,
  order: Doc<"registrationOrders">,
  seatIds: Id<"registrationSeats">[]
) {
  const seats = await Promise.all(
    [...new Set(seatIds)].map((id) => ctx.db.get(id))
  );
  return seats.map((seat) => {
    if (seat?.orderId !== order._id) {
      throw new ConvexError("Choose attendees on this order");
    }
    return seat;
  });
}

async function seatRefund(
  ctx: QueryCtx,
  order: Doc<"registrationOrders">,
  emails: string[]
) {
  const balances = refundBalances(order, await refundHistory(ctx, order));
  return Math.min(attendeeBalance(balances, emails), creditRefundable(order));
}

/** What refunding these attendees returns, after any earlier refunds. */
export const refundAmount = query({
  args: {
    orderId: v.id("registrationOrders"),
    seatIds: v.array(v.id("registrationSeats")),
  },
  returns: v.number(),
  handler: async (ctx, args) => {
    await staff(ctx);
    const order = await ctx.db.get(args.orderId);
    if (!order) {
      throw new ConvexError("Order not found");
    }
    const seats = await refundSeats(ctx, order, args.seatIds);
    return await seatRefund(
      ctx,
      order,
      seats.map((seat) => seat.email)
    );
  },
});

/**
 * Returns what someone paid as account credit instead of money. It always
 * issues a new credit with its own code and expiration, and counts as a
 * refund on the order so the same payment can't be returned twice.
 */
export const refundToCredit = mutation({
  args: {
    orderId: v.id("registrationOrders"),
    /** Attendees being refunded; any still enrolled are canceled. */
    seatIds: v.array(v.id("registrationSeats")),
    /** Defaults to what's left of those attendees' share of the payment. */
    cents: v.optional(v.number()),
    expires: v.union(v.string(), v.null()),
    reason: v.string(),
    key: v.string(),
    notify: v.optional(v.boolean()),
  },
  returns: v.object({
    creditId: v.id("registrationCredits"),
    code: v.string(),
    cents: v.number(),
    canceled: v.number(),
  }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const reason = required(args.reason);
    if (args.key.length < 24) {
      throw new ConvexError("Operation key required");
    }
    const previous = await ctx.db
      .query("registrationRefunds")
      .withIndex("by_key", (q) => q.eq("key", args.key))
      .unique();
    const issued = previous?.creditId
      ? await ctx.db.get(previous.creditId)
      : null;
    if (issued) {
      return {
        creditId: issued._id,
        code: issued.code,
        cents: issued.amount,
        canceled: 0,
      };
    }
    const order = await ctx.db.get(args.orderId);
    if (order?.status !== "settled" && order?.status !== "exception") {
      throw new ConvexError("Only a paid order can be refunded as credit");
    }
    const seats = await refundSeats(ctx, order, args.seatIds);
    const emails = seats.map((seat) => seat.email);
    const amount = creditAmount(
      args.cents ?? (await seatRefund(ctx, order, emails))
    );
    if (amount > creditRefundable(order)) {
      throw new ConvexError(
        `Only ${formatMoney(creditRefundable(order))} of this order can still be refunded`
      );
    }
    const notify = args.notify ?? true;
    const allocations = await allocateRefund(ctx, order, amount, emails);
    const credit = await issueCredit(ctx, actor.userId, {
      requestKey: `refund:${args.key}`,
      email: order.purchaser,
      cents: amount,
      expires: expiration(args.expires),
      source: "refund",
      reason,
      orderId: order._id,
      notify,
    });
    const refundId = await ctx.db.insert("registrationRefunds", {
      orderId: order._id,
      key: args.key,
      cents: amount,
      reason,
      allocations,
      actor: actor.userId,
      state: "succeeded",
      creditId: credit._id,
    });
    const refunded = order.refunded + amount;
    await ctx.db.patch(order._id, {
      refunded,
      refundedToCredit: (order.refundedToCredit ?? 0) + amount,
      ...(order.source === "invoice-extra-payment" &&
      refunded >= order.total + (order.tax ?? 0)
        ? { status: "settled" as const, error: undefined }
        : {}),
    });
    await scheduleTaxReversal(ctx, order, refundId);
    const enrolled = seats.filter(
      (seat) => seat.state === "active" || seat.state === "held"
    );
    await enrolled.reduce(async (before, seat) => {
      await before;
      await cancelOne(ctx, actor, seat, {
        reason,
        notify,
        cancelWholeOrder: false,
        refundedToCredit: true,
      });
    }, Promise.resolve());
    await audit(
      ctx,
      actor.userId,
      "refunded-to-credit",
      order._id,
      `${formatMoney(amount)}: ${reason}${taxStaysFiled(order) ? " (sales tax still counted in Stripe Tax)" : ""}`
    );
    return {
      creditId: credit._id,
      code: credit.code,
      cents: amount,
      canceled: enrolled.length,
    };
  },
});

/** The signed-in person's usable credit; null for guests. */
export const mine = query({
  args: {},
  returns: v.union(
    v.object({
      email: v.string(),
      total: v.number(),
      credits: v.array(
        v.object({
          id: v.id("registrationCredits"),
          code: v.string(),
          available: v.number(),
          expires: v.optional(v.number()),
        })
      ),
    }),
    v.null()
  ),
  handler: async (ctx) => {
    const address = await verifiedEmail(ctx);
    if (!address) {
      return null;
    }
    const credits = (await creditsForEmail(ctx, address)).filter((credit) =>
      spendable(credit)
    );
    return {
      email: address,
      total: credits.reduce((sum, credit) => sum + credit.available, 0),
      credits: credits.map(({ _id, code, available, expires }) => ({
        id: _id,
        code,
        available,
        expires,
      })),
    };
  },
});

function unusable(credit: Credit) {
  if (credit.state === "voided") {
    return "This credit is no longer active. Contact us if that looks wrong.";
  }
  if (
    credit.state === "expired" ||
    (credit.expires !== undefined && credit.expires <= Date.now())
  ) {
    return "This credit has expired. Contact us if you need help.";
  }
  return credit.held > 0
    ? "This credit is being used in another checkout. Finish or cancel that one first."
    : "This credit has already been used.";
}

/**
 * Checks a guest's credit code. Misses are returned, not thrown, so the
 * attempt still counts toward the limit.
 */
export const redeem = mutation({
  args: { code: v.string() },
  returns: v.union(
    v.object({
      ok: v.literal(true),
      code: v.string(),
      token: v.string(),
      available: v.number(),
      expires: v.optional(v.number()),
    }),
    v.object({ ok: v.literal(false), message: v.string() })
  ),
  handler: async (ctx, args) => {
    await rate(ctx, `credit-code:${await caller(ctx)}`, CODE_CHECKS);
    const code = normalizeCreditCode(args.code);
    const credit = code ? await creditByCode(ctx, code) : null;
    if (!credit) {
      return {
        ok: false as const,
        message:
          "We don’t recognize this credit code. Check the email we sent you; it looks like TI-XXXX-XXXX.",
      };
    }
    if (!spendable(credit)) {
      return { ok: false as const, message: unusable(credit) };
    }
    return {
      ok: true as const,
      code: credit.code,
      token: credit.token,
      available: credit.available,
      expires: credit.expires,
    };
  },
});

/** Counts tax lookups, which cost money, before one is made. */
export const pricing = internalMutation({
  args: { orderId: v.id("registrationOrders") },
  returns: v.null(),
  handler: async (ctx, args) => {
    await rate(ctx, `credit-price:${args.orderId}`, PRICE_CHECKS);
    return null;
  },
});

/** Applies the order's credit to its full price including tax. */
export const priced = internalMutation({
  args: {
    orderId: v.id("registrationOrders"),
    requestKey: v.string(),
    calculation: v.string(),
    tax: v.number(),
  },
  returns: creditPrice,
  handler: async (ctx, args) => {
    const order = await payableOrder(ctx, args);
    if (!order.credit || order.stripeSession) {
      throw new ConvexError(
        "Payment has already started for this order. Start over to change the address."
      );
    }
    cents(args.tax);
    const amount = order.total + args.tax;
    const { applied, uses } = await setHold(
      ctx,
      order,
      order.credit.creditIds,
      amount
    );
    const due = amount - applied;
    await ctx.db.patch(order._id, {
      tax: args.tax,
      credit: {
        ...order.credit,
        uses,
        applied,
        due,
        taxCalculation: args.calculation,
      },
    });
    return { subtotal: order.total, tax: args.tax, credit: applied, due };
  },
});

/** Completes an order that account credit covers in full. */
export const confirm = mutation({
  args: { orderId: v.id("registrationOrders"), requestKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const current = await ctx.db.get(args.orderId);
    if (
      current?.requestKey === args.requestKey &&
      current.status === "settled"
    ) {
      return null;
    }
    const order = await payableOrder(ctx, args);
    if (!order.credit?.taxCalculation || order.credit.due !== 0) {
      throw new ConvexError("This order still has a balance to pay by card.");
    }
    await settle(ctx, order, "credit");
    return null;
  },
});

export const saleData = internalQuery({
  args: { orderId: v.id("registrationOrders") },
  returns: v.union(
    v.object({
      calculation: v.optional(v.string()),
      transaction: v.optional(v.string()),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    return order?.credit
      ? {
          calculation: order.credit.taxCalculation,
          transaction: order.credit.taxTransaction,
        }
      : null;
  },
});

export const saleRecorded = internalMutation({
  args: { orderId: v.id("registrationOrders"), transaction: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (order?.credit) {
      await ctx.db.patch(order._id, {
        credit: { ...order.credit, taxTransaction: args.transaction },
      });
    }
    return null;
  },
});

export const reversalRecorded = internalMutation({
  args: { refundId: v.id("registrationRefunds"), reversal: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await ctx.db.patch(args.refundId, { taxReversal: args.reversal });
    return null;
  },
});

/** Leaves a trace staff can find when Stripe Tax never accepted a record. */
export const taxRecordFailed = internalMutation({
  args: { orderId: v.id("registrationOrders"), error: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    await audit(ctx, "system", "tax-record-failed", args.orderId, args.error);
    return null;
  },
});

/** Hourly: forfeits what's left on credits past their last day. */
export const expire = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("registrationCredits")
      .withIndex("by_state_and_expires", (q) =>
        q.eq("state", "active").gt("expires", 0).lte("expires", Date.now())
      )
      .take(BATCH);
    await Promise.all(
      rows.map(async (credit) => {
        await ctx.db.patch(credit._id, {
          state: "expired",
          available: 0,
          lapsed: credit.lapsed + credit.available,
        });
        if (credit.available > 0) {
          await recordEntry(ctx, {
            creditId: credit._id,
            kind: "expired",
            cents: credit.available,
            balance: 0,
            actor: "system",
          });
        }
      })
    );
    if (rows.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.registrationCredits.expire, {});
    }
    return null;
  },
});

/** Daily: one email per credit, two weeks before it expires. */
export const remind = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const rows = await ctx.db
      .query("registrationCredits")
      .withIndex("by_state_and_expires", (q) =>
        q
          .eq("state", "active")
          .gt("expires", now)
          .lte("expires", now + REMINDER_MS)
      )
      .filter((q) =>
        q.and(
          q.eq(q.field("remindedFor"), undefined),
          q.gt(q.field("available"), 0)
        )
      )
      .take(BATCH);
    await Promise.all(
      rows.map(async (credit) => {
        await ctx.db.patch(credit._id, { remindedFor: credit.expires });
        await notifyHolder(ctx, credit, "reminder");
      })
    );
    if (rows.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.registrationCredits.remind, {});
    }
    return null;
  },
});
