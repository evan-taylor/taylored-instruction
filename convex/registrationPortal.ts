import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { calendar } from "../shared/registration/schedule";
import type { Doc } from "./_generated/dataModel";
import { type MutationCtx, mutation, query } from "./_generated/server";
import {
  certificateStatus,
  certificateStatusValidator,
} from "./registrationCertificates";
import { activeSeatMaterials, portalEmail } from "./registrationHelpers";

export const portalMaterial = v.object({
  id: v.id("registrationEntitlements"),
  materialId: v.id("registrationMaterials"),
  title: v.string(),
  state: v.string(),
  kind: v.optional(v.string()),
  instructions: v.optional(v.string()),
  /** Staff paste this link by hand after enrolling the student with them. */
  manualProvider: v.optional(v.string()),
});

export const certificate = query({
  args: { seatId: v.id("registrationSeats") },
  returns: v.union(certificateStatusValidator, v.null()),
  handler: async (ctx, { seatId }) => {
    const identity = await portalEmail(ctx);
    const seat = await ctx.db.get(seatId);
    if (seat?.email !== identity || !seat.sessionId) {
      return null;
    }
    const [session, course] = await Promise.all([
      ctx.db.get(seat.sessionId),
      ctx.db.get(seat.courseId),
    ]);
    if (!session || session.state === "canceled") {
      return null;
    }
    return (
      (await certificateStatus(
        ctx,
        seat,
        session.overrides.outcomes ?? course?.settings.outcomes
      )) ?? null
    );
  },
});

export function materialView(e: Doc<"registrationEntitlements">) {
  return {
    id: e._id,
    materialId: e.materialId,
    title: e.title,
    state: e.state,
    kind: e.kind,
    instructions: e.instructions,
    manualProvider: e.manualProvider,
  };
}

/** Joining links and instructions stay hidden until the seat is paid and active. */
export function seatMeetings(
  seat: Doc<"registrationSeats">,
  session: Doc<"registrationSessions"> | null
) {
  const paid = Boolean(seat.settledAt) && seat.state === "active";
  return (session?.meetings ?? []).map(
    ({ id, start, end, location, onlineUrl, instructions }) => ({
      id,
      start,
      end,
      location,
      onlineUrl: paid ? onlineUrl : undefined,
      instructions: paid ? instructions : "",
    })
  );
}

/** Resolves a ready material for a paid seat and records the open. */
export async function openEntitlement(
  ctx: MutationCtx,
  entitlement: Doc<"registrationEntitlements">,
  seat: Doc<"registrationSeats">
) {
  if (
    entitlement.state !== "ready" ||
    entitlement.seatId !== seat._id ||
    !seat.settledAt
  ) {
    throw new ConvexError("Material access denied");
  }
  const url = entitlement.storageId
    ? await ctx.storage.getUrl(entitlement.storageId)
    : (entitlement.url ?? null);
  if (url) {
    const now = Date.now();
    await ctx.db.patch(entitlement._id, {
      firstAccessedAt: entitlement.firstAccessedAt ?? now,
      lastAccessedAt: now,
      accessCount: (entitlement.accessCount ?? 0) + 1,
    });
  }
  return url;
}

export const portalMeeting = v.object({
  id: v.string(),
  start: v.number(),
  end: v.number(),
  location: v.string(),
  onlineUrl: v.optional(v.string()),
  instructions: v.string(),
});

