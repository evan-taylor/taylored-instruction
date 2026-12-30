import { ConvexError, v } from "convex/values";
import { cardRefundable } from "../shared/registration/credit";
import {
  type Attendee,
  BATCH,
  CHECKOUT_HOLD_MS,
  quote,
  type Settings,
} from "../shared/registration/domain";
import { settledApartFromExtra } from "../shared/registration/extra-payment";
import { answer } from "../shared/registration/validators";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { moveHolds } from "./inventoryHelpers";
import { moveCharge } from "./registrationBillingLedger";
import { audit, offering, settle, staff } from "./registrationHelpers";
import { allocateRefund } from "./registrationRefundAllocation";

const PENDING_REFUND =
  "Wait for pending refunds to finish before transferring this registration";
const UNPAID_SOURCE =
  "Access was released before payment. Transfer this attendee after the order is paid.";

export async function retainedCredit(
  ctx: QueryCtx,
  seat: Doc<"registrationSeats">,
  depth = 0
): Promise<number> {
  if (depth >= 100) {
    throw new ConvexError("Transfer history requires reconciliation");
  }
  const order = await ctx.db.get(seat.orderId);
  if (!order) {
    throw new ConvexError("Original order missing");
  }
  const additions = await paidMaterialOrders(ctx, seat);
  const payments = await Promise.all(
    [order, ...additions].map((payment) =>
      paymentCredit(ctx, payment, seat.email)
    )
  );
  const materialTotal = additions.reduce(
    (sum, payment) => sum + (payment.source === "waived" ? 0 : payment.total),
    0
  );
  const previous = seat.transferredFrom
    ? await ctx.db.get(seat.transferredFrom)
    : null;
  const inherited = previous
    ? await retainedCredit(ctx, previous, depth + 1)
    : 0;
  return Math.max(
    0,
    Math.min(
      seat.snapshot.total + materialTotal,
      payments.reduce((sum, credit) => sum + credit, 0) + inherited
    )
  );
}

async function paidMaterialOrders(
  ctx: QueryCtx,
  seat: Doc<"registrationSeats">
) {
  const orders = await ctx.db
    .query("registrationOrders")
    .withIndex("by_parentOrderId", (q) => q.eq("parentOrderId", seat.orderId))
    .take(101);
  if (orders.length > 100) {
    throw new ConvexError("Material order history requires reconciliation");
  }
  return orders.filter(
    (order) =>
      order.materialSeatId === seat._id &&
      order.settledAt &&
      (settledApartFromExtra(order) || order.source === "invoice-extra-payment")
  );
}

async function paymentCredit(
  ctx: QueryCtx,
  order: Doc<"registrationOrders">,
  email: string
) {
  // This source marks a separate card payment received after offline settlement.
  // Returning that duplicate does not return the original offline tuition.
  const refunds =
    order.source === "invoice-extra-payment"
      ? []
      : await ctx.db
          .query("registrationRefunds")
          .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
          .take(1000);
  if (refunds.length === 1000) {
    throw new ConvexError("Refund history requires reconciliation");
  }
  let refunded = 0;
  for (const refund of refunds) {
    if (refund.state === "failed") {
      continue;
    }
    if (refund.state === "pending") {
      // A pending refund for another attendee on the same group order does
      // not change this attendee's credit.
      if (
        !refund.allocations ||
        refund.allocations.some((allocation) => allocation.email === email)
      ) {
        throw new ConvexError(PENDING_REFUND);
      }
      continue;
    }
    if (!refund.allocations) {
      throw new ConvexError(
        "Legacy refund requires line allocation reconciliation"
      );
    }
    refunded += refund.allocations
      .filter((allocation) => allocation.email === email)
      .reduce((sum, allocation) => sum + allocation.cents, 0);
  }
  const purchased =
    order.source === "waived"
      ? 0
      : order.seats
          .filter((item) => item.attendee.email === email)
          .reduce((sum, item) => sum + item.total, 0);
  return Math.max(0, purchased - refunded);
}

/** Use the current selection and staff exclusions when moving within a course. */
function destinationSelection(
  config: Settings,
  seat: Doc<"registrationSeats">,
  courseId: Id<"registrationCourses">
) {
  const sameCourse = seat.courseId === courseId;
  const current = new Set(
    seat.snapshot.materials.map((item) => item.materialId)
  );
  const materials = sameCourse
    ? [
        ...config.materials.filter(
          (item) => !seat.excludedMaterialIds?.includes(item.materialId)
        ),
        ...seat.snapshot.materials
          .filter(
            (item) =>
              !config.materials.some(
                (attached) =>
                  attached.materialId === item.materialId ||
                  attached.id === item.id
              )
          )
          .map((item) => ({ ...item, policy: "included" as const })),
      ]
    : config.materials;
  const allowed = new Set(materials.map((item) => item.id));
  return {
    config: { ...config, materials },
    attendee: {
      ...seat.snapshot.attendee,
      selected: sameCourse
        ? materials
            .filter((item) => current.has(item.materialId))
            .map((item) => item.id)
        : seat.snapshot.attendee.selected.filter((id) => allowed.has(id)),
      waived: sameCourse
        ? materials
            .filter(
              (item) =>
                item.policy === "waivable" && !current.has(item.materialId)
            )
            .map((item) => item.id)
        : seat.snapshot.attendee.waived.filter((id) => allowed.has(id)),
    },
    excludedMaterialIds: sameCourse ? seat.excludedMaterialIds : undefined,
  };
}

