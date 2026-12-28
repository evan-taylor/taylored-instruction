import {
  paginationOptsValidator,
  paginationResultValidator,
} from "convex/server";
import { ConvexError, v } from "convex/values";
import { filter } from "convex-helpers/server/filter";
import { doc } from "convex-helpers/validators";
import {
  analyticsContext,
  boundedAnalytics,
  withWaitlistOffer,
} from "../shared/registration/analytics-validator";
import { billingCodeProblem } from "../shared/registration/billing";
import { matchesCourse } from "../shared/registration/catalog";
import { normalizeCouponCode } from "../shared/registration/coupon-link";
import type { Attendee, Quote, Settings } from "../shared/registration/domain";
import {
  ADMIN_MAX_SEATS,
  BATCH,
  CHECKOUT_HOLD_MS,
  cents,
  effective,
  email,
  MAX_SEATS,
  normalizePhone,
  quote,
  safeUrl,
  validateSettings,
} from "../shared/registration/domain";
import { requireUsPhone } from "../shared/registration/phone";
import {
  attendee,
  couponFields,
  courseFields,
  materialAttachment,
  meeting,
  overrides,
  publication,
  settingsFields,
  visibility,
} from "../shared/registration/validators";
import { internal } from "./_generated/api";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { courseInUse } from "./aligned";
import { syncSeatInventory } from "./inventoryHelpers";
import {
  billingCodeByCode,
  coverSeats,
  recordCharges,
} from "./registrationBillingLedger";
import { creditClaim, holdCredit } from "./registrationCreditLedger";
import {
  audit,
  enqueue,
  hash,
  newSessionCode,
  offering,
  rate,
  release,
  sessionByCode,
  settle,
  staff,
  trackRegistrationOrder,
} from "./registrationHelpers";
import { selectedMaterials } from "./registrationMaterialSelection";
import {
  policyAgreement,
  recordReservationAgreement,
} from "./registrationPolicy";
import { noteCheckoutStart } from "./registrationRecovery";
import schema from "./schema";

