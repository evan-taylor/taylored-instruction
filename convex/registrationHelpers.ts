import { getAuthUserId } from "@convex-dev/auth/server";
import type { FilterBuilder, NamedTableInfo } from "convex/server";
import { ConvexError } from "convex/values";
import { ADMIN_EMAILS, isAdminEmail } from "../shared/adminEmails";
import {
  BATCH,
  effective,
  email,
  formatMoney,
  HOLD_MS,
} from "../shared/registration/domain";
import { defaultConfirmation } from "../shared/registration/email-defaults";
import { internal } from "./_generated/api";
import type { DataModel, Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { syncSeatInventory } from "./inventoryHelpers";
import { returnBalanceLines } from "./registrationBillingLedger";
import { releaseCredit, spendCredit } from "./registrationCreditLedger";
import { notifyStaffOfRegistration } from "./registrationStaffNotice";

/** Scheduled with the business transaction; retries of settlement do not create new events. */
export async function trackRegistrationOrder(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  event: string,
  properties: { payment_source?: string; reason?: string } = {}
) {
  if (!order.analytics) {
    return;
  }
  const [course, session] = await Promise.all([
    ctx.db.get(order.courseId),
    order.sessionId ? ctx.db.get(order.sessionId) : null,
  ]);
  const funnel: Record<string, string | number> = {
    registration_path: order.analytics.waitlistOffer
      ? "waitlist_offer"
      : "paid",
  };
  if (course) {
    funnel.course_slug = course.slug;
    funnel.offering_type = course.delivery;
    funnel.price_cents = effective(
      course.settings,
      session?.overrides ?? {}
    ).tuition;
  }
  if (session) {
    funnel.session_code = session.code;
  }
  await ctx.scheduler.runAfter(
    0,
    internal.registrationExternal.captureAnalytics,
    {
      event,
      analytics: order.analytics,
      properties: {
        order_id: order._id,
        course_id: order.courseId,
        ...(order.sessionId ? { class_session_id: order.sessionId } : {}),
        attendee_count: order.seats.length,
        total_cents: order.total,
        tax_cents: order.tax ?? 0,
        currency: order.currency,
        has_coupon: Boolean(order.couponId),
        ...(order.credit?.applied
          ? { credit_cents: order.credit.applied }
          : {}),
        ...funnel,
        ...(order.billingCodeId && order.organizationId
          ? {
              billing_code_id: order.billingCodeId,
              organization_id: order.organizationId,
            }
          : {}),
        ...(order.analytics.emailCampaign
          ? { email_campaign: order.analytics.emailCampaign }
          : {}),
        ...(order.analytics.emailSend
          ? { email_send: order.analytics.emailSend }
          : {}),
        ...properties,
      },
    }
  );
}

export async function staff(
  ctx: QueryCtx,
  sessionId?: Id<"registrationSessions">
) {
  const userId = await getAuthUserId(ctx);
  const user = userId ? await ctx.db.get(userId) : null;
  if (
    !(user && userId && user.email) ||
    user.emailVerificationTime === undefined
  ) {
    throw new ConvexError("Verified staff sign-in required");
  }
  if (isAdminEmail(user.email)) {
    return { userId, admin: true };
  }
  if (sessionId) {
    const session = await ctx.db.get(sessionId);
    const profile = await ctx.db
      .query("profiles")
      .withIndex("by_user", (q) => q.eq("userId", userId))
      .unique();
    if (
      profile?.isInstructor &&
      !profile.deactivatedAt &&
      session?.instructors.includes(userId)
    ) {
      return { userId, admin: false };
    }
  }
  throw new ConvexError("Forbidden");
}
export async function audit(
  ctx: MutationCtx,
  actor: string,
  action: string,
  entity: string,
  detail: string
) {
  await ctx.db.insert("registrationActivity", {
    actor,
    action,
    entity,
    detail,
    at: Date.now(),
  });
}
export async function rate(ctx: MutationCtx, key: string, limit = 10) {
  const row = await ctx.db
    .query("registrationRates")
    .withIndex("by_key", (q) => q.eq("key", key))
    .unique();
  const now = Date.now();
  if (row && row.until > now && row.count >= limit) {
    throw new ConvexError("Too many attempts. Try again later.");
  }
  if (row) {
    await ctx.db.patch(row._id, {
      count: row.until > now ? row.count + 1 : 1,
      until: row.until > now ? row.until : now + HOLD_MS,
    });
  } else {
    await ctx.db.insert("registrationRates", {
      key,
      count: 1,
      until: now + HOLD_MS,
    });
  }
}
export async function hash(value: string) {
  const bytes = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(bytes), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}
/**
 * The email the portal is scoped to: the signed-in account's verified
 * address. Students, purchasers, and staff all arrive the same way, so this
 * grants nothing beyond the registrations held under that email.
 */
export async function portalEmail(ctx: QueryCtx) {
  const id = await getAuthUserId(ctx);
  const user = id ? await ctx.db.get(id) : null;
  if (user?.email && user.emailVerificationTime !== undefined) {
    return email(user.email);
  }
  throw new ConvexError("Verified access required");
}
export async function offering(
  ctx: QueryCtx,
  courseId: Id<"registrationCourses">,
  sessionId?: Id<"registrationSessions">
) {
  const course = await ctx.db.get(courseId);
  const session = sessionId ? await ctx.db.get(sessionId) : null;
  if (
    !course ||
    (course.delivery === "scheduled" &&
      (!session || session.courseId !== courseId)) ||
    (course.delivery === "self-paced" && session)
  ) {
    throw new ConvexError("Offering not found");
  }
  return {
    course,
    session,
    config: effective(course.settings, session?.overrides ?? {}),
  };
}
export async function enqueue(
  ctx: MutationCtx,
  job: Omit<
    Doc<"registrationJobs">,
    "_id" | "_creationTime" | "state" | "attempts"
  >
) {
  const existing = await ctx.db
    .query("registrationJobs")
    .withIndex("by_key", (q) => q.eq("key", job.key))
    .unique();
  if (
    existing &&
    job.stepId &&
    !existing.staffCanceled &&
    (existing.state === "pending" || existing.state === "canceled")
  ) {
    await ctx.db.patch(existing._id, { ...job, state: "pending", attempts: 0 });
  }
  if (!existing) {
    await ctx.db.insert("registrationJobs", {
      ...job,
      state: "pending",
      attempts: 0,
    });
  }
}
/**
 * A checkout released before any payment or staff confirmation: the purchaser
 * started registering and never finished. Paid orders that are later canceled
 * keep settledAt and become settled or exception, never expired.
 */
export function isAbandonedOrder(
  order: Pick<
    Doc<"registrationOrders">,
    "status" | "settledAt" | "releasedBeforePayment"
  >
) {
  return (
    order.status === "expired" &&
    order.settledAt === undefined &&
    order.releasedBeforePayment === undefined
  );
}
/** isAbandonedOrder as a query filter, so paginated and limited reads stay full. */
export function notAbandonedOrder(
  q: FilterBuilder<NamedTableInfo<DataModel, "registrationOrders">>
) {
  return q.or(
    q.neq(q.field("status"), "expired"),
    q.neq(q.field("settledAt"), undefined),
    q.neq(q.field("releasedBeforePayment"), undefined)
  );
}
/** A seat canceled with its abandoned order; it was never a real enrollment. */
async function isAbandonedSeat(ctx: QueryCtx, seat: Doc<"registrationSeats">) {
  if (seat.state !== "canceled" || seat.settledAt !== undefined) {
    return false;
  }
  const order = await ctx.db.get(seat.orderId);
  return order !== null && isAbandonedOrder(order);
}
export async function withoutAbandonedSeats(
  ctx: QueryCtx,
  seats: Doc<"registrationSeats">[]
) {
  const abandoned = await Promise.all(
    seats.map((seat) => isAbandonedSeat(ctx, seat))
  );
  return seats.filter((_, index) => !abandoned[index]);
}
/** Cancels these seats and returns them to their session. */
async function returnSeats(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  seats: Doc<"registrationSeats">[]
) {
  await Promise.all(
    seats.map((seat) => ctx.db.patch(seat._id, { state: "canceled" }))
  );
  await seats.reduce(async (before, seat) => {
    await before;
    await syncSeatInventory(ctx, seat._id);
  }, Promise.resolve());
  const session = order.sessionId ? await ctx.db.get(order.sessionId) : null;
  if (session) {
    await ctx.db.patch(session._id, {
      reserved: session.reserved - seats.length,
    });
    await ctx.scheduler.runAfter(0, internal.registrationWaitlist.advance, {
      sessionId: session._id,
    });
  }
}

/** Gives back the coupon uses an order reserved but never consumed. */
async function returnCouponUses(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">
) {
  const coupon = order.couponId ? await ctx.db.get(order.couponId) : null;
  if (coupon) {
    await ctx.db.patch(coupon._id, {
      reserved: coupon.reserved - order.couponUses,
    });
  }
}

/**
 * Access released before payment stays with its attendees, but anyone still
 * held on an order that can't settle gives their seat back.
 */
async function releaseHeldSeats(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">
) {
  const seats = await ctx.db
    .query("registrationSeats")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .collect();
  await returnSeats(
    ctx,
    order,
    seats.filter((seat) => seat.state === "held")
  );
  await returnCouponUses(ctx, order);
}

/** Tells staff a late payment used a coupon whose uses went back to others. */
async function lateCouponNote(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">
) {
  const coupon =
    order.status === "expired" && order.couponUses > 0 && order.couponId
      ? await ctx.db.get(order.couponId)
      : null;
  if (!coupon) {
    return "";
  }
  const discount = order.seats
    .flatMap((seat) => seat.lines)
    .reduce((sum, line) => sum + line.discount, 0);
  const counted = coupon.reserved + coupon.consumed;
  const over = Math.min(
    order.couponUses,
    Math.max(0, counted + order.couponUses - coupon.limit)
  );
  const uses = (count: number) => (count === 1 ? "1 use" : `${count} uses`);
  return `. Coupon ${coupon.code} took ${formatMoney(discount)} off this payment, but its ${uses(order.couponUses)} went back to the coupon when the hold lapsed and ${order.couponUses === 1 ? "isn't" : "aren't"} counted: ${counted} of ${coupon.limit} were taken when the payment arrived, ${over ? `so this is ${uses(over)} over the limit` : "so there was still room for it then"}`;
}

export async function release(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  reason: string
) {
  if (order.status !== "hold" && order.status !== "unpaid") {
    return;
  }
  const seats = await ctx.db
    .query("registrationSeats")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .collect();
  const active = seats.filter(
    (seat) => seat.state === "held" || seat.state === "active"
  );
  await returnSeats(ctx, order, active);
  await returnCouponUses(ctx, order);
  const invoices = await ctx.db
    .query("registrationInvoices")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .collect();
  await Promise.all(
    invoices
      .filter((i) => i.status === "open" || i.status === "draft")
      .map(async (invoice) => {
        await ctx.db.patch(invoice._id, {
          status: "void",
          voidedAt: Date.now(),
        });
        if (invoice.stripeInvoiceId) {
          await ctx.scheduler.runAfter(
            0,
            internal.registrationInvoiceActions.closeRemote,
            { id: invoice._id, attempt: 0 }
          );
        }
      })
  );
  await ctx.db.patch(order._id, { status: "expired", error: reason });
  await releaseCredit(ctx, order, reason);
  await returnBalanceLines(ctx, order);
  await trackRegistrationOrder(ctx, order, "registration_released", {
    reason:
      reason === "Checkout abandoned by purchaser"
        ? "abandoned"
        : "expired_or_released",
  });
  if (order.stripeSession) {
    await ctx.scheduler.runAfter(
      0,
      internal.registrationExternal.expireCheckout,
      { session: order.stripeSession, attempt: 0 }
    );
  }
}
/**
 * The code bank a seat draws from: one session's links for a per-session
 * material, otherwise the material's shared pool (no session). Links pasted
 * by hand have no bank but still belong to the student's session.
 */
function bankSession(
  material: Doc<"registrationMaterials">,
  sessionId: Id<"registrationSessions"> | undefined
) {
  return material.kind === "keycode" &&
    (material.perSession || material.manualProvider)
    ? sessionId
    : undefined;
}
export async function nextCode(
  ctx: QueryCtx,
  materialId: Id<"registrationMaterials">,
  sessionId: Id<"registrationSessions"> | undefined
) {
  return await ctx.db
    .query("registrationCodes")
    .withIndex("by_materialId_and_sessionId_and_state", (q) =>
      q
        .eq("materialId", materialId)
        .eq("sessionId", sessionId)
        .eq("state", "available")
    )
    .first();
}
/** Current fulfillment only; removed materials remain in audit history. */
export async function activeSeatMaterials(
  ctx: QueryCtx,
  seatId: Id<"registrationSeats">
) {
  const pages = await Promise.all(
    (["pending", "ready", "fulfilled"] as const).map((state) =>
      ctx.db
        .query("registrationEntitlements")
        .withIndex("by_seatId_and_state", (q) =>
          q.eq("seatId", seatId).eq("state", state)
        )
        .take(BATCH)
    )
  );
  return pages.flat();
}

/**
 * A link material always opens its current URL, so replacing an expired link
 * reaches everyone who already has it. Keycodes and links pasted by hand
 * belong to one person and stay as assigned.
 */
export async function withCurrentLink(
  ctx: QueryCtx,
  entitlement: Doc<"registrationEntitlements">
) {
  if (entitlement.kind !== "link") {
    return entitlement;
  }
  const material = await ctx.db.get(entitlement.materialId);
  return { ...entitlement, url: material?.url ?? entitlement.url };
}

/** Where a material opens: its stored file, or its link. */
export async function entitlementUrl(
  ctx: QueryCtx,
  entitlement: Doc<"registrationEntitlements">
) {
  if (entitlement.storageId) {
    return await ctx.storage.getUrl(entitlement.storageId);
  }
  return (await withCurrentLink(ctx, entitlement)).url ?? null;
}

/** Older material mail jobs recorded their entitlement only in the dedupe key. */
export function materialJobEntitlementId(
  ctx: QueryCtx,
  job: Doc<"registrationJobs">
) {
  if (job.entitlementId) {
    return job.entitlementId;
  }
  const [kind, id] = job.key.split(":");
  return id && (kind === "assigned" || kind === "material")
    ? ctx.db.normalizeId("registrationEntitlements", id)
    : null;
}

export async function grantMaterial(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats">,
  attachment: Doc<"registrationSeats">["snapshot"]["materials"][number],
  notify = true,
  silent = false
) {
  const [sameMaterial, sameAttachment] = await Promise.all([
    ctx.db
      .query("registrationEntitlements")
      .withIndex("by_seatId_and_materialId", (q) =>
        q.eq("seatId", seat._id).eq("materialId", attachment.materialId)
      )
      .take(100),
    ctx.db
      .query("registrationEntitlements")
      .withIndex("by_seatId_and_attachmentId", (q) =>
        q.eq("seatId", seat._id).eq("attachmentId", attachment.id)
      )
      .take(100),
  ]);
  if (sameMaterial.length === 100 || sameAttachment.length === 100) {
    throw new ConvexError("Material history requires reconciliation");
  }
  if (
    [...sameMaterial, ...sameAttachment].some(
      (item) => item.state !== "canceled"
    )
  ) {
    return;
  }
  const material = await ctx.db.get(attachment.materialId);
  if (!(material && seat.settledAt)) {
    return;
  }
  const sessionId = bankSession(material, seat.sessionId);
  const id = await ctx.db.insert("registrationEntitlements", {
    seatId: seat._id,
    materialId: material._id,
    attachmentId: attachment.id,
    title: material.title,
    version: material.version,
    kind: material.kind,
    instructions: material.instructions,
    url: material.url,
    storageId: material.storageId,
    paidAt: seat.settledAt,
    state:
      material.kind === "keycode" || material.kind === "physical"
        ? "pending"
        : "ready",
    sessionId,
    manualProvider:
      material.kind === "keycode" ? material.manualProvider : undefined,
  });
  if (
    notify &&
    !silent &&
    material.kind !== "keycode" &&
    material.kind !== "physical"
  ) {
    await enqueue(ctx, {
      key: `material:${id}`,
      kind: "email",
      recipient: seat.email,
      subject: `Material available: ${material.title}`,
      body: "Your course material is available in your secure portal.",
      due: Date.now(),
      seatId: seat._id,
      entitlementId: id,
    });
  }
  if (material.kind === "keycode" && !material.manualProvider) {
    await fulfillKeycode(
      ctx,
      seat,
      material,
      id,
      sessionId,
      notify && !silent,
      silent
    );
  }
}
/** Assigns a code now if this seat is next in its bank, else reports a shortage. */
async function fulfillKeycode(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats">,
  material: Doc<"registrationMaterials">,
  id: Id<"registrationEntitlements">,
  sessionId: Id<"registrationSessions"> | undefined,
  notify: boolean,
  silent: boolean
) {
  const code = await nextCode(ctx, material._id, sessionId);
  const firstPending = await ctx.db
    .query("registrationEntitlements")
    .withIndex("by_materialId_and_sessionId_and_state_and_paidAt", (q) =>
      q
        .eq("materialId", material._id)
        .eq("sessionId", sessionId)
        .eq("state", "pending")
    )
    .first();
  if (code && firstPending?._id === id) {
    await assignCode(ctx, id, code, "system", "settlement", false, notify);
    return;
  }
  if (code) {
    await ctx.scheduler.runAfter(0, internal.registrationOperations.restock, {
      materialId: material._id,
      sessionId,
    });
  }
  const session = sessionId ? await ctx.db.get(sessionId) : null;
  if (!silent) {
    await enqueue(ctx, {
      key: `shortage:${id}`,
      kind: "shortage",
      recipient: seat.email,
      subject: `Material pending: ${material.title}`,
      body: "Your registration is confirmed. Please contact Taylored Instruction for your missing keycode. Other available materials are in your portal.",
      due: Date.now(),
      seatId: seat._id,
      entitlementId: id,
    });
  }
  await enqueue(ctx, {
    key: `admin-shortage:${id}`,
    kind: "admin-shortage",
    recipient: process.env.REGISTRATION_ADMIN_EMAIL ?? ADMIN_EMAILS[0],
    subject: session
      ? `Keycode links needed: ${session.title}`
      : "Keycode inventory shortage",
    body: `${seat.name} (${seat.email}), order ${seat.orderId}, material ${material.title} needs fulfillment.${session ? ` Load this session's links on its Keycodes tab (session ${session.code}).` : ""}`,
    due: Date.now(),
    seatId: seat._id,
    entitlementId: id,
  });
}
export async function assignCode(
  ctx: MutationCtx,
  entitlementId: Id<"registrationEntitlements">,
  code: Doc<"registrationCodes">,
  actor: string,
  reason: string,
  replace = false,
  notify = true
) {
  const entitlement = await ctx.db.get(entitlementId);
  if (entitlement && code.sessionId !== entitlement.sessionId) {
    throw new ConvexError(
      "This link belongs to a different session's bank than the student"
    );
  }
  if (
    !entitlement ||
    code.state !== "available" ||
    code.materialId !== entitlement.materialId ||
    entitlement.state === "canceled" ||
    (entitlement.codeId !== undefined && !replace)
  ) {
    throw new ConvexError("Code unavailable or wrong inventory");
  }
  const seat = await ctx.db.get(entitlement.seatId);
  const session = seat?.sessionId ? await ctx.db.get(seat.sessionId) : null;
  if (
    !seat?.settledAt ||
    seat.state !== "active" ||
    session?.state === "canceled"
  ) {
    throw new ConvexError(
      "Code assignment requires an active paid registration"
    );
  }
  const material = await ctx.db.get(code.materialId);
  if (material) {
    await ctx.db.patch(material._id, {
      availableCount: Math.max(0, (material.availableCount ?? 0) - 1),
      assignedCount: (material.assignedCount ?? 0) + 1,
    });
  }
  await ctx.db.patch(code._id, { state: "assigned", entitlementId });
  await ctx.db.patch(entitlementId, {
    state: "ready",
    codeId: code._id,
    url: code.url,
  });
  if (notify) {
    await enqueue(ctx, {
      key: `assigned:${entitlementId}:${code._id}`,
      kind: "email",
      recipient: seat.email,
      subject: replace
        ? "Your replacement course code is ready"
        : "Your course material is ready",
      body: "Your course code is available in your secure registration portal.",
      due: Date.now(),
      seatId: seat._id,
      entitlementId,
    });
  }
  await ctx.db.insert("registrationAssignments", {
    entitlementId,
    codeId: code._id,
    actor,
    reason,
    at: Date.now(),
  });
}
export async function scheduleEmails(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats">,
  session: Doc<"registrationSessions"> | null,
  config: Doc<"registrationCourses">["settings"],
  initialRegistration = false
) {
  const previousJobs = await ctx.db
    .query("registrationJobs")
    .withIndex("by_seatId_and_state", (q) =>
      q.eq("seatId", seat._id).eq("state", "pending")
    )
    .take(100);
  await Promise.all(
    previousJobs
      .filter((job) => job.stepId)
      .map((job) => ctx.db.patch(job._id, { state: "canceled" }))
  );
  await Promise.all(
    config.emails.map(async (step) => {
      const [sent, canceled] = await Promise.all([
        ctx.db
          .query("registrationJobs")
          .withIndex("by_seatId_and_stepId_and_state", (q) =>
            q.eq("seatId", seat._id).eq("stepId", step.id).eq("state", "sent")
          )
          .first(),
        ctx.db
          .query("registrationJobs")
          .withIndex("by_seatId_and_stepId_and_state", (q) =>
            q
              .eq("seatId", seat._id)
              .eq("stepId", step.id)
              .eq("state", "canceled")
          )
          .take(100),
      ]);
      if (sent || canceled.some((job) => job.staffCanceled)) {
        return;
      }
      const anchor = {
        registration: seat.settledAt,
        first: session?.firstStart,
        last: session?.lastEnd,
      }[step.anchor];
      if (anchor === undefined) {
        return;
      }
      const due = anchor + step.offsetMinutes * 60_000;
      const pending = previousJobs.some((job) => job.stepId === step.id);
      if (
        due < Date.now() &&
        !(pending || (step.anchor === "registration" && initialRegistration))
      ) {
        return;
      }
      await enqueue(ctx, {
        key: `step:${seat._id}:${step.id}:${session?.revision ?? 0}`,
        kind: "email",
        recipient: seat.email,
        subject: step.subject,
        body: step.body,
        due,
        seatId: seat._id,
        sessionId: session?._id,
        stepId: step.id,
        scheduleRevision: session?.revision,
        onlyMissingCertificate: step.onlyMissingCertificate ?? false,
      });
    })
  );
}
/**
 * Confirms one attendee: grants their materials through the normal
 * fulfillment path and queues the confirmation and scheduled emails.
 * Settlement and release-before-payment share it so each runs at most once.
 */
export async function activateSeat(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats">,
  session: Doc<"registrationSessions"> | null,
  config: Doc<"registrationCourses">["settings"],
  now: number,
  notify = true
) {
  await ctx.db.patch(seat._id, { state: "active", settledAt: now });
  const active = { ...seat, state: "active" as const, settledAt: now };
  await seat.snapshot.materials.reduce(async (before, attachment) => {
    await before;
    // The confirmation includes every material ready at signup.
    await grantMaterial(ctx, active, attachment, false, !notify);
  }, Promise.resolve());
  await syncSeatInventory(ctx, seat._id);
  if (notify) {
    const confirmation =
      config.confirmationEmail ?? defaultConfirmation(!session);
    await enqueue(ctx, {
      key: `confirmation:${seat._id}`,
      kind: "email",
      recipient: seat.email,
      subject: confirmation.subject,
      body: confirmation.body,
      due: now,
      seatId: seat._id,
      sessionId: session?._id,
    });
  }
  await scheduleEmails(ctx, active, session, config, true);
}
export async function settle(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  source: string,
  paymentIntent?: string,
  paidAt = Date.now(),
  notify = true
) {
  if (order.status === "settled") {
    return;
  }
  if (order.status !== "hold" && order.status !== "unpaid") {
    await ctx.db.patch(order._id, {
      status: "exception",
      paymentIntent,
      source,
      settledAt: Date.now(),
      error: `Payment arrived after reservation release; reconcile or refund without overbooking${await lateCouponNote(ctx, order)}`,
    });
    await trackRegistrationOrder(ctx, order, "registration_payment_exception", {
      reason: "reservation_released",
      payment_source: source,
    });
    return;
  }
  if (order.materialSeatId) {
    await settleMaterialOrder(ctx, order, source, paymentIntent, notify);
    return;
  }
  if (order.organizationBalance) {
    await ctx.db.patch(order._id, {
      status: "settled",
      settledAt: Date.now(),
      source,
      paymentIntent,
    });
    await audit(ctx, "system", "settled", order._id, source);
    return;
  }
  const { course, session, config } = await offering(
    ctx,
    order.courseId,
    order.sessionId
  );
  const coupon = order.couponId ? await ctx.db.get(order.couponId) : null;
  if (
    session?.state === "canceled" ||
    coupon?.disabled ||
    (source.startsWith("stripe-") &&
      session &&
      paidAt >= session.firstStart - config.cutoffMinutes * 60_000) ||
    (!course.enrollmentOpen &&
      source !== "staff-free" &&
      source !== "offline" &&
      source !== "waived" &&
      source !== "transfer" &&
      source !== "invoice")
  ) {
    if (order.releasedBeforePayment) {
      await releaseHeldSeats(ctx, order);
    } else {
      await release(ctx, order, "Session canceled");
    }
    await ctx.db.patch(order._id, {
      status: "exception",
      paymentIntent,
      source,
      settledAt: Date.now(),
      error:
        "Payment for canceled or disabled offering/coupon requires reconciliation",
    });
    await trackRegistrationOrder(ctx, order, "registration_payment_exception", {
      reason: "offering_unavailable",
      payment_source: source,
    });
    return;
  }
  const now = Date.now();
  await ctx.db.patch(order._id, {
    status: "settled",
    settledAt: now,
    source,
    paymentIntent,
  });
  await spendCredit(ctx, order);
  if (order.couponId) {
    const settledCoupon = await ctx.db.get(order.couponId);
    if (settledCoupon) {
      await ctx.db.patch(settledCoupon._id, {
        reserved: settledCoupon.reserved - order.couponUses,
        consumed: settledCoupon.consumed + order.couponUses,
      });
    }
  }
  const seats = await ctx.db
    .query("registrationSeats")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .collect();
  await seats.reduce(async (previous, seat) => {
    await previous;
    // Seats released before payment already have their access and emails.
    if (seat.state === "active" && seat.settledAt) {
      return;
    }
    await activateSeat(ctx, seat, session, config, now, notify);
  }, Promise.resolve());
  if (notify) {
    await enqueueReceipt(ctx, order, now);
  }
  await notifyStaffOfRegistration(ctx, order, source, now);
  await trackRegistrationOrder(ctx, order, "registration_settled", {
    payment_source: source,
  });
  await audit(ctx, "system", "settled", order._id, source);
}

/** Nothing was charged and no organization covers it, so there is nothing to receipt. */
export function isFreeOrder(
  order: Pick<Doc<"registrationOrders">, "total" | "tax" | "billedTo">
) {
  return order.total === 0 && !order.tax && !order.billedTo;
}

/**
 * Paid orders get a receipt. A $0 order gets no receipt: the purchaser gets an
 * order confirmation, unless they're an attendee and already get one.
 */
async function enqueueReceipt(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  now: number
) {
  if (isFreeOrder(order)) {
    const purchaser = order.purchaser.toLowerCase();
    if (order.seats.some((s) => s.attendee.email.toLowerCase() === purchaser)) {
      return;
    }
    await enqueue(ctx, {
      key: `order-confirmation:${order._id}`,
      kind: "email",
      recipient: order.purchaser,
      subject: `Registration confirmed: ${order.title}`,
      body: "Your registration is confirmed. No payment was needed.\nEach attendee gets their own email with class details.",
      due: now,
    });
    return;
  }
  const attendees = order.seats.map((s) => s.attendee.name).join(", ");
  await enqueue(ctx, {
    key: `receipt:${order._id}`,
    kind: "email",
    recipient: order.purchaser,
    subject: `Receipt: ${order.title}`,
    body: order.billedTo
      ? `Your registration is covered by ${order.billedTo}. Nothing is due from you. Attendees: ${attendees}. Request secure purchaser access to view your order.`
      : receiptBody(order, attendees),
    due: now,
  });
}

function receiptBody(order: Doc<"registrationOrders">, attendees: string) {
  const credit = order.credit?.applied
    ? ` Paid with account credit: USD ${(order.credit.applied / 100).toFixed(2)}.`
    : "";
  return `Payment recorded: USD ${((order.total + (order.tax ?? 0)) / 100).toFixed(2)}${order.tax ? ` (includes USD ${(order.tax / 100).toFixed(2)} sales tax)` : ""}.${credit} Attendees: ${attendees}. Request secure purchaser access to view your order.`;
}

async function settleMaterialOrder(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  source: string,
  paymentIntent: string | undefined,
  notify: boolean
) {
  const seat = order.materialSeatId
    ? await ctx.db.get(order.materialSeatId)
    : null;
  const parent = order.parentOrderId
    ? await ctx.db.get(order.parentOrderId)
    : null;
  const [purchase] = order.seats;
  const session = seat?.sessionId ? await ctx.db.get(seat.sessionId) : null;
  const now = Date.now();
  if (
    seat?.state !== "active" ||
    !seat.settledAt ||
    !parent ||
    !purchase ||
    seat.orderId !== parent._id ||
    (seat.sessionId && (!session || session.state === "canceled"))
  ) {
    await ctx.db.patch(order._id, {
      status: "exception",
      settledAt: now,
      source,
      paymentIntent,
      error:
        "Material payment received after the registration changed; reconcile or refund this payment",
    });
    await releaseCredit(ctx, order, "Materials could not be added");
    return;
  }
  if (
    purchase.materials.some((item) =>
      seat.snapshot.materials.some(
        (current) => current.materialId === item.materialId
      )
    )
  ) {
    await ctx.db.patch(order._id, {
      status: "exception",
      settledAt: now,
      source,
      paymentIntent,
      error: "Material already present; reconcile or refund duplicate payment",
    });
    await releaseCredit(ctx, order, "Materials were already present");
    return;
  }
  await ctx.db.patch(order._id, {
    status: "settled",
    settledAt: now,
    source,
    paymentIntent,
  });
  await spendCredit(ctx, order);
  await ctx.db.patch(seat._id, {
    snapshot: {
      ...seat.snapshot,
      materials: [...seat.snapshot.materials, ...purchase.materials],
    },
    excludedMaterialIds: (seat.excludedMaterialIds ?? []).filter(
      (id) => !purchase.materials.some((item) => item.materialId === id)
    ),
  });
  await ctx.db.patch(parent._id, {
    materialRevision: (parent.materialRevision ?? 0) + 1,
  });
  await purchase.materials.reduce(async (previous, attachment) => {
    await previous;
    await grantMaterial(
      ctx,
      { ...seat, settledAt: now },
      attachment,
      notify,
      !notify
    );
  }, Promise.resolve());
  await syncSeatInventory(ctx, seat._id);
  if (notify && order.total + (order.tax ?? 0) > 0) {
    await enqueue(ctx, {
      key: `receipt:${order._id}`,
      kind: "email",
      recipient: order.purchaser,
      subject: `Receipt: ${order.title}`,
      body: `Material balance settled: USD ${((order.total + (order.tax ?? 0)) / 100).toFixed(2)}. View materials in your registration portal.`,
      due: now,
    });
  }
  await trackRegistrationOrder(ctx, order, "registration_settled", {
    payment_source: source,
  });
  await audit(ctx, "system", "materials-settled", parent._id, order._id);
}

/** Resolve both current share links and links distributed before shortening. */
export async function sessionByCode(ctx: QueryCtx, code: string) {
  const current = await ctx.db
    .query("registrationSessions")
    .withIndex("by_code", (q) => q.eq("code", code))
    .unique();
  return (
    current ??
    (await ctx.db
      .query("registrationSessions")
      .withIndex("by_legacyCode", (q) => q.eq("legacyCode", code))
      .unique())
  );
}

export async function newSessionCode(ctx: MutationCtx) {
  const code = crypto.randomUUID().replaceAll("-", "").slice(0, 10);
  if (await sessionByCode(ctx, code)) {
    throw new ConvexError("Please retry creating the session link");
  }
  return code;
}