export const transfer = mutation({
  args: {
    seatId: v.id("registrationSeats"),
    sessionId: v.id("registrationSessions"),
    choice: v.union(
      v.literal("collect"),
      v.literal("refund"),
      v.literal("keep")
    ),
    reason: v.string(),
    requestKey: v.string(),
    answers: v.optional(v.array(answer)),
  },
  returns: v.object({
    orderId: v.id("registrationOrders"),
    seatId: v.id("registrationSeats"),
    adjustment: v.number(),
  }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (!args.reason.trim()) {
      throw new ConvexError("Transfer reason required");
    }
    const previous = await previousTransfer(ctx, args.seatId);
    if (previous) {
      return previous;
    }
    const source = await ctx.db.get(args.seatId);
    const target = await ctx.db.get(args.sessionId);
    if (
      !source?.settledAt ||
      source.state !== "active" ||
      !target ||
      target.state !== "open" ||
      target._id === source.sessionId
    ) {
      throw new ConvexError(
        "Choose a settled active registration and a different open session"
      );
    }
    const sourceOrder = await paidSourceOrder(ctx, source);
    const billedTo = organizationTransfer(sourceOrder, args.choice);
    const { config } = await offering(ctx, target.courseId, target._id);
    if (target.reserved >= target.capacity) {
      throw new ConvexError("Target session is full");
    }
    const duplicate = await ctx.db
      .query("registrationSeats")
      .withIndex("by_sessionId_and_email", (q) =>
        q.eq("sessionId", target._id).eq("email", source.email)
      )
      .take(BATCH);
    if (
      duplicate.some((seat) => seat.state === "active" || seat.state === "held")
    ) {
      throw new ConvexError("Attendee already registered in destination");
    }
    await rejectOfferedSeat(ctx, target._id, source.email);
    const selection = destinationSelection(config, source, target.courseId);
    const [snapshot] = quote(
      selection.config,
      [
        {
          ...selection.attendee,
          answers: destinationAnswers(
            config,
            source.snapshot.attendee,
            args.answers
          ),
        },
      ],
      null,
      0
    );
    if (!snapshot) {
      throw new ConvexError("Unable to price transfer");
    }
    const credit = await retainedCredit(ctx, source);
    const difference = snapshot.total - credit;
    if (difference > 0 && args.choice === "refund") {
      throw new ConvexError(
        "Choose collect or keep for a higher-price transfer"
      );
    }
    if (difference < 0 && args.choice === "collect") {
      throw new ConvexError("Choose refund or keep for a lower-price transfer");
    }
    const adjustment = args.choice === "keep" ? 0 : difference;
    const total = Math.max(0, adjustment);
    const orderId = await ctx.db.insert("registrationOrders", {
      requestKey: args.requestKey,
      purchaser: sourceOrder.purchaser,
      purchaserName: sourceOrder.purchaserName,
      courseId: target.courseId,
      sessionId: target._id,
      title: target.title,
      status: "unpaid",
      seats: [
        {
          ...snapshot,
          lines: await adjustmentLines(ctx, snapshot, total, config.taxCode),
          total,
        },
      ],
      total,
      currency: "usd",
      expires: Date.now() + CHECKOUT_HOLD_MS,
      couponUses: 0,
      restoredUses: 0,
      refunded: 0,
      refundReserved: 0,
      ...billedTo,
    });
    const seatId = await ctx.db.insert("registrationSeats", {
      orderId,
      courseId: target.courseId,
      sessionId: target._id,
      email: source.email,
      name: source.name,
      state: "held",
      snapshot: {
        ...snapshot,
        total: args.choice === "keep" ? credit : snapshot.total,
      },
      outcomeDefinitions: config.outcomes,
      transferredFrom: source._id,
      excludedMaterialIds: selection.excludedMaterialIds,
    });
    await ctx.db.patch(target._id, { reserved: target.reserved + 1 });
    await ctx.db.patch(source._id, { state: "transferred" });
    await moveCharge(ctx, source._id, { orderId, seatId }, target);
    if (source.sessionId) {
      const old = await ctx.db.get(source.sessionId);
      if (old) {
        await ctx.db.patch(old._id, { reserved: old.reserved - 1 });
        await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
          sessionId: old._id,
        });
      }
    }
    // Preserve historical assignments, and reference matching already-delivered assets without consuming stock again.
    // A per-session code is tied to the old session's agency record, so the
    // new seat draws a fresh one from the target session's bank instead.
    const oldEntitlements = await ctx.db
      .query("registrationEntitlements")
      .withIndex("by_seatId", (q) => q.eq("seatId", source._id))
      .collect();
    await Promise.all(
      oldEntitlements
        .filter(
          (e) =>
            e.state === "ready" &&
            e.sessionId === undefined &&
            snapshot.materials.some((m) => m.materialId === e.materialId)
        )
        .map(({ _id, _creationTime, ...entitlement }) =>
          ctx.db.insert("registrationEntitlements", { ...entitlement, seatId })
        )
    );
    await Promise.all(
      oldEntitlements
        .filter((e) => e.state === "pending")
        .map((e) => ctx.db.patch(e._id, { state: "canceled" }))
    );
    await moveHolds(ctx, source._id, seatId);
    await queueTransferRefund(
      ctx,
      source,
      adjustment,
      args.requestKey,
      args.reason,
      actor.userId
    );
    if (total === 0) {
      const order = await ctx.db.get(orderId);
      if (order) {
        await settle(ctx, order, "transfer");
      }
    }
    await ctx.db.insert("registrationTransfers", {
      from: source._id,
      to: seatId,
      actor: actor.userId,
      reason: args.reason,
      adjustment,
      choice: args.choice,
      at: Date.now(),
    });
    await audit(
      ctx,
      actor.userId,
      "registration-transferred",
      source._id,
      `${target._id}: ${adjustment}; ${args.reason}`
    );
    return { orderId, seatId, adjustment };
  },
});