/** A course material as shown to the public: the attachment plus the catalog blurb. */
const publicMaterial = v.object({
  ...materialAttachment.fields,
  summary: v.optional(v.string()),
  kind: v.optional(
    v.union(
      v.literal("pdf"),
      v.literal("link"),
      v.literal("keycode"),
      v.literal("physical")
    )
  ),
});
const publicConfig = v.object({
  ...settingsFields,
  materials: v.array(publicMaterial),
});
const publicOffering = v.object({
  id: v.string(),
  courseId: v.id("registrationCourses"),
  slug: v.string(),
  title: v.string(),
  description: v.string(),
  delivery: v.string(),
  code: v.optional(v.string()),
  timeZone: v.optional(v.string()),
  firstStart: v.optional(v.number()),
  available: v.optional(v.number()),
  state: v.string(),
  /** Set for sessions that are published but not listed publicly, so they are not indexed. */
  unlisted: v.optional(v.boolean()),
  config: publicConfig,
  meetings: v.array(
    v.object({
      id: v.string(),
      start: v.number(),
      end: v.number(),
      location: v.string(),
    })
  ),
});
export const discover = query({
  args: {
    paginationOpts: paginationOptsValidator,
    /** Case-insensitive match against the title and meeting locations. */
    search: v.optional(v.string()),
    /** Epoch bounds for any meeting start, when filtering by date. */
    dayStart: v.optional(v.number()),
    dayEnd: v.optional(v.number()),
  },
  returns: v.object({
    page: v.array(publicOffering),
    isDone: v.boolean(),
    continueCursor: v.string(),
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
    const needle = args.search?.trim().toLowerCase() ?? "";
    const { dayStart, dayEnd } = args;
    const dated = dayStart !== undefined || dayEnd !== undefined;
    const titles = new Map<string, Promise<string>>();
    // A session titled "Saturday class" still matches a search for its
    // course, so the course title joins the haystack.
    const courseTitle = (id: Doc<"registrationSessions">["courseId"]) => {
      let pending = titles.get(id);
      if (!pending) {
        pending = ctx.db.get(id).then((course) => course?.title ?? "");
        titles.set(id, pending);
      }
      return pending;
    };
    const result = await filter(
      ctx.db
        .query("registrationSessions")
        .withIndex("by_publication_and_visibility_and_firstStart", (q) => {
          const upcoming = q
            .eq("publication", "published")
            .eq("visibility", "public")
            .gte("firstStart", Date.now());
          return dayEnd === undefined
            ? upcoming
            : upcoming.lte("firstStart", dayEnd);
        }),
      async (s) =>
        (!dated ||
          s.meetings.some(
            (m) =>
              m.start >= (dayStart ?? 0) &&
              (dayEnd === undefined || m.start <= dayEnd)
          )) &&
        (needle === "" ||
          `${s.title} ${await courseTitle(s.courseId)} ${s.meetings.map((m) => m.location).join(" ")}`
            .toLowerCase()
            .includes(needle))
    ).paginate(args.paginationOpts);
    const page = await Promise.all(
      result.page.map(async (s) => {
        const course = await ctx.db.get(s.courseId);
        if (
          course?.publication !== "published" ||
          !course.enrollmentOpen ||
          s.state !== "open" ||
          Date.now() >=
            s.firstStart -
              effective(course.settings, s.overrides).cutoffMinutes * 60_000
        ) {
          return null;
        }
        return {
          id: s._id,
          courseId: s.courseId,
          slug: course.slug,
          title: s.title,
          description: course.description,
          delivery: course.delivery,
          code: s.code,
          timeZone: s.timeZone,
          firstStart: s.firstStart,
          available: Math.max(0, s.capacity - s.reserved),
          state: s.state,
          config: publicSettings(effective(course.settings, s.overrides)),
          meetings: s.meetings.map(({ id, start, end, location }) => ({
            id,
            start,
            end,
            location,
          })),
        };
      })
    );
    return { ...result, page: page.filter((p) => p !== null) };
  },
});
export const detail = query({
  args: { code: v.optional(v.string()), slug: v.optional(v.string()) },
  returns: v.union(publicOffering, v.null()),
  handler: async (ctx, args) => {
    const session = args.code ? await sessionByCode(ctx, args.code) : null;
    const course = session
      ? await ctx.db.get(session.courseId)
      : await ctx.db
          .query("registrationCourses")
          .withIndex("by_slug", (q) => q.eq("slug", args.slug ?? ""))
          .unique();
    if (
      course?.publication !== "published" ||
      (args.code && !session) ||
      (session && session.publication !== "published")
    ) {
      return null;
    }
    if (session?.visibility === "admin") {
      try {
        await staff(ctx);
      } catch {
        return null;
      }
    }
    const enrollmentOpen =
      course.enrollmentOpen &&
      (!session ||
        (session.state === "open" &&
          Date.now() <
            session.firstStart -
              effective(course.settings, session.overrides).cutoffMinutes *
                60_000));
    const enrollmentState = enrollmentOpen ? "open" : "closed";
    return {
      id: session?._id ?? course._id,
      courseId: course._id,
      slug: course.slug,
      title: session?.title ?? course.title,
      description: course.description,
      delivery: course.delivery,
      code: session?.code,
      timeZone: session?.timeZone,
      firstStart: session?.firstStart,
      available: session
        ? Math.max(0, session.capacity - session.reserved)
        : undefined,
      state: session?.state === "canceled" ? "canceled" : enrollmentState,
      unlisted: session ? session.visibility !== "public" : undefined,
      config: await describeMaterials(
        ctx,
        publicSettings(effective(course.settings, session?.overrides ?? {}))
      ),
      meetings: (session?.meetings ?? []).map(
        ({ id, start, end, location }) => ({ id, start, end, location })
      ),
    };
  },
});
export const courses = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(doc(schema, "registrationCourses")),
  handler: async (ctx, args) => {
    await staff(ctx);
    return await ctx.db
      .query("registrationCourses")
      .paginate(args.paginationOpts);
  },
});
export const sessions = query({
  args: {
    courseId: v.optional(v.id("registrationCourses")),
    paginationOpts: paginationOptsValidator,
  },
  returns: paginationResultValidator(doc(schema, "registrationSessions")),
  handler: async (ctx, args) => {
    await staff(ctx);
    return args.courseId
      ? await ctx.db
          .query("registrationSessions")
          .withIndex("by_courseId_and_firstStart", (q) =>
            q.eq("courseId", args.courseId as Doc<"registrationCourses">["_id"])
          )
          .order("asc")
          .paginate(args.paginationOpts)
      : await ctx.db
          .query("registrationSessions")
          .withIndex("by_firstStart")
          .order("asc")
          .paginate(args.paginationOpts);
  },
});
export const deleteCourse = mutation({
  args: { id: v.id("registrationCourses") },
  returns: v.null(),
  handler: async (ctx, { id }) => {
    const actor = await staff(ctx);
    const course = await ctx.db.get(id);
    if (!course) {
      throw new ConvexError("Course template no longer exists");
    }
    const [session, order, seat, coupon] = await Promise.all([
      ctx.db
        .query("registrationSessions")
        .withIndex("by_courseId", (q) => q.eq("courseId", id))
        .first(),
      ctx.db
        .query("registrationOrders")
        .withIndex("by_courseId", (q) => q.eq("courseId", id))
        .first(),
      ctx.db
        .query("registrationSeats")
        .withIndex("by_courseId", (q) => q.eq("courseId", id))
        .first(),
      filter(ctx.db.query("registrationCoupons"), (item) =>
        item.courseIds.includes(id)
      ).first(),
    ]);
    if (session || order || seat) {
      throw new ConvexError(
        "This template has sessions or registrations. Archive it instead to preserve their history."
      );
    }
    if (coupon) {
      throw new ConvexError(
        "Remove this template from its coupons before deleting it, or archive it instead."
      );
    }
    if (await courseInUse(ctx, id)) {
      throw new ConvexError(
        "Independent sessions use this template. Archive it instead."
      );
    }
    await ctx.db.delete(id);
    await audit(ctx, actor.userId, "course-deleted", id, course.title);
    return null;
  },
});

