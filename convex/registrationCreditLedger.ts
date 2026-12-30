import { getAuthUserId } from "@convex-dev/auth/server";
import { type Infer, v } from "convex/values";
import { creditToward } from "../shared/registration/credit";
import { BATCH, email } from "../shared/registration/domain";
import { settledApartFromExtra } from "../shared/registration/extra-payment";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";

/**
 * Every change to a credit's balance goes through here, so each one leaves a
 * ledger entry and no credit is spent twice. Checkout, settlement, and
 * release call these inside their own transaction.
 */

/** Which credit a checkout asks for: the signed-in account's, a redeemed code's, or both. */
export const creditClaim = v.object({
  account: v.boolean(),
  token: v.optional(v.string()),
});

type Credit = Doc<"registrationCredits">;
type Order = Doc<"registrationOrders">;
type Entry = Doc<"registrationCreditEntries">;

export async function recordEntry(
  ctx: MutationCtx,
  entry: Omit<Entry, "_id" | "_creationTime" | "at">
) {
  await ctx.db.insert("registrationCreditEntries", {
    ...entry,
    at: Date.now(),
  });
}

/** Neither voided nor past its last day, even before the hourly sweep marks it. */
export function live(credit: Credit) {
  return (
    credit.state === "active" &&
    (credit.expires === undefined || credit.expires > Date.now())
  );
}

export function spendable(credit: Credit) {
  return live(credit) && credit.available > 0;
}

/** Soonest to expire first; credit that never expires goes last. */
function byExpiry(a: Credit, b: Credit) {
  return (
    (a.expires ?? Number.MAX_SAFE_INTEGER) -
      (b.expires ?? Number.MAX_SAFE_INTEGER) ||
    a._creationTime - b._creationTime
  );
}

/** The signed-in account's verified email, or null for a guest. */
export async function verifiedEmail(ctx: QueryCtx) {
  const id = await getAuthUserId(ctx);
  const user = id ? await ctx.db.get(id) : null;
  return user?.email && user.emailVerificationTime !== undefined
    ? email(user.email)
    : null;
}

export async function creditsForEmail(ctx: QueryCtx, address: string) {
  const rows = await ctx.db
    .query("registrationCredits")
    .withIndex("by_email", (q) => q.eq("email", address))
    .order("desc")
    .take(BATCH);
  return rows.sort(byExpiry);
}

/**
 * The credits a checkout may spend. An email typed into the form is never
 * enough: it takes a verified sign-in or a redeemed code.
 */
async function claimedCredits(
  ctx: QueryCtx,
  claim: Infer<typeof creditClaim> | undefined
) {
  if (!claim) {
    return [];
  }
  const { token } = claim;
  const [address, redeemed] = await Promise.all([
    claim.account ? verifiedEmail(ctx) : null,
    token
      ? ctx.db
          .query("registrationCredits")
          .withIndex("by_token", (q) => q.eq("token", token))
          .unique()
      : null,
  ]);
  const own = address ? await creditsForEmail(ctx, address) : [];
  const extra =
    redeemed && !own.some((credit) => credit._id === redeemed._id)
      ? [redeemed]
      : [];
  return [...own, ...extra]
    .filter((credit) => spendable(credit))
    .sort(byExpiry);
}

/** Moves one credit's share of an order up or down to `cents`. */
async function setShare(
  ctx: MutationCtx,
  order: Order,
  share: { credit: Credit; held: number; cents: number }
) {
  const { credit, held, cents } = share;
  const change = cents - held;
  if (change === 0) {
    return;
  }
  const available = credit.available - change;
  await ctx.db.patch(credit._id, { available, held: credit.held + change });
  await recordEntry(ctx, {
    creditId: credit._id,
    kind: change > 0 ? "held" : "released",
    cents: Math.abs(change),
    balance: available,
    orderId: order._id,
    actor: "system",
  });
}

/**
 * Holds up to `amount` across the order's credits, starting from whatever it
 * already holds. Reading the balances and writing the hold in one mutation
 * is what stops two checkouts from spending the same money.
 */