/** A seat an organization pays for moves with its balance line and costs the student nothing. */
function organizationTransfer(
  order: Doc<"registrationOrders">,
  choice: string
) {
  if (!order.billedTo) {
    return {};
  }
  if (choice !== "keep") {
    throw new ConvexError(
      `This registration is billed to ${order.billedTo}. Choose keep so their balance line moves to the new class.`
    );
  }
  return {
    billingCodeId: order.billingCodeId,
    organizationId: order.organizationId,
    billedTo: order.billedTo,
  };
}

/** Seats released before payment have no payment to carry to a new session. */
async function paidSourceOrder(ctx: QueryCtx, seat: Doc<"registrationSeats">) {
  const order = await ctx.db.get(seat.orderId);
  if (!order) {
    throw new ConvexError("Original order missing");
  }
  if (order.status === "unpaid" || order.status === "hold") {
    throw new ConvexError(UNPAID_SOURCE);
  }
  return order;
}

async function previousTransfer(
  ctx: QueryCtx,
  seatId: Id<"registrationSeats">
) {
  const previous = await ctx.db
    .query("registrationTransfers")
    .withIndex("by_from", (q) => q.eq("from", seatId))
    .first();
  if (previous) {
    const destination = await ctx.db.get(previous.to);
    if (!destination) {
      throw new ConvexError("Transfer requires reconciliation");
    }
    return {
      orderId: destination.orderId,
      seatId: destination._id,
      adjustment: previous.adjustment,
    };
  }
  return null;
}

function destinationAnswers(
  config: Settings,
  attendee: Attendee,
  supplied?: Attendee["answers"]
) {
  return (supplied ?? attendee.answers).filter((a) =>
    config.questions.some((q) => q.id === a.id)
  );
}

async function adjustmentLines(
  ctx: QueryCtx,
  snapshot: Doc<"registrationSeats">["snapshot"],
  total: number,
  tuitionTax?: string
) {
  let remaining = total;
  return await Promise.all(
    snapshot.lines.map(async (line, index) => {
      const cents =
        index === snapshot.lines.length - 1
          ? remaining
          : Math.floor(
              (total * (line.cents - line.discount)) /
                Math.max(1, snapshot.total)
            );
      remaining -= cents;
      const material = line.materialId
        ? await ctx.db.get(line.materialId)
        : null;
      return {
        ...line,
        title: `Transfer adjustment: ${line.title}`,
        cents,
        discount: 0,
        taxCode: line.materialId ? material?.taxCode : tuitionTax,
      };
    })
  );
}

async function queueTransferRefund(
  ctx: MutationCtx,
  source: Doc<"registrationSeats">,
  adjustment: number,
  requestKey: string,
  reason: string,
  actorId: Id<"users">
) {
  if (adjustment >= 0) {
    return;
  }
  await refundLineage(ctx, source, -adjustment, requestKey, reason, actorId, 0);
}