export const saveCourse = mutation({
  args: { id: v.optional(v.id("registrationCourses")), ...courseFields },
  returns: v.id("registrationCourses"),
  handler: async (ctx, { id, ...value }) => {
    const actor = await staff(ctx);
    validateSettings(value.settings);
    if (!(value.title.trim() && value.slug.trim())) {
      throw new ConvexError("Title and slug are required");
    }
    const other = await ctx.db
      .query("registrationCourses")
      .withIndex("by_slug", (q) => q.eq("slug", value.slug))
      .unique();
    if (other && other._id !== id) {
      throw new ConvexError("Slug already exists");
    }
    const previous = id ? await ctx.db.get(id) : null;
    if (previous && previous.delivery !== value.delivery) {
      throw new ConvexError("Duplicate the template to change delivery type");
    }
    if (value.delivery === "self-paced") {
      if (
        value.settings.outcomes.some(
          (outcome) => outcome.certificateRequired
        ) ||
        value.settings.emails.some((step) => step.onlyMissingCertificate)
      ) {
        throw new ConvexError(
          "Certificate uploads and reminders require a scheduled course"
        );
      }
      const materials = await Promise.all(
        value.settings.materials.map((m) => ctx.db.get(m.materialId))
      );
      if (materials.some((m) => m?.perSession)) {
        throw new ConvexError(
          "Self-paced courses have no sessions, so they can't use a per-session code bank"
        );
      }
    }
    const revision = (previous?.revision ?? 0) + 1;
    const saved =
      id ??
      (await ctx.db.insert("registrationCourses", { ...value, revision }));
    if (id) {
      await ctx.db.patch(id, { ...value, revision });
    }
    await audit(
      ctx,
      actor.userId,
      "course-saved",
      saved,
      `revision ${revision}`
    );
    await ctx.scheduler.runAfter(0, internal.registrationOperations.propagate, {
      courseId: saved,
      cursor: null,
    });
    await ctx.scheduler.runAfter(
      0,
      internal.registrationOperations.advanceCourseWaitlists,
      { courseId: saved, cursor: null }
    );
    return saved;
  },
});
export const saveSession = mutation({
  args: {
    id: v.optional(v.id("registrationSessions")),
    courseId: v.id("registrationCourses"),
    title: v.string(),
    publication,
    visibility,
    capacity: v.number(),
    timeZone: v.string(),
    meetings: v.array(meeting),
    overrides,
    instructors: v.array(v.id("users")),
    offerMinutes: v.number(),
    notify: v.boolean(),
  },
  returns: v.id("registrationSessions"),
  handler: async (ctx, { id, notify, ...value }) => {
    const actor = await staff(ctx);
    const course = await ctx.db.get(value.courseId);
    if (course?.delivery !== "scheduled") {
      throw new ConvexError("Choose a scheduled course");
    }
    validateSettings(effective(course.settings, value.overrides));
    new Intl.DateTimeFormat("en", {
      timeZone: value.timeZone,
    }).resolvedOptions();
    if (
      !Number.isInteger(value.capacity) ||
      value.capacity < 1 ||
      value.meetings.length < 1 ||
      value.meetings.length > 20 ||
      value.offerMinutes <= 0
    ) {
      throw new ConvexError("Invalid capacity, meetings, or offer duration");
    }
    validateMeetings(value.meetings);
    const previous = id ? await ctx.db.get(id) : null;
    if (
      previous &&
      (previous.courseId !== value.courseId ||
        value.capacity < previous.reserved)
    ) {
      throw new ConvexError(
        "Cannot change course or reduce capacity below reservations"
      );
    }
    const code = previous?.code ?? (await newSessionCode(ctx));
    const revision = (previous?.revision ?? 0) + 1;
    const values = {
      ...value,
      meetings: value.meetings.map((m) => ({
        ...m,
        sequence:
          (previous?.meetings.find((old) => old.id === m.id)?.sequence ?? -1) +
          1,
      })),
      firstStart: Math.min(...value.meetings.map((m) => m.start)),
      lastEnd: Math.max(...value.meetings.map((m) => m.end)),
      code,
      revision,
      reserved: previous?.reserved ?? 0,
      state: previous?.state ?? ("open" as const),
    };
    const saved = id ?? (await ctx.db.insert("registrationSessions", values));
    if (id) {
      await ctx.db.patch(id, values);
      await ctx.scheduler.runAfter(
        0,
        internal.registrationOperations.reschedule,
        {
          sessionId: id,
          notify:
            notify &&
            Boolean(
              previous &&
                (previous.title !== value.title ||
                  previous.timeZone !== value.timeZone ||
                  previous.meetings.length !== value.meetings.length ||
                  value.meetings.some((meetingValue) => {
                    const old = previous.meetings.find(
                      (item) => item.id === meetingValue.id
                    );
                    return (
                      !old ||
                      old.start !== meetingValue.start ||
                      old.end !== meetingValue.end ||
                      old.location !== meetingValue.location ||
                      old.locationId !== meetingValue.locationId ||
                      old.onlineUrl !== meetingValue.onlineUrl ||
                      (old.instructions ?? "") !==
                        (meetingValue.instructions ?? "")
                    );
                  }))
            ),
          cursor: null,
        }
      );
    }
    await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
      sessionId: saved,
    });
    const assignments = await ctx.db
      .query("registrationInstructorAssignments")
      .withIndex("by_sessionId", (q) => q.eq("sessionId", saved))
      .take(BATCH);
    await Promise.all(
      assignments.map((assignment) => ctx.db.delete(assignment._id))
    );
    await Promise.all(
      [...new Set(value.instructors)].map((userId) =>
        ctx.db.insert("registrationInstructorAssignments", {
          sessionId: saved,
          userId,
        })
      )
    );
    if (notify) {
      await Promise.all(
        [
          ...new Set([...(previous?.instructors ?? []), ...value.instructors]),
        ].map(async (userId) => {
          const user = await ctx.db.get(userId);
          if (user?.email) {
            await enqueue(ctx, {
              key: `instructor:${saved}:${revision}:${userId}`,
              kind: "email",
              recipient: user.email,
              subject: `Instructor schedule: ${value.title}`,
              body: `Your teaching assignment or schedule for ${value.title} has changed. The latest schedule is below, and your roster has the attendee list.`,
              due: Date.now(),
              sessionId: saved,
              link: {
                label: "Open your session roster",
                url: `/instructor/sessions/${saved}`,
              },
            });
          }
        })
      );
    }
    await audit(
      ctx,
      actor.userId,
      "session-saved",
      saved,
      `revision ${revision}; notify=${notify}`
    );
    return saved;
  },
});
export const saveCoupon = mutation({
  args: { id: v.optional(v.id("registrationCoupons")), ...couponFields },
  returns: v.id("registrationCoupons"),
  handler: async (ctx, { id, ...value }) => {
    const actor = await staff(ctx);
    cents(value.amount);
    const code = value.code.trim().toUpperCase();
    if (await billingCodeByCode(ctx, code)) {
      throw new ConvexError(
        "An organization billing code already uses this code"
      );
    }
    if (
      !code ||
      value.limit < 0 ||
      !Number.isInteger(value.limit) ||
      (value.type === "percent" && value.amount > 100)
    ) {
      throw new ConvexError("Invalid coupon");
    }
    const previous = id ? await ctx.db.get(id) : null;
    const duplicate = await ctx.db
      .query("registrationCoupons")
      .withIndex("by_code", (q) => q.eq("code", code))
      .unique();
    if (duplicate && duplicate._id !== id) {
      throw new ConvexError("Coupon code already exists");
    }
    const saved = {
      ...value,
      code,
      reserved: previous?.reserved ?? 0,
      consumed: previous?.consumed ?? 0,
    };
    if (saved.limit < saved.reserved + saved.consumed) {
      throw new ConvexError("Limit cannot be below reserved and consumed uses");
    }
    const result = id ?? (await ctx.db.insert("registrationCoupons", saved));
    if (id) {
      await ctx.db.patch(id, saved);
    }
    await audit(ctx, actor.userId, "coupon-saved", result, code);
    return result;
  },
});
export const coupons = query({
  args: { paginationOpts: paginationOptsValidator },
  returns: paginationResultValidator(doc(schema, "registrationCoupons")),
  handler: async (ctx, args) => {
    await staff(ctx);
    return await ctx.db
      .query("registrationCoupons")
      .paginate(args.paginationOpts);
  },
});
/**
 * Public checkout requires a US phone for the purchaser and every attendee.
 * Staff may enroll people whose numbers they don't have.
 */