export async function setHold(
  ctx: MutationCtx,
  order: Order,
  creditIds: Id<"registrationCredits">[],
  amount: number
) {
  const prior = order.credit?.uses ?? [];
  const pools = (
    await Promise.all(
      creditIds.map(async (id) => {
        const credit = await ctx.db.get(id);
        if (!credit) {
          return null;
        }
        const held = prior.find((use) => use.creditId === id)?.cents ?? 0;
        return {
          credit,
          held,
          most: held + (live(credit) ? credit.available : 0),
        };
      })
    )
  ).filter((pool) => pool !== null);
  const applied = creditToward(
    amount,
    pools.reduce((sum, pool) => sum + pool.most, 0)
  );
  let remaining = applied;
  const shares = pools.map((pool) => {
    const cents = Math.min(pool.most, remaining);
    remaining -= cents;
    return { ...pool, cents };
  });
  await Promise.all(shares.map((share) => setShare(ctx, order, share)));
  return {
    applied,
    uses: shares
      .filter((share) => share.cents > 0)
      .map((share) => ({ creditId: share.credit._id, cents: share.cents })),
  };
}

/** Holds the claimed credit against a self-serve checkout's pre-tax total. */
export async function holdCredit(
  ctx: MutationCtx,
  order: Order,
  claim: Infer<typeof creditClaim> | undefined
) {
  if (order.status !== "hold" || order.total === 0 || order.billedTo) {
    return;
  }
  const credits = await claimedCredits(ctx, claim);
  if (!credits.length) {
    return;
  }
  const creditIds = credits.map((credit) => credit._id);
  const { applied, uses } = await setHold(ctx, order, creditIds, order.total);
  if (applied > 0) {
    await ctx.db.patch(order._id, { credit: { creditIds, uses, applied } });
    return applied;
  }
}

/** Puts a hold back, or lets it lapse if the credit ended in the meantime. */
async function giveBack(
  ctx: MutationCtx,
  order: Order,
  use: { creditId: Id<"registrationCredits">; cents: number },
  note: string
) {
  const credit = await ctx.db.get(use.creditId);
  if (!credit) {
    return;
  }
  const held = credit.held - use.cents;
  const returned = credit.available + use.cents;
  const entry = {
    creditId: credit._id,
    cents: use.cents,
    orderId: order._id,
    actor: "system",
  };
  await recordEntry(ctx, {
    ...entry,
    kind: "released",
    balance: returned,
    note,
  });
  if (credit.state === "active") {
    await ctx.db.patch(credit._id, { held, available: returned });
    return;
  }
  await ctx.db.patch(credit._id, {
    held,
    ...(credit.state === "expired"
      ? { lapsed: credit.lapsed + use.cents }
      : {}),
  });
  await recordEntry(ctx, {
    ...entry,
    kind: credit.state,
    balance: credit.available,
  });
}

/** Returns an unfinished order's held credit to the person it belongs to. */
export async function releaseCredit(
  ctx: MutationCtx,
  order: Order,
  note: string
) {
  if (!order.credit?.uses.length) {
    return;
  }
  await Promise.all(
    order.credit.uses.map((use) => giveBack(ctx, order, use, note))
  );
  // `due` stays: it's what a late card payment would have collected.
  await ctx.db.patch(order._id, {
    credit: { ...order.credit, uses: [], applied: 0 },
  });
}

/** Turns a settled order's held credit into spent credit. */
export async function spendCredit(ctx: MutationCtx, order: Order) {
  if (!order.credit) {
    return;
  }
  await Promise.all(
    order.credit.uses.map(async (use) => {
      const credit = await ctx.db.get(use.creditId);
      if (!credit) {
        return;
      }
      await ctx.db.patch(credit._id, { held: credit.held - use.cents });
      await recordEntry(ctx, {
        creditId: credit._id,
        kind: "used",
        cents: use.cents,
        balance: credit.available,
        orderId: order._id,
        actor: "system",
      });
    })
  );
  if (order.credit.taxCalculation) {
    await ctx.scheduler.runAfter(
      0,
      internal.registrationCreditCheckout.recordSale,
      { orderId: order._id, attempt: 0 }
    );
  }
}

/** Tells Stripe Tax about a refund on a sale we recorded there ourselves. */
export async function scheduleTaxReversal(
  ctx: MutationCtx,
  order: Order,
  refundId: Id<"registrationRefunds">
) {
  // Only a settled credit order was ever filed.
  if (settledApartFromExtra(order) && order.credit?.taxCalculation) {
    await ctx.scheduler.runAfter(
      0,
      internal.registrationCreditCheckout.reverseSale,
      { refundId, attempt: 0 }
    );
  }
}
