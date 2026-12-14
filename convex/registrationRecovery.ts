import { ConvexError, v } from "convex/values";
import { BATCH, effective, email } from "../shared/registration/domain";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./_generated/server";
import { unsubscribed } from "./emailPreferences";
import { audit, enqueue, rate, staff } from "./registrationHelpers";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
/** A class this close to starting gets no reminder. */
const MIN_LEAD_MS = DAY_MS;
/** At most one of these emails per address in this window. */
const ADDRESS_GAP_MS = 7 * DAY_MS;
const STATS_WINDOW_MS = 90 * DAY_MS;
const STATS_LIMIT = 500;
const MAX_DELAY_HOURS = 168;
const WHITESPACE = /\s+/u;

export const RECOVERY_DEFAULTS = { enabled: true, delayHours: 24 };

export async function recoverySettings(ctx: QueryCtx) {
  const row = await ctx.db.query("registrationRecoverySettings").first();
  return {
    enabled: row?.enabled ?? RECOVERY_DEFAULTS.enabled,
    delayHours: row?.delayHours ?? RECOVERY_DEFAULTS.delayHours,
  };
}

/** This address's seats in the course, however many other seats it has. */
function courseSeats(
  ctx: QueryCtx,
  address: string,
  courseId: Id<"registrationCourses">
) {
  return ctx.db
    .query("registrationSeats")
    .withIndex("by_email", (q) => q.eq("email", address))
    .filter((q) => q.eq(q.field("courseId"), courseId))
    .take(BATCH);
}

/** Orders this address bought for the course, however many others it has. */
function courseOrders(
  ctx: QueryCtx,
  address: string,
  courseId: Id<"registrationCourses">
) {
  return ctx.db
    .query("registrationOrders")
    .withIndex("by_purchaser", (q) => q.eq("purchaser", address))
    .filter((q) => q.eq(q.field("courseId"), courseId))
    .take(BATCH);
}

/**
 * Whether this address has a registration in any session of the course:
 * an active or held seat, a seat that was ever activated (paid, or released
 * by staff before payment), or an order it bought that is paid or still
 * waiting on payment.
 */
export async function registeredForCourse(
  ctx: QueryCtx,
  address: string,
  courseId: Id<"registrationCourses">
) {
  const seats = await courseSeats(ctx, address, courseId);
  if (
    seats.some(
      (seat) =>
        seat.settledAt !== undefined ||
        seat.state === "active" ||
        seat.state === "held"
    )
  ) {
    return true;
  }
  const orders = await courseOrders(ctx, address, courseId);
  return orders.some(
    (order) =>
      order.settledAt !== undefined ||
      order.status === "hold" ||
      order.status === "unpaid"
  );
}

/**
 * Whether money arrived for this address's place in the course at or after
 * `since`: an order it bought, or the order behind one of its seats, was
 * paid then. Staff releasing access before payment does not count.
 */
async function paidForCourseSince(
  ctx: QueryCtx,
  address: string,
  courseId: Id<"registrationCourses">,
  since: number
) {
  const paid = (order: Doc<"registrationOrders"> | null) =>
    order?.settledAt !== undefined && order.settledAt >= since;
  const orders = await courseOrders(ctx, address, courseId);
  if (orders.some(paid)) {
    return true;
  }
  const seats = await courseSeats(ctx, address, courseId);
  const seatOrders = await Promise.all(
    [...new Set(seats.map((seat) => seat.orderId))].map((id) => ctx.db.get(id))
  );
  return seatOrders.some(paid);
}

async function offering(ctx: QueryCtx, sessionId: Id<"registrationSessions">) {
  const session = await ctx.db.get(sessionId);
  const course = session ? await ctx.db.get(session.courseId) : null;
  if (!(session && course) || course.delivery !== "scheduled") {
    return null;
  }
  const cutoff =
    session.firstStart -
    effective(course.settings, session.overrides).cutoffMinutes * 60_000;
  return { session, course, cutoff };
}

function takingRegistrations(
  {
    session,
    course,
    cutoff,
  }: NonNullable<Awaited<ReturnType<typeof offering>>>,
  now: number
) {
  return (
    course.publication === "published" &&
    course.enrollmentOpen &&
    session.publication === "published" &&
    session.visibility !== "admin" &&
    session.state === "open" &&
    now < cutoff
  );
}

/**
 * Why this follow-up must not go out now, or null when it may. The mailer
 * asks again just before sending, when the address's own send already
 * counts toward the weekly limit, so it skips that check.
 */
export async function recoverySkipReason(
  ctx: QueryCtx,
  row: Doc<"registrationRecoveries">,
  now: number,
  sending = false
) {
  if (!(await recoverySettings(ctx)).enabled) {
    return "turned off";
  }
  const found = await offering(ctx, row.sessionId);
  if (!found) {
    return "class removed";
  }
  const { session } = found;
  if (session.state === "canceled") {
    return "class canceled";
  }
  if (!takingRegistrations(found, now)) {
    return "registration closed";
  }
  if (session.firstStart - now < MIN_LEAD_MS) {
    return "class starts within 24 hours";
  }
  if (session.reserved >= session.capacity) {
    return "class full";
  }
  if (await registeredForCourse(ctx, row.email, session.courseId)) {
    return "registered";
  }
  const waitlisted = await ctx.db
    .query("registrationWaitlist")
    .withIndex("by_sessionId_and_email", (q) =>
      q.eq("sessionId", session._id).eq("email", row.email)
    )
    .first();
  if (waitlisted) {
    return "joined the waitlist";
  }
  if (await unsubscribed(ctx, row.email)) {
    return "unsubscribed";
  }
  if (!sending) {
    const recent = await ctx.db
      .query("registrationRecoveries")
      .withIndex("by_email_and_sentAt", (q) =>
        q.eq("email", row.email).gte("sentAt", now - ADDRESS_GAP_MS)
      )
      .first();
    if (recent) {
      return "emailed in the last 7 days";
    }
  }
  return null;
}