function checkoutPhones(
  args: {
    purchaserPhone?: string;
    attendees: Attendee[];
  },
  byStaff: boolean
) {
  if (byStaff) {
    return {
      purchaserPhone: normalizePhone(args.purchaserPhone),
      attendees: args.attendees,
    };
  }
  return {
    purchaserPhone: requireUsPhone(args.purchaserPhone, "the purchaser"),
    attendees: args.attendees.map((person) => ({
      ...person,
      phone: requireUsPhone(person.phone, person.name.trim() || undefined),
    })),
  };
}
export const reserve = mutation({
  args: {
    analytics: v.optional(analyticsContext),
    courseId: v.id("registrationCourses"),
    sessionId: v.optional(v.id("registrationSessions")),
    requestKey: v.string(),
    purchaser: v.string(),
    purchaserName: v.string(),
    purchaserPhone: v.optional(v.string()),
    attendees: v.array(attendee),
    coupon: v.optional(v.string()),
    admin: v.optional(
      v.object({
        overbook: v.boolean(),
        reason: v.string(),
        payment: v.union(
          v.literal("unpaid"),
          v.literal("offline"),
          v.literal("waived")
        ),
        /** Custom per-seat tuition in cents for negotiated group pricing. */
        tuition: v.optional(v.number()),
        organizationId: v.optional(v.id("registrationOrganizations")),
        pricingNote: v.optional(v.string()),
        materialIds: v.optional(v.array(v.id("registrationMaterials"))),
      })
    ),
    invitation: v.optional(v.string()),
    /** The purchaser's checkbox agreement; required for public checkout. */
    cancellationPolicy: v.optional(policyAgreement),
    /** Account credit to hold for this checkout. */
    credit: v.optional(creditClaim),
  },
  returns: v.object({
    orderId: v.id("registrationOrders"),
    total: v.number(),
    status: v.string(),
    expires: v.number(),
    /** Account credit held for this order, before sales tax is known. */
    credit: v.optional(v.number()),
  }),
  handler: async (ctx, args) => {
    if (args.requestKey.length < 24 || args.requestKey.length > 100) {
      throw new ConvexError("Invalid checkout attempt");
    }
    const purchaser = email(args.purchaser);
    const previous = await ctx.db
      .query("registrationOrders")
      .withIndex("by_requestKey", (q) => q.eq("requestKey", args.requestKey))
      .unique();
    if (previous) {
      return {
        orderId: previous._id,
        total: previous.total,
        status: previous.status,
        expires: previous.expires,
        credit: previous.credit?.applied,
      };
    }
    const actor = args.admin ? await staff(ctx) : null;
    if (args.admin && !args.admin.reason.trim()) {
      throw new ConvexError("An admin reason is required");
    }
    const { purchaserPhone, attendees } = checkoutPhones(args, Boolean(actor));
    await rate(ctx, `checkout:${purchaser}`);
    const { course, session, config } = await offering(
      ctx,
      args.courseId,
      args.sessionId
    );
    const now = Date.now();
    requireOpen(course, session, config, Boolean(actor));
    const { billing, coupon } = await checkoutCode(
      ctx,
      args.coupon,
      course._id,
      Boolean(actor)
    );
    const pricing = adminPricing(config, args.admin);
    if (args.admin?.materialIds) {
      pricing.materials = await selectedMaterials(
        ctx,
        config,
        args.admin.materialIds,
        session?._id
      );
    }
    const quoted = await withTaxCodes(
      ctx,
      pricing,
      quote(
        pricing,
        args.admin?.materialIds === undefined
          ? attendees
          : attendees.map((person) => ({
              ...person,
              selected: [],
              waived: [],
            })),
        coupon,
        coupon ? coupon.limit - coupon.reserved - coupon.consumed : 0,
        actor ? ADMIN_MAX_SEATS : MAX_SEATS
      )
    );
    const { seats, covered } = applyBillingCode(
      billing,
      quoted,
      course._id,
      now
    );
    const fromWaitlist = await reserveCapacity(
      ctx,
      session,
      seats,
      args.invitation,
      args.admin?.overbook ?? false
    );
    const couponUses = seats.filter((seat) => seat.couponUsed).length;
    if (coupon) {
      await ctx.db.patch(coupon._id, {
        reserved: coupon.reserved + couponUses,
      });
    }
    const total = seats.reduce((sum, seat) => sum + seat.total, 0);
    const expires = now + CHECKOUT_HOLD_MS;
    const id = await ctx.db.insert("registrationOrders", {
      analytics: orderAnalytics(args, Boolean(session)),
      requestKey: args.requestKey,
      purchaser,
      purchaserName: args.purchaserName,
      purchaserPhone,
      courseId: course._id,
      sessionId: session?._id,
      title: session?.title ?? course.title,
      status: args.admin ? "unpaid" : "hold",
      seats,
      total,
      currency: "usd",
      expires,
      couponId: coupon?._id,
      couponUses,
      restoredUses: 0,
      refunded: 0,
      refundReserved: 0,
      organizationId: args.admin?.organizationId,
      pricingNote: args.admin?.pricingNote?.trim() || undefined,
      ...(fromWaitlist ? { fromWaitlist } : {}),
      ...(billing
        ? {
            organizationId: billing.organization._id,
            billingCodeId: billing.code._id,
            billedTo: billing.organization.name,
          }
        : {}),
    });
    const seatIds = await Promise.all(
      seats.map((seat) =>
        ctx.db.insert("registrationSeats", {
          orderId: id,
          courseId: course._id,
          sessionId: session?._id,
          email: seat.attendee.email,
          name: seat.attendee.name,
          state: "held",
          snapshot: seat,
          excludedMaterialIds: args.admin?.materialIds
            ? config.materials
                .filter(
                  (item) => !args.admin?.materialIds?.includes(item.materialId)
                )
                .map((item) => item.materialId)
            : undefined,
          outcomeDefinitions: config.outcomes,
        })
      )
    );
    await seatIds.reduce(async (before, seatId) => {
      await before;
      await syncSeatInventory(ctx, seatId, !actor);
    }, Promise.resolve());
    const order = await ctx.db.get(id);
    if (!order) {
      throw new ConvexError("Order insert failed");
    }
    if (billing) {
      await recordCharges(ctx, order, billing.code, covered, seatIds, session);
      await trackRegistrationOrder(
        ctx,
        order,
        "registration_billing_code_applied"
      );
    }
    await trackRegistrationOrder(ctx, order, "registration_reserved");
    await recordReservationAgreement(
      ctx,
      order,
      actor?.userId,
      args.cancellationPolicy
    );
    const credit = await holdCredit(ctx, order, args.credit);
    const status = await settleReservation(ctx, order, args.admin);
    await audit(
      ctx,
      actor?.userId ?? "guest",
      "reserved",
      id,
      reservationDetail(args.admin)
    );
    await noteCheckoutStart(ctx, {
      staffBooking: Boolean(actor),
      sessionId: session?._id,
      address: purchaser,
      name: args.purchaserName,
    });
    return {
      orderId: id,
      total,
      status,
      expires,
      credit,
    };
  },
});