async function refundLineage(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats">,
  amount: number,
  requestKey: string,
  reason: string,
  actor: Id<"users">,
  depth: number
): Promise<void> {
  if (depth >= 100) {
    throw new ConvexError("Transfer history requires reconciliation");
  }
  const order = await ctx.db.get(seat.orderId);
  const additions = await paidMaterialOrders(ctx, seat);
  const payments = order ? [order, ...additions] : additions;
  const remaining = await payments.reduce(async (prior, payment) => {
    const available = await prior;
    if (
      !(available && payment.paymentIntent) ||
      payment.source === "invoice-extra-payment"
    ) {
      return available;
    }
    return await refundPayment(
      ctx,
      payment,
      seat.email,
      available,
      requestKey,
      reason,
      actor
    );
  }, Promise.resolve(amount));
  if (remaining === 0) {
    return;
  }
  const previous = seat.transferredFrom
    ? await ctx.db.get(seat.transferredFrom)
    : null;
  if (!previous) {
    throw new ConvexError(
      "Original payments cannot support this refund; choose keep or reconcile first"
    );
  }
  await refundLineage(
    ctx,
    previous,
    remaining,
    requestKey,
    reason,
    actor,
    depth + 1
  );
}

async function refundPayment(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  email: string,
  available: number,
  requestKey: string,
  reason: string,
  actor: Id<"users">
) {
  const history = await ctx.db
    .query("registrationRefunds")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .collect();
  const spent = history
    .filter((r) => r.state !== "failed")
    .reduce(
      (sum, r) =>
        sum +
        (r.allocations ?? [])
          .filter((a) => a.email === email)
          .reduce((n, a) => n + a.cents, 0),
      0
    );
  const purchased = order.seats.filter((s) => s.attendee.email === email);
  const balance = purchased.reduce((sum, s) => sum + s.total, 0) - spent;
  const cents = Math.max(
    0,
    Math.min(
      available,
      balance,
      order.total - order.refunded - order.refundReserved,
      cardRefundable(order)
    )
  );
  if (cents > 0) {
    await ctx.db.patch(order._id, {
      refundReserved: order.refundReserved + cents,
    });
    await ctx.db.insert("registrationRefunds", {
      orderId: order._id,
      key: `transfer:${requestKey}:${order._id}`,
      cents,
      allocations: await allocateRefund(
        ctx,
        { ...order, seats: purchased, tax: 0 },
        cents
      ),
      reason,
      actor,
      state: "pending",
    });
    return available - cents;
  }
  return available;
}

export const preview = query({
  args: {
    seatId: v.id("registrationSeats"),
    sessionId: v.id("registrationSessions"),
  },
  returns: v.object({
    original: v.number(),
    destination: v.number(),
    difference: v.number(),
    blocked: v.optional(v.string()),
  }),
  handler: async (ctx, args) => {
    await staff(ctx);
    const seat = await ctx.db.get(args.seatId);
    const target = await ctx.db.get(args.sessionId);
    if (!(seat && target)) {
      throw new ConvexError("Registration or session missing");
    }
    const { config } = await offering(ctx, target.courseId, target._id);
    const selection = destinationSelection(config, seat, target.courseId);
    const [priced] = quote(
      { ...selection.config, questions: [] },
      [{ ...selection.attendee, answers: [] }],
      null,
      0
    );
    if (!priced) {
      throw new ConvexError("Unable to price transfer");
    }
    const sourceOrder = await ctx.db.get(seat.orderId);
    if (sourceOrder?.status === "unpaid" || sourceOrder?.status === "hold") {
      return {
        original: 0,
        destination: priced.total,
        difference: 0,
        blocked: UNPAID_SOURCE,
      };
    }
    let credit: number;
    try {
      credit = await retainedCredit(ctx, seat);
    } catch (error) {
      if (error instanceof ConvexError && error.data === PENDING_REFUND) {
        return {
          original: 0,
          destination: priced.total,
          difference: 0,
          blocked: PENDING_REFUND,
        };
      }
      throw error;
    }
    return {
      original: credit,
      destination: priced.total,
      difference: priced.total - credit,
    };
  },
});

async function rejectOfferedSeat(
  ctx: MutationCtx,
  sessionId: Id<"registrationSessions">,
  email: string
) {
  const offer = await ctx.db
    .query("registrationWaitlist")
    .withIndex("by_sessionId_and_email_and_state", (q) =>
      q.eq("sessionId", sessionId).eq("email", email).eq("state", "offered")
    )
    .first();
  if (offer?.state === "offered") {
    throw new ConvexError(
      "Decline the attendee’s waitlist offer before transferring into this session"
    );
  }
}