/**
 * Remembers that this address started registering for a public class, once
 * per session. Staff bookings and self-paced courses never get here.
 */
export async function noteRegistrationStart(
  ctx: MutationCtx,
  sessionId: Id<"registrationSessions">,
  address: string,
  name?: string
) {
  const firstName =
    name?.trim().split(WHITESPACE)[0]?.slice(0, 60) || undefined;
  const existing = await ctx.db
    .query("registrationRecoveries")
    .withIndex("by_email_and_sessionId", (q) =>
      q.eq("email", address).eq("sessionId", sessionId)
    )
    .unique();
  if (existing) {
    if (firstName && existing.state === "pending" && !existing.firstName) {
      await ctx.db.patch(existing._id, { firstName });
    }
    return;
  }
  const found = await offering(ctx, sessionId);
  if (!(found && takingRegistrations(found, Date.now()))) {
    return;
  }
  const { delayHours } = await recoverySettings(ctx);
  await ctx.db.insert("registrationRecoveries", {
    email: address,
    sessionId,
    courseId: found.course._id,
    firstName,
    due: Date.now() + delayHours * HOUR_MS,
    state: "pending",
  });
}

/** A public checkout counts as a start too, in case the form's blur never fired. */
export async function noteCheckoutStart(
  ctx: MutationCtx,
  checkout: {
    staffBooking: boolean;
    sessionId?: Id<"registrationSessions">;
    address: string;
    name: string;
  }
) {
  if (checkout.sessionId && !checkout.staffBooking) {
    await noteRegistrationStart(
      ctx,
      checkout.sessionId,
      checkout.address,
      checkout.name
    );
  }
}

/** The registration form calls this once the purchaser's email is filled in. */
export const started = mutation({
  args: {
    sessionId: v.id("registrationSessions"),
    email: v.string(),
    firstName: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    let address: string;
    try {
      address = email(args.email);
    } catch {
      return null;
    }
    await rate(ctx, `recovery:${address}`);
    await noteRegistrationStart(ctx, args.sessionId, address, args.firstName);
    return null;
  },
});

async function followUp(ctx: MutationCtx, row: Doc<"registrationRecoveries">) {
  const now = Date.now();
  const reason = await recoverySkipReason(ctx, row, now);
  if (reason) {
    await ctx.db.patch(row._id, { state: "skipped", reason });
    return;
  }
  const session = await ctx.db.get(row.sessionId);
  if (!session) {
    return;
  }
  await ctx.db.patch(row._id, { state: "sent", sentAt: now });
  await enqueue(ctx, {
    key: `recovery:${row._id}`,
    kind: "email",
    recipient: row.email,
    subject: `Finish registering for ${session.title}`,
    body: `You started registering for ${session.title} but didn’t finish. Seats are still available.`,
    link: { label: "Finish registering", url: `/s/${session.code}` },
    due: now,
    sessionId: session._id,
  });
}

/** Cron: sends each due follow-up or records why it was skipped. */
export const sweep = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const due = await ctx.db
      .query("registrationRecoveries")
      .withIndex("by_state_and_due", (q) =>
        q.eq("state", "pending").lte("due", Date.now())
      )
      .take(BATCH);
    // One at a time, so two rows for the same address respect the weekly limit.
    await due.reduce(async (prior, row) => {
      await prior;
      await followUp(ctx, row);
    }, Promise.resolve());
    if (due.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.registrationRecovery.sweep, {});
    }
    return null;
  },
});

export const overview = query({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
    delayHours: v.number(),
    windowDays: v.number(),
    sent: v.number(),
    converted: v.number(),
    /** The count stopped at the scan limit; the real number is higher. */
    capped: v.boolean(),
  }),
  handler: async (ctx) => {
    await staff(ctx);
    const settings = await recoverySettings(ctx);
    const sent = await ctx.db
      .query("registrationRecoveries")
      .withIndex("by_state_and_sentAt", (q) =>
        q.eq("state", "sent").gte("sentAt", Date.now() - STATS_WINDOW_MS)
      )
      .take(STATS_LIMIT);
    const converted = await Promise.all(
      sent.map((row) =>
        paidForCourseSince(ctx, row.email, row.courseId, row.sentAt ?? 0)
      )
    );
    return {
      ...settings,
      windowDays: STATS_WINDOW_MS / DAY_MS,
      sent: sent.length,
      converted: converted.filter(Boolean).length,
      capped: sent.length === STATS_LIMIT,
    };
  },
});

export const saveSettings = mutation({
  args: { enabled: v.boolean(), delayHours: v.number() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    if (
      !Number.isInteger(args.delayHours) ||
      args.delayHours < 1 ||
      args.delayHours > MAX_DELAY_HOURS
    ) {
      throw new ConvexError(
        `Send between 1 and ${MAX_DELAY_HOURS} hours after the email is entered`
      );
    }
    const row = await ctx.db.query("registrationRecoverySettings").first();
    const fields = {
      enabled: args.enabled,
      delayHours: args.delayHours,
      updatedAt: Date.now(),
      updatedBy: actor.userId,
    };
    if (row) {
      await ctx.db.patch(row._id, fields);
    } else {
      await ctx.db.insert("registrationRecoverySettings", fields);
    }
    await audit(
      ctx,
      actor.userId,
      "recovery-settings",
      "registrationRecoverySettings",
      `${args.enabled ? "On" : "Off"}, ${args.delayHours} hours after the email is entered`
    );
    return null;
  },
});