/** Lets a purchaser give their held seats back instead of waiting out the hold. */
export const abandon = mutation({
  args: { orderId: v.id("registrationOrders"), requestKey: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const order = await ctx.db.get(args.orderId);
    if (order?.requestKey !== args.requestKey || order.status !== "hold") {
      return null;
    }
    await release(ctx, order, "Checkout abandoned by purchaser");
    await audit(ctx, "guest", "abandoned", order._id, order.purchaser);
    return null;
  },
});

async function settleReservation(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  admin?: { payment: string }
) {
  if (
    order.total === 0 ||
    ["offline", "waived"].includes(admin?.payment ?? "")
  ) {
    const source = order.billingCodeId
      ? "organization"
      : freeSource(order, admin);
    await settle(ctx, order, source);
  }
  const saved = await ctx.db.get(order._id);
  if (!saved) {
    throw new ConvexError("Order missing after settlement");
  }
  return saved.status;
}

function freeSource(
  order: Doc<"registrationOrders">,
  admin?: { payment: string }
) {
  return admin && order.total === 0 ? "staff-free" : (admin?.payment ?? "free");
}

/** Stamps each line with its Stripe tax code: tuition from settings, materials from the material. */
async function withTaxCodes(
  ctx: QueryCtx,
  config: Settings,
  seats: Quote[]
): Promise<Quote[]> {
  const ids = [
    ...new Set(
      seats.flatMap((seat) =>
        seat.lines.flatMap((l) => (l.materialId ? [l.materialId] : []))
      )
    ),
  ];
  const materials = await Promise.all(ids.map((id) => ctx.db.get(id)));
  const codes = new Map(
    materials.flatMap((m) => (m?.taxCode ? [[m._id, m.taxCode] as const] : []))
  );
  return seats.map((seat) => ({
    ...seat,
    lines: seat.lines.map((line) => {
      const code = line.materialId
        ? codes.get(line.materialId)
        : config.taxCode;
      return code ? { ...line, taxCode: code } : line;
    }),
  }));
}
type AdminReservation = {
  reason: string;
  tuition?: number;
  pricingNote?: string;
};
/** Applies negotiated group tuition for staff enrollments; public checkout keeps template pricing. */
function adminPricing(config: Settings, admin?: AdminReservation): Settings {
  if (admin?.tuition === undefined) {
    return { ...config };
  }
  if (!admin.pricingNote?.trim()) {
    throw new ConvexError("Explain the custom group price");
  }
  return { ...config, tuition: cents(admin.tuition) };
}
function reservationDetail(admin?: AdminReservation) {
  if (!admin) {
    return "Guest checkout";
  }
  return admin.tuition === undefined
    ? admin.reason
    : `${admin.reason}; custom tuition ${admin.tuition} cents (${admin.pricingNote})`;
}

