import { ConvexError, v } from "convex/values";
import { BATCH, effective, email } from "../shared/registration/domain";
import { requireUsPhone } from "../shared/registration/phone";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, mutation, query } from "./_generated/server";
import { audit, enqueue, hash, rate, staff } from "./registrationHelpers";

/** Longest queue staff can reorder; a class waitlist never comes close. */
const QUEUE_LIMIT = 500;

/**
 * Waiting entries in offer order. Legacy rows without a position sort first,
 * in creation order, ahead of every numbered row.
 */
function waitingQueue(ctx: QueryCtx, sessionId: Id<"registrationSessions">) {
  return ctx.db
    .query("registrationWaitlist")
    .withIndex("by_sessionId_and_state_and_position", (q) =>
      q.eq("sessionId", sessionId).eq("state", "waiting")
    );
}

/** Whether the session can offer seats now, and when offers must end. */
async function offerRules(ctx: QueryCtx, session: Doc<"registrationSessions">) {
  const course = await ctx.db.get(session.courseId);
  if (!course) {
    return null;
  }
  const cutoff =
    session.firstStart -
    effective(course.settings, session.overrides).cutoffMinutes * 60_000;
  const open =
    course.enrollmentOpen &&
    course.publication === "published" &&
    session.publication === "published" &&
    session.visibility !== "admin" &&
    session.state === "open" &&
    cutoff > Date.now();
  return { open, cutoff };
}

export async function registered(
  ctx: QueryCtx,
  sessionId: Id<"registrationSessions">,
  address: string
) {
  const seat = await ctx.db
    .query("registrationSeats")
    .withIndex("by_sessionId_and_email", (q) =>
      q.eq("sessionId", sessionId).eq("email", address)
    )
    .filter((q) =>
      q.or(q.eq(q.field("state"), "active"), q.eq(q.field("state"), "held"))
    )
    .first();
  return seat !== null;
}

/** Holds a seat for one entry and emails the invitation. The caller counts the reservation. */
async function offerSeat(
  ctx: MutationCtx,
  session: Doc<"registrationSessions">,
  entry: Doc<"registrationWaitlist">,
  cutoff: number
) {
  const token = crypto.randomUUID() + crypto.randomUUID();
  const expires = Math.min(cutoff, Date.now() + session.offerMinutes * 60_000);
  const tokenHash = await hash(token);
  await ctx.db.patch(entry._id, { state: "offered", tokenHash, expires });
  await enqueue(ctx, {
    key: `offer:${entry._id}:${tokenHash.slice(0, 16)}`,
    kind: "email",
    recipient: entry.email,
    subject: `A seat is available: ${session.title}`,
    body: `A seat in ${session.title} is held for ${entry.name} until ${new Intl.DateTimeFormat("en-US", { timeZone: session.timeZone, weekday: "long", month: "long", day: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(expires)}.`,
    link: {
      label: "Register",
      url: `/s/${session.code}#invitation=${token}`,
    },
    due: Date.now(),
    sessionId: session._id,
  });
  await ctx.scheduler.runAt(expires, internal.registrationWaitlist.advance, {
    sessionId: session._id,
  });
}

/** Staff may waitlist someone whose phone number they don't have. */
async function isStaff(ctx: QueryCtx, sessionId: Id<"registrationSessions">) {
  try {
    await staff(ctx, sessionId);
    return true;
  } catch (error) {
    if (error instanceof ConvexError) {
      return false;
    }
    throw error;
  }
}

