import { ConvexError, v } from "convex/values";
import { BATCH, safeUrl } from "../shared/registration/domain";
import type { Doc, Id } from "./_generated/dataModel";
import {
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from "./_generated/server";
import { audit, enqueue, staff } from "./registrationHelpers";

export const ONLINE_ACCESS_JOB = "online-access";
const HTTPS_LINK = /^https:\/\/\S+$/iu;

export const onlineAccessValidator = v.object({
  entitlementId: v.id("registrationEntitlements"),
  provider: v.string(),
  title: v.string(),
  state: v.union(v.literal("pending"), v.literal("ready")),
  url: v.optional(v.string()),
  notifiedAt: v.optional(v.number()),
});

function accessFor(entitlement: Doc<"registrationEntitlements">) {
  if (
    !entitlement.manualProvider ||
    (entitlement.state !== "pending" && entitlement.state !== "ready")
  ) {
    return null;
  }
  return {
    entitlementId: entitlement._id,
    provider: entitlement.manualProvider,
    title: entitlement.title,
    state: entitlement.state,
    ...(entitlement.url ? { url: entitlement.url } : {}),
    ...(entitlement.accessNotifiedAt
      ? { notifiedAt: entitlement.accessNotifiedAt }
      : {}),
  };
}

/** Every link staff paste by hand for this seat, one per material that works that way. */
export async function seatOnlineAccess(
  ctx: QueryCtx,
  seatId: Id<"registrationSeats">
) {
  const entitlements = await ctx.db
    .query("registrationEntitlements")
    .withIndex("by_seatId", (q) => q.eq("seatId", seatId))
    .take(BATCH);
  return entitlements.flatMap((entitlement) => {
    const access = accessFor(entitlement);
    return access ? [access] : [];
  });
}

/**
 * Every active attendee of a session whose online access is pasted by hand,
 * students still waiting for a link first.
 */
export const sessionOnlineAccess = query({
  /** A session id or its share code. */
  args: { session: v.string() },
  returns: v.object({
    sessionId: v.id("registrationSessions"),
    title: v.string(),
    pending: v.number(),
    ready: v.number(),
    attendees: v.array(
      v.object({
        ...onlineAccessValidator.fields,
        seatId: v.id("registrationSeats"),
        name: v.string(),
        email: v.string(),
      })
    ),
  }),
  handler: async (ctx, args) => {
    const session = await sessionByReference(ctx, args.session);
    await staff(ctx, session?._id);
    if (!session) {
      throw new ConvexError("Session not found");
    }
    // A session holds about one entitlement per material and seat, so reading it whole stays small.
    const entitlements = await ctx.db
      .query("registrationEntitlements")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", session._id))
      .collect();
    const rows = await Promise.all(
      entitlements.map(async (entitlement) => {
        const access = accessFor(entitlement);
        const seat = access ? await ctx.db.get(entitlement.seatId) : null;
        return access && seat?.state === "active" && seat.settledAt
          ? { ...access, seatId: seat._id, name: seat.name, email: seat.email }
          : null;
      })
    );
    const attendees = rows
      .filter((row) => row !== null)
      .sort(
        (a, b) =>
          Number(a.state === "ready") - Number(b.state === "ready") ||
          a.name.localeCompare(b.name)
      );
    const pending = attendees.filter((row) => row.state === "pending").length;
    return {
      sessionId: session._id,
      title: session.title,
      pending,
      ready: attendees.length - pending,
      attendees,
    };
  },
});

/**
 * Finds one student's online access by seat, or by session (id or code) and
 * email, for tools that don't know the entitlement id.
 */
export const findOnlineAccess = query({
  args: {
    seatId: v.optional(v.id("registrationSeats")),
    session: v.optional(v.string()),
    email: v.optional(v.string()),
  },
  returns: v.union(
    v.null(),
    v.object({
      ...onlineAccessValidator.fields,
      seatId: v.id("registrationSeats"),
      sessionId: v.optional(v.id("registrationSessions")),
      name: v.string(),
      email: v.string(),
    })
  ),
  handler: async (ctx, args) => {
    const seat = args.seatId
      ? await ctx.db.get(args.seatId)
      : await seatBySessionAndEmail(ctx, args.session, args.email);
    await staff(ctx, seat?.sessionId);
    if (!seat) {
      return null;
    }
    const links = await seatOnlineAccess(ctx, seat._id);
    if (links.length > 1) {
      throw new ConvexError(
        "This student has more than one hand-pasted link. Pass the entitlement id from list_online_access."
      );
    }
    const [access] = links;
    return access
      ? {
          ...access,
          seatId: seat._id,
          sessionId: seat.sessionId,
          name: seat.name,
          email: seat.email,
        }
      : null;
  },
});

async function sessionByReference(ctx: QueryCtx, reference: string) {
  const value = reference.trim();
  const id = ctx.db.normalizeId("registrationSessions", value);
  if (id) {
    return await ctx.db.get(id);
  }
  return await ctx.db
    .query("registrationSessions")
    .withIndex("by_code", (q) => q.eq("code", value))
    .unique();
}

async function seatBySessionAndEmail(
  ctx: QueryCtx,
  reference: string | undefined,
  email: string | undefined
) {
  const address = email?.trim().toLowerCase();
  if (!(reference?.trim() && address)) {
    throw new ConvexError("Pass a seat id, or a session id or code and email");
  }
  const session = await sessionByReference(ctx, reference);
  if (!session) {
    return null;
  }
  const seats = await ctx.db
    .query("registrationSeats")
    .withIndex("by_sessionId_and_email", (q) =>
      q.eq("sessionId", session._id).eq("email", address)
    )
    .take(BATCH);
  const [first] = seats;
  return seats.find((seat) => seat.state === "active") ?? first ?? null;
}

async function cancelQueuedNotices(
  ctx: MutationCtx,
  seatId: Id<"registrationSeats">,
  prefix: string
) {
  const jobs = await ctx.db
    .query("registrationJobs")
    .withIndex("by_seatId", (q) => q.eq("seatId", seatId))
    .take(BATCH * 4);
  const notices = jobs.filter((job) => job.key.startsWith(prefix));
  await Promise.all(
    notices
      .filter((job) => job.state === "pending")
      .map((job) => ctx.db.patch(job._id, { state: "canceled" }))
  );
  return notices.length;
}

function checkedUrl(value: string) {
  const text = value.trim();
  if (!(HTTPS_LINK.test(text) && URL.canParse(text))) {
    throw new ConvexError(
      "Paste the student's full link, starting with https://"
    );
  }
  return safeUrl(text);
}

/** Another person's live registration that already has this link, if any. */
async function linkHolder(
  ctx: QueryCtx,
  url: string,
  student: Doc<"registrationSeats">
) {
  const pages = await Promise.all(
    (["ready", "fulfilled"] as const).map((state) =>
      ctx.db
        .query("registrationEntitlements")
        .withIndex("by_url_and_state", (q) =>
          q.eq("url", url).eq("state", state)
        )
        .take(BATCH)
    )
  );
  const seats = await Promise.all(
    pages.flat().map((entitlement) => ctx.db.get(entitlement.seatId))
  );
  return seats.find(
    (seat) => seat?.state === "active" && seat.email !== student.email
  );
}

/** One person's course link must never open for someone else. */
async function rejectTakenLink(
  ctx: QueryCtx,
  url: string,
  student: Doc<"registrationSeats">,
  admin: boolean
) {
  const holder = await linkHolder(ctx, url, student);
  if (!holder) {
    return;
  }
  const session = holder.sessionId ? await ctx.db.get(holder.sessionId) : null;
  // Instructors only see students in their own class.
  const who =
    admin || holder.sessionId === student.sessionId
      ? `${holder.name} (${holder.email})${session ? ` in ${session.title}` : ""}`
      : "a student in another class";
  throw new ConvexError(
    `This link already belongs to ${who}. Nothing was saved or sent. Make sure ${student.name} and the other student each have their own link.`
  );
}

/**
 * Saves the link staff pasted for one student and, unless told not to,
 * emails it to them. Saving the same link again only re-sends it.
 */
export const setOnlineAccess = mutation({
  args: {
    entitlementId: v.id("registrationEntitlements"),
    url: v.string(),
    notify: v.optional(v.boolean()),
  },
  returns: v.object({
    result: v.union(
      v.literal("saved"),
      v.literal("sent"),
      v.literal("unchanged")
    ),
    url: v.string(),
  }),
  handler: async (ctx, args) => {
    const entitlement = await ctx.db.get(args.entitlementId);
    const seat = entitlement ? await ctx.db.get(entitlement.seatId) : null;
    const actor = await staff(ctx, seat?.sessionId);
    if (!(entitlement?.manualProvider && seat)) {
      throw new ConvexError(
        "This registration doesn't take an online access link"
      );
    }
    const session = seat.sessionId ? await ctx.db.get(seat.sessionId) : null;
    if (
      entitlement.state === "canceled" ||
      !seat.settledAt ||
      seat.state !== "active" ||
      session?.state === "canceled"
    ) {
      throw new ConvexError(
        "Online access can only be set for an active, paid registration"
      );
    }
    const url = checkedUrl(args.url);
    const notify = args.notify ?? true;
    const changed = url !== entitlement.url || entitlement.state !== "ready";
    if (!(changed || notify)) {
      return { result: "unchanged" as const, url };
    }
    // Resending counts too: two students may have shared a link before this check.
    await rejectTakenLink(ctx, url, seat, actor.admin);
    const now = Date.now();
    await ctx.db.patch(entitlement._id, {
      url,
      state: "ready",
      ...(notify ? { accessNotifiedAt: now } : {}),
    });
    if (notify) {
      const prefix = `${ONLINE_ACCESS_JOB}:${entitlement._id}:`;
      const earlier = await cancelQueuedNotices(ctx, seat._id, prefix);
      await enqueue(ctx, {
        key: `${prefix}${earlier + 1}`,
        kind: "email",
        recipient: seat.email,
        subject: `Your ${entitlement.manualProvider} online course is ready`,
        body: `Your ${entitlement.manualProvider} online course is ready: ${url}`,
        due: now,
        seatId: seat._id,
        sessionId: seat.sessionId,
        entitlementId: entitlement._id,
      });
    }
    await audit(
      ctx,
      actor.userId,
      changed ? "online-access-set" : "online-access-resent",
      entitlement._id,
      notify ? `${url} (emailed)` : url
    );
    return { result: notify ? ("sent" as const) : ("saved" as const), url };
  },
});