/** Browser analytics for a guest order; the waitlist flag only when a session invitation was redeemed. */
function orderAnalytics(
  args: {
    admin?: unknown;
    analytics?: Parameters<typeof boundedAnalytics>[0];
    invitation?: string;
  },
  scheduled: boolean
) {
  if (args.admin) {
    return;
  }
  return withWaitlistOffer(
    boundedAnalytics(args.analytics),
    Boolean(args.invitation) && scheduled
  );
}

async function reserveCapacity(
  ctx: MutationCtx,
  session: Doc<"registrationSessions"> | null,
  seats: Quote[],
  invitation?: string,
  overbook = false
) {
  let offeredSeats = 0;
  if (invitation && session) {
    const digest = await hash(invitation);
    const offer = await ctx.db
      .query("registrationWaitlist")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", digest))
      .unique();
    if (
      offer?.state !== "offered" ||
      offer.sessionId !== session._id ||
      (offer.expires ?? 0) <= Date.now() ||
      !seats.some((s) => s.attendee.email === offer.email)
    ) {
      throw new ConvexError("Invitation invalid or expired");
    }
    offeredSeats = 1;
    await ctx.db.patch(offer._id, { state: "accepted" });
  }
  if (session) {
    if (
      session.reserved + seats.length - offeredSeats > session.capacity &&
      !overbook
    ) {
      throw new ConvexError("Not enough seats available");
    }
    const duplicate = await Promise.all(
      seats.map(async (seat) => {
        const rows = await ctx.db
          .query("registrationSeats")
          .withIndex("by_sessionId_and_email", (q) =>
            q.eq("sessionId", session._id).eq("email", seat.attendee.email)
          )
          .take(100);
        const offers = await ctx.db
          .query("registrationWaitlist")
          .withIndex("by_sessionId_and_email", (q) =>
            q.eq("sessionId", session._id).eq("email", seat.attendee.email)
          )
          .take(BATCH);
        return (
          rows.some((row) => row.state === "held" || row.state === "active") ||
          offers.some((offer) => offer.state === "offered")
        );
      })
    );
    if (duplicate.some(Boolean)) {
      throw new ConvexError(
        "An attendee already has a registration or reservation for this session"
      );
    }
    await ctx.db.patch(session._id, {
      reserved: session.reserved + seats.length - offeredSeats,
    });
  }
  return offeredSeats > 0;
}

function requireOpen(
  course: Doc<"registrationCourses">,
  session: Doc<"registrationSessions"> | null,
  config: Settings,
  admin: boolean
) {
  if (
    !admin &&
    (course.publication !== "published" ||
      !course.enrollmentOpen ||
      (session &&
        (session.publication !== "published" ||
          session.visibility === "admin" ||
          Date.now() >= session.firstStart - config.cutoffMinutes * 60_000)))
  ) {
    throw new ConvexError("Registration is closed");
  }
  if (session && session.state !== "open") {
    throw new ConvexError("Session is closed");
  }
}

type CoveringCode = {
  code: Doc<"registrationBillingCodes">;
  organization: Doc<"registrationOrganizations">;
};

/** The organization billing code a purchaser typed into the code field, if any. */
async function coveringCode(
  ctx: QueryCtx,
  value: string | undefined,
  staffBooking: boolean
): Promise<CoveringCode | null> {
  const typed = staffBooking ? undefined : value?.trim().toUpperCase();
  const code = typed ? await billingCodeByCode(ctx, typed) : null;
  const organization = code ? await ctx.db.get(code.organizationId) : null;
  return code && organization ? { code, organization } : null;
}

/**
 * One code field serves coupons and organization billing codes, which share
 * a namespace, so a checkout can never stack the two.
 */
async function checkoutCode(
  ctx: QueryCtx,
  value: string | undefined,
  courseId: Doc<"registrationCourses">["_id"],
  staffBooking: boolean
) {
  const billing = await coveringCode(ctx, value, staffBooking);
  return {
    billing,
    coupon: billing ? null : await validCoupon(ctx, value, courseId),
  };
}