export const join = mutation({
  args: {
    sessionId: v.id("registrationSessions"),
    name: v.string(),
    email: v.string(),
    phone: v.optional(v.string()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const normalized = email(args.email);
    await rate(ctx, `waitlist:${normalized}`, 3);
    const session = await ctx.db.get(args.sessionId);
    const course = session ? await ctx.db.get(session.courseId) : null;
    if (
      !(session && course) ||
      session.visibility === "admin" ||
      session.publication !== "published" ||
      course.publication !== "published" ||
      !course.enrollmentOpen ||
      session.state !== "open" ||
      !args.name.trim() ||
      Date.now() >=
        session.firstStart -
          effective(course.settings, session.overrides).cutoffMinutes * 60_000
    ) {
      throw new ConvexError("Waitlist is closed");
    }
    const phone =
      args.phone?.trim() || !(await isStaff(ctx, session._id))
        ? requireUsPhone(args.phone)
        : undefined;
    const existing = await ctx.db
      .query("registrationWaitlist")
      .withIndex("by_sessionId_and_email", (q) =>
        q.eq("sessionId", session._id).eq("email", normalized)
      )
      .take(BATCH);
    if (
      existing.some((e) => e.state === "waiting" || e.state === "offered") ||
      (await registered(ctx, session._id, normalized))
    ) {
      return null;
    }
    const last = await waitingQueue(ctx, session._id).order("desc").first();
    const entryId = await ctx.db.insert("registrationWaitlist", {
      sessionId: session._id,
      name: args.name.trim(),
      email: normalized,
      phone,
      state: "waiting",
      position: (last?.position ?? 0) + 1,
    });
    await enqueue(ctx, {
      key: `waitlist:${entryId}`,
      kind: "email",
      recipient: normalized,
      subject: `You’re on the waitlist for ${session.title}`,
      body: `${args.name.trim()} joined the waitlist for ${session.title}. We’ll email if a seat opens.`,
      link: { label: "View class details", url: `/s/${session.code}` },
      due: Date.now(),
      sessionId: session._id,
    });
    await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
      sessionId: session._id,
    });
    return null;
  },
});
export const advance = internalMutation({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const session = await ctx.db.get(args.sessionId);
    const rules = session ? await offerRules(ctx, session) : null;
    if (!(session && rules)) {
      return null;
    }
    const { open, cutoff } = rules;
    const offerQuery = ctx.db
      .query("registrationWaitlist")
      .withIndex("by_sessionId_and_state_and_expires", (q) => {
        const offered = q.eq("sessionId", session._id).eq("state", "offered");
        return open ? offered.lte("expires", Date.now()) : offered;
      });
    const offers = await offerQuery.take(BATCH);
    let { reserved } = session;
    await Promise.all(
      offers.map((stale) => ctx.db.patch(stale._id, { state: "expired" }))
    );
    reserved -= offers.length;
    if (offers.length === BATCH) {
      await ctx.scheduler.runAfter(
        0,
        internal.registrationWaitlist.advance,
        args
      );
    }
    if (open) {
      const waiting = await waitingQueue(ctx, session._id).take(
        Math.max(1, Math.min(BATCH, session.capacity - reserved))
      );
      await waiting.reduce(async (prior, entry) => {
        await prior;
        if (reserved >= session.capacity) {
          return;
        }
        if (await registered(ctx, session._id, entry.email)) {
          await ctx.db.patch(entry._id, { state: "expired" });
          return;
        }
        await offerSeat(ctx, session, entry, cutoff);
        reserved += 1;
      }, Promise.resolve());
      if (waiting.length > 0 && reserved < session.capacity) {
        await ctx.scheduler.runAfter(
          0,
          internal.registrationWaitlist.advance,
          args
        );
      }
    }
    await ctx.db.patch(session._id, { reserved });
    return null;
  },
});
export const decline = mutation({
  args: { token: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const digest = await hash(args.token);
    const entry = await ctx.db
      .query("registrationWaitlist")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", digest))
      .unique();
    if (entry?.state !== "offered") {
      return null;
    }
    const session = await ctx.db.get(entry.sessionId);
    await ctx.db.patch(entry._id, { state: "declined" });
    if (session) {
      await ctx.db.patch(session._id, { reserved: session.reserved - 1 });
      await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
        sessionId: session._id,
      });
    }
    return null;
  },
});

/** Whether a waitlist invitation still holds a seat in this session for its link to claim. */
export const invitationOpen = query({
  args: { token: v.string(), sessionId: v.id("registrationSessions") },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const digest = await hash(args.token);
    const entry = await ctx.db
      .query("registrationWaitlist")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", digest))
      .unique();
    return (
      entry?.state === "offered" &&
      entry.sessionId === args.sessionId &&
      (entry.expires ?? 0) > Date.now()
    );
  },
});

const entryState = v.union(
  v.literal("waiting"),
  v.literal("offered"),
  v.literal("accepted"),
  v.literal("expired"),
  v.literal("declined")
);

/**
 * A session's waitlist for staff: offers out, then the queue in offer order,
 * then closed entries newest first. Instructors who can see the roster read
 * it; only administrators can change it.
 */
export const list = query({
  args: { sessionId: v.id("registrationSessions") },
  returns: v.object({
    canManage: v.boolean(),
    entries: v.array(
      v.object({
        _id: v.id("registrationWaitlist"),
        _creationTime: v.number(),
        name: v.string(),
        email: v.string(),
        phone: v.optional(v.string()),
        state: entryState,
        expires: v.optional(v.number()),
        /** Place in the queue, from 1; waiting entries only. */
        rank: v.optional(v.number()),
      })
    ),
  }),
  handler: async (ctx, args) => {
    const actor = await staff(ctx, args.sessionId);
    const byState = (state: Doc<"registrationWaitlist">["state"]) =>
      ctx.db
        .query("registrationWaitlist")
        .withIndex("by_sessionId_and_state", (q) =>
          q.eq("sessionId", args.sessionId).eq("state", state)
        )
        .order("desc")
        .take(QUEUE_LIMIT);
    const [waiting, offered, accepted, expired, declined] = await Promise.all([
      waitingQueue(ctx, args.sessionId).take(QUEUE_LIMIT),
      byState("offered"),
      byState("accepted"),
      byState("expired"),
      byState("declined"),
    ]);
    const closed = [...accepted, ...expired, ...declined].sort(
      (a, b) => b._creationTime - a._creationTime
    );
    const row = (entry: Doc<"registrationWaitlist">, rank?: number) => ({
      _id: entry._id,
      _creationTime: entry._creationTime,
      name: entry.name,
      email: entry.email,
      phone: entry.phone,
      state: entry.state,
      expires: entry.state === "waiting" ? undefined : entry.expires,
      rank,
    });
    return {
      canManage: actor.admin,
      entries: [
        ...offered.map((entry) => row(entry)),
        ...waiting.map((entry, index) => row(entry, index + 1)),
        ...closed.map((entry) => row(entry)),
      ],
    };
  },
});