const portalSeat = v.object({
  id: v.id("registrationSeats"),
  name: v.string(),
  state: v.string(),
  title: v.string(),
  billedTo: v.optional(v.string()),
  sessionId: v.optional(v.id("registrationSessions")),
  timeZone: v.optional(v.string()),
  certificate: v.optional(certificateStatusValidator),
  materials: v.array(portalMaterial),
  meetings: v.array(portalMeeting),
});
export const registrations = query({
  args: {
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(portalSeat),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    const identity = await portalEmail(ctx);
    const result = await ctx.db
      .query("registrationSeats")
      .withIndex("by_email", (q) => q.eq("email", identity))
      .paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (seat) => {
        const session = seat.sessionId
          ? await ctx.db.get(seat.sessionId)
          : null;
        const [course, order] = await Promise.all([
          ctx.db.get(seat.courseId),
          ctx.db.get(seat.orderId),
        ]);
        const entitlements = seat.settledAt
          ? await activeSeatMaterials(ctx, seat._id)
          : [];
        return {
          id: seat._id,
          name: seat.name,
          state: session?.state === "canceled" ? "canceled" : seat.state,
          timeZone: session?.timeZone,
          title: session?.title ?? course?.title ?? "Course",
          ...(order?.billedTo ? { billedTo: order.billedTo } : {}),
          sessionId: session?._id,
          certificate:
            session && session.state !== "canceled"
              ? await certificateStatus(
                  ctx,
                  seat,
                  session.overrides.outcomes ?? course?.settings.outcomes
                )
              : undefined,
          materials: entitlements.map(materialView),
          meetings: seatMeetings(seat, session),
        };
      })
    );
    return { ...result, page };
  },
});
export const orders = query({
  args: {
    paginationOpts: paginationOptsValidator,
  },
  returns: v.object({
    page: v.array(
      v.object({
        id: v.id("registrationOrders"),
        title: v.string(),
        status: v.string(),
        total: v.number(),
        tax: v.optional(v.number()),
        refunded: v.number(),
        credit: v.optional(v.number()),
        billedTo: v.optional(v.string()),
        attendees: v.array(v.object({ name: v.string(), email: v.string() })),
      })
    ),
    continueCursor: v.string(),
    isDone: v.boolean(),
    splitCursor: v.optional(v.union(v.string(), v.null())),
    pageStatus: v.optional(
      v.union(
        v.literal("SplitRecommended"),
        v.literal("SplitRequired"),
        v.null()
      )
    ),
  }),
  handler: async (ctx, args) => {
    const identity = await portalEmail(ctx);
    const result = await ctx.db
      .query("registrationOrders")
      .withIndex("by_purchaser", (q) => q.eq("purchaser", identity))
      .paginate(args.paginationOpts);
    return {
      ...result,
      page: result.page.map((order) => ({
        id: order._id,
        title: order.title,
        status: order.status,
        total: order.total,
        tax: order.tax,
        refunded: order.refunded,
        ...(order.credit?.applied ? { credit: order.credit.applied } : {}),
        ...(order.billedTo ? { billedTo: order.billedTo } : {}),
        attendees: order.seats.map((s) => ({
          name: s.attendee.name,
          email: s.attendee.email,
        })),
      })),
    };
  },
});
export const materialUrl = query({
  args: { id: v.id("registrationEntitlements") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const identity = await portalEmail(ctx);
    const entitlement = await ctx.db.get(args.id);
    const seat = entitlement ? await ctx.db.get(entitlement.seatId) : null;
    if (
      !entitlement ||
      entitlement.state === "canceled" ||
      seat?.email !== identity ||
      !seat.settledAt
    ) {
      throw new ConvexError("Material access denied");
    }
    return entitlement.storageId
      ? await ctx.storage.getUrl(entitlement.storageId)
      : (entitlement.url ?? null);
  },
});
export const accessMaterial = mutation({
  args: { id: v.id("registrationEntitlements") },
  returns: v.union(v.string(), v.null()),
  handler: async (ctx, args) => {
    const identity = await portalEmail(ctx);
    const entitlement = await ctx.db.get(args.id);
    const seat = entitlement ? await ctx.db.get(entitlement.seatId) : null;
    if (!(entitlement && seat?.email === identity)) {
      throw new ConvexError("Material access denied");
    }
    return await openEntitlement(ctx, entitlement, seat);
  },
});
export const calendarFile = query({
  args: { seatId: v.id("registrationSeats") },
  returns: v.string(),
  handler: async (ctx, args) => {
    const identity = await portalEmail(ctx);
    const seat = await ctx.db.get(args.seatId);
    if (!seat || seat.email !== identity || !seat.sessionId) {
      throw new ConvexError("Calendar access denied");
    }
    const session = await ctx.db.get(seat.sessionId);
    if (!session) {
      throw new ConvexError("Session not found");
    }
    return calendar(session, Date.now());
  },
});
export const status = query({
  args: { orderId: v.id("registrationOrders"), requestKey: v.string() },
  returns: v.union(
    v.object({
      status: v.string(),
      total: v.number(),
      tax: v.optional(v.number()),
      credit: v.optional(v.number()),
      billedTo: v.optional(v.string()),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    return order?.requestKey === args.requestKey
      ? {
          status: order.status,
          total: order.total,
          tax: order.tax,
          ...(order.credit?.applied ? { credit: order.credit.applied } : {}),
          ...(order.billedTo ? { billedTo: order.billedTo } : {}),
        }
      : null;
  },
});
export const review = query({
  args: { orderId: v.id("registrationOrders"), requestKey: v.string() },
  returns: v.union(
    v.object({
      seats: v.array(
        v.object({
          name: v.string(),
          email: v.string(),
          total: v.number(),
          lines: v.array(
            v.object({
              id: v.string(),
              title: v.string(),
              cents: v.number(),
              discount: v.number(),
            })
          ),
        })
      ),
      total: v.number(),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (order?.requestKey !== args.requestKey) {
      return null;
    }
    return {
      total: order.total,
      seats: order.seats.map((seat) => ({
        name: seat.attendee.name,
        email: seat.attendee.email,
        total: seat.total,
        lines: seat.lines.map(({ id, title, cents, discount }) => ({
          id,
          title,
          cents,
          discount,
        })),
      })),
    };
  },
});

export const materials = query({
  args: {
    seatId: v.id("registrationSeats"),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(portalMaterial),
  handler: async (ctx, args) => {
    const identity = await portalEmail(ctx);
    const seat = await ctx.db.get(args.seatId);
    if (seat?.email !== identity || !seat.settledAt) {
      throw new ConvexError("Material access denied");
    }
    const result = await ctx.db
      .query("registrationEntitlements")
      .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
      .paginate(args.paginationOpts);
    return {
      ...result,
      page: result.page.map(materialView),
    };
  },
});