/** Checks the code against this checkout and moves each seat's cost to the organization. */
function applyBillingCode(
  billing: CoveringCode | null,
  quoted: Quote[],
  courseId: Doc<"registrationCourses">["_id"],
  now: number
) {
  if (!billing) {
    return { seats: quoted, covered: [] };
  }
  const problem = billing.organization.archived
    ? "This code is no longer active. Check with your organization."
    : billingCodeProblem(billing.code, courseId, quoted.length, now);
  if (problem) {
    throw new ConvexError(problem);
  }
  const covered = coverSeats(quoted, billing.code);
  return { seats: covered.map((item) => item.seat), covered };
}

const UNKNOWN_CODE =
  "We don't recognize this code. Check the spelling or ask whoever gave it to you.";

/** Why a typed or linked coupon can't be used for this course, or null when it can. */
function couponProblem(
  coupon: Doc<"registrationCoupons"> | null,
  courseId: Doc<"registrationCourses">["_id"]
) {
  if (!coupon) {
    return UNKNOWN_CODE;
  }
  if (
    coupon.disabled ||
    coupon.expires <= Date.now() ||
    (coupon.courseIds.length && !coupon.courseIds.includes(courseId))
  ) {
    return "Coupon is not valid for this course";
  }
  return null;
}

async function couponByCode(ctx: QueryCtx, couponCode: string) {
  return await ctx.db
    .query("registrationCoupons")
    .withIndex("by_code", (q) => q.eq("code", normalizeCouponCode(couponCode)))
    .unique();
}

async function validCoupon(
  ctx: QueryCtx,
  couponCode: string | undefined,
  courseId: Doc<"registrationCourses">["_id"]
) {
  if (!couponCode) {
    return null;
  }
  const coupon = await couponByCode(ctx, couponCode);
  const problem = couponProblem(coupon, courseId);
  if (problem) {
    throw new ConvexError(problem);
  }
  return coupon;
}

const NO_USES_LEFT = "This coupon has no discounted seats left.";

/**
 * Checks the registration code field before checkout, with the same rules
 * `reserve` applies, so the order summary can show the discount a typed or
 * linked coupon will give. Organization billing codes share the field and
 * are confirmed at checkout.
 */
export const couponPreview = query({
  args: { courseId: v.id("registrationCourses"), code: v.string() },
  returns: v.union(
    v.object({
      kind: v.literal("coupon"),
      code: v.string(),
      type: couponFields.type,
      amount: v.number(),
      allMaterials: v.boolean(),
      materialIds: couponFields.materialIds,
      remaining: v.number(),
    }),
    v.object({ kind: v.literal("billing"), code: v.string() }),
    v.object({
      kind: v.literal("invalid"),
      code: v.string(),
      message: v.string(),
    })
  ),
  handler: async (ctx, args) => {
    const code = normalizeCouponCode(args.code);
    if (!code) {
      return { kind: "invalid" as const, code, message: UNKNOWN_CODE };
    }
    if (await coveringCode(ctx, code, false)) {
      return { kind: "billing" as const, code };
    }
    const coupon = await couponByCode(ctx, code);
    const problem = couponProblem(coupon, args.courseId);
    if (problem || !coupon) {
      return {
        kind: "invalid" as const,
        code,
        message: problem ?? UNKNOWN_CODE,
      };
    }
    const remaining = Math.max(
      0,
      coupon.limit - coupon.reserved - coupon.consumed
    );
    if (!remaining) {
      return { kind: "invalid" as const, code, message: NO_USES_LEFT };
    }
    return {
      kind: "coupon" as const,
      code,
      type: coupon.type,
      amount: coupon.amount,
      allMaterials: coupon.allMaterials,
      materialIds: coupon.materialIds,
      remaining,
    };
  },
});

function validateMeetings(meetings: Doc<"registrationSessions">["meetings"]) {
  for (const m of meetings) {
    if (
      m.end <= m.start ||
      !Number.isFinite(m.start) ||
      !Number.isFinite(m.end) ||
      !(m.location || m.onlineUrl)
    ) {
      throw new ConvexError(
        "Every meeting needs valid times and a location or online link"
      );
    }
    if (m.onlineUrl) {
      safeUrl(m.onlineUrl);
    }
  }
  if (new Set(meetings.map((m) => m.id)).size !== meetings.length) {
    throw new ConvexError("Meeting IDs must be unique");
  }
}

