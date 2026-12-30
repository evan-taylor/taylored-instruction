import { v } from "convex/values";
import { BATCH, HOLD_MS } from "../shared/registration/domain";
import { HANDOFF_TOKEN, HANDOFF_TTL_MS } from "../shared/registration/handoff";
import type { Id } from "./_generated/dataModel";
import { type MutationCtx, mutation } from "./_generated/server";
import { activeSeatMaterials, hash, rate } from "./registrationHelpers";
import {
  materialView,
  openEntitlement,
  portalMaterial,
  portalMeeting,
  seatMeetings,
} from "./registrationPortal";

/** A hand-off can only be issued this soon after the guest reserved. */
const ISSUE_WINDOW_MS = HOLD_MS;
const ISSUE_LIMIT = 5;
const OPEN_LIMIT = 60;

/**
 * Staff bookings and payment-request links carry the request key in email,
 * so only an order a guest placed at checkout can be opened by hand-off.
 */
async function reservedByGuest(
  ctx: MutationCtx,
  orderId: Id<"registrationOrders">
) {
  const activity = await ctx.db
    .query("registrationActivity")
    .withIndex("by_entity", (q) => q.eq("entity", orderId))
    .take(BATCH);
  return activity.some(
    (row) => row.action === "reserved" && row.actor === "guest"
  );
}

async function findHandoff(
  ctx: MutationCtx,
  orderId: Id<"registrationOrders">,
  token: string
) {
  if (!HANDOFF_TOKEN.test(token)) {
    return null;
  }
  const tokenHash = await hash(token);
  const row = await ctx.db
    .query("registrationHandoffs")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .unique();
  return row?.orderId === orderId ? row : null;
}

async function liveHandoff(
  ctx: MutationCtx,
  orderId: Id<"registrationOrders">,
  token: string
) {
  const row = await findHandoff(ctx, orderId, token);
  return row && row.revokedAt === undefined && row.expiresAt > Date.now()
    ? row
    : null;
}

/**
 * Called by the Next.js server right after a guest reserves, with a token it
 * generated for an HttpOnly cookie. Rejections return null instead of
 * throwing so the rate-limit count survives.
 */
export const issue = mutation({
  args: {
    orderId: v.id("registrationOrders"),
    requestKey: v.string(),
    token: v.string(),
  },
  returns: v.union(v.object({ expiresAt: v.number() }), v.null()),
  handler: async (ctx, args) => {
    await rate(ctx, `handoff-issue:${args.orderId}`, ISSUE_LIMIT);
    const order = await ctx.db.get(args.orderId);
    const now = Date.now();
    if (
      !(order && HANDOFF_TOKEN.test(args.token)) ||
      args.requestKey.length < 24 ||
      order.requestKey !== args.requestKey ||
      !["hold", "settled"].includes(order.status) ||
      order._creationTime + ISSUE_WINDOW_MS <= now ||
      !(await reservedByGuest(ctx, order._id))
    ) {
      return null;
    }
    const earlier = await ctx.db
      .query("registrationHandoffs")
      .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
      .take(BATCH);
    if (earlier.some((row) => row.forgottenAt !== undefined)) {
      return null;
    }
    await Promise.all(
      earlier
        .filter((row) => row.revokedAt === undefined)
        .map((row) => ctx.db.patch(row._id, { revokedAt: now }))
    );
    const expiresAt = now + HANDOFF_TTL_MS;
    await ctx.db.insert("registrationHandoffs", {
      orderId: order._id,
      tokenHash: await hash(args.token),
      expiresAt,
      uses: 0,
    });
    return { expiresAt };
  },
});

const handoffSeat = v.object({
  id: v.id("registrationSeats"),
  name: v.string(),
  email: v.string(),
  state: v.string(),
  title: v.string(),
  timeZone: v.optional(v.string()),
  materials: v.array(portalMaterial),
  meetings: v.array(portalMeeting),
});