async function managed(ctx: MutationCtx, entryId: Id<"registrationWaitlist">) {
  const entry = await ctx.db.get(entryId);
  if (!entry) {
    throw new ConvexError("Waitlist entry not found");
  }
  const actor = await staff(ctx, entry.sessionId);
  if (!actor.admin) {
    throw new ConvexError("Forbidden");
  }
  return { entry, actor };
}

/** Moves a waiting entry up, down, or to the front of the queue. */
export const move = mutation({
  args: {
    entryId: v.id("registrationWaitlist"),
    to: v.union(v.literal("up"), v.literal("down"), v.literal("top")),
  },
  returns: v.object({ rank: v.number() }),
  handler: async (ctx, args) => {
    const { entry, actor } = await managed(ctx, args.entryId);
    if (entry.state !== "waiting") {
      throw new ConvexError("Only waiting entries can be reordered");
    }
    const queue = await waitingQueue(ctx, entry.sessionId).take(
      QUEUE_LIMIT + 1
    );
    if (queue.length > QUEUE_LIMIT) {
      throw new ConvexError("This waitlist is too long to reorder");
    }
    const from = queue.findIndex((row) => row._id === entry._id);
    const targets = {
      up: Math.max(0, from - 1),
      down: Math.min(queue.length - 1, from + 1),
      top: 0,
    };
    const target = targets[args.to];
    const order = queue.filter((row) => row._id !== entry._id);
    order.splice(target, 0, entry);
    await Promise.all(
      order.map((row, index) =>
        row.position === index + 1
          ? null
          : ctx.db.patch(row._id, { position: index + 1 })
      )
    );
    await audit(
      ctx,
      actor.userId,
      "waitlist-moved",
      entry._id,
      `${entry.email} moved from #${from + 1} to #${target + 1}`
    );
    return { rank: target + 1 };
  },
});

/** Deletes an entry. Removing an open offer releases its held seat to the next person. */
export const remove = mutation({
  args: { entryId: v.id("registrationWaitlist") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const { entry, actor } = await managed(ctx, args.entryId);
    await ctx.db.delete(entry._id);
    if (entry.state === "offered") {
      const session = await ctx.db.get(entry.sessionId);
      if (session) {
        await ctx.db.patch(session._id, { reserved: session.reserved - 1 });
        await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
          sessionId: session._id,
        });
      }
    }
    await audit(
      ctx,
      actor.userId,
      "waitlist-removed",
      entry.sessionId,
      `${entry.email} removed while ${entry.state}`
    );
    return null;
  },
});

/**
 * Offers an open seat to one waiting or expired entry out of queue order.
 * It needs an unreserved seat, just as an automatic offer does.
 */
export const offer = mutation({
  args: { entryId: v.id("registrationWaitlist") },
  returns: v.object({ expires: v.number() }),
  handler: async (ctx, args) => {
    const { entry, actor } = await managed(ctx, args.entryId);
    if (entry.state !== "waiting" && entry.state !== "expired") {
      throw new ConvexError(
        "Only waiting or expired entries can be offered a seat"
      );
    }
    const session = await ctx.db.get(entry.sessionId);
    const rules = session ? await offerRules(ctx, session) : null;
    if (!(session && rules?.open)) {
      throw new ConvexError(
        "This session isn’t taking registrations, so no seat can be offered"
      );
    }
    if (session.reserved >= session.capacity) {
      throw new ConvexError(
        "No open seat to offer. Every seat is registered or held."
      );
    }
    if (await registered(ctx, session._id, entry.email)) {
      throw new ConvexError(
        "This person is already registered for the session"
      );
    }
    const others = await ctx.db
      .query("registrationWaitlist")
      .withIndex("by_sessionId_and_email", (q) =>
        q.eq("sessionId", session._id).eq("email", entry.email)
      )
      .take(BATCH);
    if (
      others.some(
        (other) =>
          other._id !== entry._id &&
          (other.state === "waiting" || other.state === "offered")
      )
    ) {
      throw new ConvexError(
        "This person has a newer waitlist entry for the session. Offer that one instead."
      );
    }
    await offerSeat(ctx, session, entry, rules.cutoff);
    await ctx.db.patch(session._id, { reserved: session.reserved + 1 });
    await audit(
      ctx,
      actor.userId,
      "waitlist-offered",
      entry._id,
      `Seat offered to ${entry.email} by staff`
    );
    const offered = await ctx.db.get(entry._id);
    return { expires: offered?.expires ?? rules.cutoff };
  },
});