function publicSettings(config: Settings): Settings {
  const { confirmationEmail: _confirmation, ...visibleSettings } = config;
  return { ...visibleSettings, outcomes: [], emails: [] };
}
/** Attaches each material's catalog summary and kind so checkout can explain it. */
async function describeMaterials(ctx: QueryCtx, config: Settings) {
  const materials = await Promise.all(
    config.materials.map(async (attachment) => {
      const material = await ctx.db.get(attachment.materialId);
      const summary = material?.summary?.trim();
      return {
        ...attachment,
        kind: material?.kind,
        ...(summary ? { summary } : {}),
      };
    })
  );
  return { ...config, materials };
}
export const publicCourseSessions = query({
  args: { courseId: v.id("registrationCourses") },
  returns: v.array(
    v.object({
      code: v.string(),
      title: v.string(),
      start: v.number(),
      timeZone: v.string(),
      available: v.number(),
      /** Where the first meeting happens; empty for an online meeting. */
      location: v.string(),
      price: v.number(),
    })
  ),
  handler: async (ctx, args) => {
    const course = await ctx.db.get(args.courseId);
    if (course?.publication !== "published") {
      return [];
    }
    const matchingSessions = await ctx.db
      .query("registrationSessions")
      .withIndex("by_courseId_and_firstStart", (q) =>
        q.eq("courseId", args.courseId).gt("firstStart", Date.now())
      )
      .filter((q) =>
        q.and(
          q.eq(q.field("visibility"), "public"),
          q.eq(q.field("publication"), "published"),
          q.eq(q.field("state"), "open")
        )
      )
      .take(BATCH);
    return matchingSessions
      .filter((s) => s.state === "open" && s.firstStart > Date.now())
      .map((s) => ({
        code: s.code,
        title: s.title,
        start: s.firstStart,
        timeZone: s.timeZone,
        available: Math.max(0, s.capacity - s.reserved),
        location:
          [...s.meetings].sort((a, b) => a.start - b.start)[0]?.location ?? "",
        price: seatPrice(effective(course.settings, s.overrides)),
      }));
  },
});
/** Base price for one seat: tuition plus every non-optional material. */
function seatPrice(config: Settings) {
  return (
    config.tuition +
    config.materials
      .filter((m) => m.policy !== "optional")
      .reduce((sum, m) => sum + m.cents, 0)
  );
}
const upcomingSession = v.object({
  code: v.string(),
  title: v.string(),
  courseSlug: v.string(),
  firstStart: v.number(),
  lastEnd: v.number(),
  timeZone: v.string(),
  available: v.number(),
  price: v.number(),
  meetings: v.array(
    v.object({ start: v.number(), end: v.number(), location: v.string() })
  ),
});
const catalogCourse = v.object({
  slug: v.string(),
  title: v.string(),
  description: v.string(),
  delivery: v.string(),
  price: v.number(),
});
/** Open, public, upcoming sessions of one published course, soonest first. */
async function openSessions(ctx: QueryCtx, course: Doc<"registrationCourses">) {
  const now = Date.now();
  // Filter before limiting: a backlog of past drafts or private sessions
  // must never hide the next bookable date.
  const rows = await filter(
    ctx.db
      .query("registrationSessions")
      .withIndex("by_courseId_and_firstStart", (q) =>
        q.eq("courseId", course._id).gt("firstStart", now)
      ),
    (s) =>
      s.publication === "published" &&
      s.visibility === "public" &&
      s.state === "open" &&
      now <
        s.firstStart -
          effective(course.settings, s.overrides).cutoffMinutes * 60_000
  ).take(BATCH);
  return rows.map((s) => ({
    code: s.code,
    title: s.title,
    courseSlug: course.slug,
    firstStart: s.firstStart,
    lastEnd: s.lastEnd,
    timeZone: s.timeZone,
    available: Math.max(0, s.capacity - s.reserved),
    price: seatPrice(effective(course.settings, s.overrides)),
    meetings: [...s.meetings]
      .sort((a, b) => a.start - b.start)
      .map(({ start, end, location }) => ({ start, end, location })),
  }));
}
async function openCourses(ctx: QueryCtx) {
  return await filter(
    ctx.db
      .query("registrationCourses")
      .withIndex("by_publication", (q) => q.eq("publication", "published")),
    (c) => c.enrollmentOpen
  ).collect();
}
/**
 * The courses a marketing page is about and their upcoming classes, so the
 * page can embed live dates instead of linking out to a booking site.
 */
export const upcomingClasses = query({
  args: {
    slugs: v.array(v.string()),
    keywords: v.array(v.string()),
    exclude: v.optional(v.array(v.string())),
  },
  returns: v.object({
    courses: v.array(catalogCourse),
    sessions: v.array(upcomingSession),
  }),
  handler: async (ctx, args) => {
    const matched = (await openCourses(ctx)).filter((course) =>
      matchesCourse(course, args)
    );
    const upcoming = (
      await Promise.all(
        matched
          .filter((c) => c.delivery === "scheduled")
          .map((course) => openSessions(ctx, course))
      )
    )
      .flat()
      .sort((a, b) => a.firstStart - b.firstStart);
    return {
      courses: matched.map((c) => ({
        slug: c.slug,
        title: c.title,
        description: c.description,
        delivery: c.delivery,
        price: seatPrice(c.settings),
      })),
      sessions: upcoming,
    };
  },
});
/** Every published course and upcoming public class, for the sitemap. */
export const publicCatalog = query({
  args: {},
  returns: v.object({
    courses: v.array(catalogCourse),
    sessions: v.array(upcomingSession),
  }),
  handler: async (ctx) => {
    const templates = await openCourses(ctx);
    const upcoming = (
      await Promise.all(
        templates
          .filter((c) => c.delivery === "scheduled")
          .map((course) => openSessions(ctx, course))
      )
    )
      .flat()
      .sort((a, b) => a.firstStart - b.firstStart);
    return {
      courses: templates.map((c) => ({
        slug: c.slug,
        title: c.title,
        description: c.description,
        delivery: c.delivery,
        price: seatPrice(c.settings),
      })),
      sessions: upcoming,
    };
  },
});
export const selfPaced = query({
  args: {},
  returns: v.array(
    v.object({ slug: v.string(), title: v.string(), tuition: v.number() })
  ),
  handler: async (ctx) => {
    const matchingCourses = await ctx.db
      .query("registrationCourses")
      .withIndex("by_publication_and_delivery", (q) =>
        q.eq("publication", "published").eq("delivery", "self-paced")
      )
      .take(BATCH);
    return matchingCourses
      .filter((c) => c.enrollmentOpen)
      .map((c) => ({
        slug: c.slug,
        title: c.title,
        tuition:
          c.settings.tuition +
          c.settings.materials
            .filter((m) => m.policy !== "optional")
            .reduce((sum, m) => sum + m.cents, 0),
      }));
  },
});