/**
 * The one order a hand-off opens: its attendees, class details, and
 * materials. Nothing account-wide is reachable from here.
 */
export const open = mutation({
  args: { orderId: v.id("registrationOrders"), token: v.string() },
  returns: v.union(
    v.object({
      id: v.id("registrationOrders"),
      title: v.string(),
      status: v.string(),
      total: v.number(),
      tax: v.optional(v.number()),
      refunded: v.number(),
      credit: v.optional(v.number()),
      billedTo: v.optional(v.string()),
      expiresAt: v.number(),
      seats: v.array(handoffSeat),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    await rate(ctx, `handoff-open:${args.orderId}`, OPEN_LIMIT);
    const handoff = await liveHandoff(ctx, args.orderId, args.token);
    const order = handoff ? await ctx.db.get(handoff.orderId) : null;
    if (!(handoff && order)) {
      return null;
    }
    const now = Date.now();
    await ctx.db.patch(handoff._id, {
      firstUsedAt: handoff.firstUsedAt ?? now,
      lastUsedAt: now,
      uses: handoff.uses + 1,
    });
    const seats = await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
      .take(BATCH);
    return {
      id: order._id,
      title: order.title,
      status: order.status,
      total: order.total,
      tax: order.tax,
      refunded: order.refunded,
      ...(order.credit?.applied ? { credit: order.credit.applied } : {}),
      ...(order.billedTo ? { billedTo: order.billedTo } : {}),
      expiresAt: handoff.expiresAt,
      seats: await Promise.all(
        seats.map(async (seat) => {
          const [session, course] = await Promise.all([
            seat.sessionId ? ctx.db.get(seat.sessionId) : null,
            ctx.db.get(seat.courseId),
          ]);
          const materials = seat.settledAt
            ? await activeSeatMaterials(ctx, seat._id)
            : [];
          return {
            id: seat._id,
            name: seat.name,
            email: seat.email,
            state: session?.state === "canceled" ? "canceled" : seat.state,
            title: session?.title ?? course?.title ?? order.title,
            timeZone: session?.timeZone,
            materials: materials.map(materialView),
            meetings: seatMeetings(seat, session),
          };
        })
      ),
    };
  },
});

/** Opens a material on a seat of the hand-off's order. */
export const accessMaterial = mutation({
  args: {
    orderId: v.id("registrationOrders"),
    token: v.string(),
    id: v.id("registrationEntitlements"),
  },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    await rate(ctx, `handoff-open:${args.orderId}`, OPEN_LIMIT);
    const handoff = await liveHandoff(ctx, args.orderId, args.token);
    const entitlement = handoff ? await ctx.db.get(args.id) : null;
    const seat = entitlement ? await ctx.db.get(entitlement.seatId) : null;
    if (!(handoff && entitlement && seat) || seat.orderId !== handoff.orderId) {
      return null;
    }
    return await openEntitlement(ctx, entitlement, seat);
  },
});

/**
 * "Forget this order on this device" ends the hand-off early and for good:
 * the checkout's request key can't open the order again. A token that was
 * already replaced still counts, and its replacement ends with it. A tab
 * whose cookie moved on to a newer order proves itself with the request key.
 */
export const revoke = mutation({
  args: {
    orderId: v.id("registrationOrders"),
    token: v.optional(v.string()),
    requestKey: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    const allowed =
      (args.token && (await findHandoff(ctx, args.orderId, args.token))) ||
      (args.requestKey && order?.requestKey === args.requestKey);
    if (!allowed) {
      return null;
    }
    const now = Date.now();
    const rows = await ctx.db
      .query("registrationHandoffs")
      .withIndex("by_orderId", (q) => q.eq("orderId", args.orderId))
      .take(BATCH);
    await Promise.all(
      rows.map((row) =>
        ctx.db.patch(row._id, {
          revokedAt: row.revokedAt ?? now,
          forgottenAt: row.forgottenAt ?? now,
        })
      )
    );
    return null;
  },
});
