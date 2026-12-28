import { v } from "convex/values";
import { BUSINESS } from "../lib/business";
import { registrationEmailCampaign } from "../shared/email-attribution";
import { analyticsContext } from "../shared/registration/analytics-validator";
import {
  classRequestMailValidator,
  timeframeLabel,
} from "../shared/registration/class-interest";
import {
  type CreditMail,
  creditMailValidator,
  creditSubject,
  formatExpiry,
} from "../shared/registration/credit";
import {
  BATCH,
  effective,
  formatMoney,
  orderReference,
} from "../shared/registration/domain";
import { calendar, formatSchedule } from "../shared/registration/schedule";
import { staffNoticeMailValidator } from "../shared/registration/staff-notice";
import {
  businessDate,
  certificateCourseTitle,
} from "../shared/registration/student-certificates";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation, internalQuery } from "./_generated/server";
import { preferenceToken } from "./emailPreferences";
import { certificateStatus } from "./registrationCertificates";
import { live } from "./registrationCreditLedger";
import {
  activeSeatMaterials,
  hash,
  materialJobEntitlementId,
} from "./registrationHelpers";
import { ONLINE_ACCESS_JOB } from "./registrationOnlineAccess";
import { citedAcknowledgement, policyEmailNotice } from "./registrationPolicy";
import { recoverySkipReason } from "./registrationRecovery";
import {
  STAFF_NOTICE_JOB,
  staffNoticeLinks,
  staffNoticeMail,
} from "./registrationStaffNotice";
import { registered } from "./registrationWaitlist";
import { certificateAgency } from "./studentCertificateSchema";
import { reminderBlocked } from "./studentCertificates";

/** How a total split between account credit and a card. */
function creditDetails(order: Doc<"registrationOrders">) {
  if (!order.credit?.applied) {
    return [];
  }
  return [
    {
      label: "Paid with account credit",
      value: formatMoney(order.credit.applied),
    },
    ...(order.credit.due
      ? [{ label: "Paid by card", value: formatMoney(order.credit.due) }]
      : []),
  ];
}

function billingDetails(
  order: Doc<"registrationOrders"> | null,
  invoice: Doc<"registrationInvoices"> | null
) {
  const details: { label: string; value: string }[] = [];
  if (order) {
    const waived = order.source === "waived";
    const tax = waived ? 0 : (invoice?.tax ?? order.tax ?? 0);
    if (waived) {
      details.push({
        label: "Payment waived",
        value: formatMoney(order.total),
      });
    }
    details.push(
      { label: "Subtotal", value: formatMoney(order.total) },
      { label: "Sales tax", value: formatMoney(tax) },
      {
        label: invoice ? "Invoice total" : "Total paid",
        value: formatMoney(waived ? 0 : order.total + tax),
      },
      ...creditDetails(order),
      {
        label: "Attendees",
        value: order.seats.map((s) => s.attendee.name).join("\n"),
      }
    );
  }
  if (invoice) {
    details.push(
      { label: "Invoice number", value: invoice.number },
      {
        label: "Due date",
        value: new Date(invoice.dueAt).toLocaleDateString("en-US", {
          dateStyle: "long",
          timeZone: "America/Los_Angeles",
        }),
      },
      { label: "Bill to", value: invoice.billToName }
    );
    if (invoice.poNumber) {
      details.push({ label: "Purchase order", value: invoice.poNumber });
    }
  }
  return details;
}
function messageBody(
  job: Doc<"registrationJobs">,
  kind: string | undefined,
  invoice: Doc<"registrationInvoices"> | null
) {
  const categories: Record<string, string> = {
    receipt: "Payment receipt",
    "payment-request": "Payment requested",
    confirmation: "Registration confirmed",
    "order-confirmation": "Registration confirmed",
    invoice: "Invoice",
    "invoice-reminder": "Payment reminder",
    "shop-receipt": "Order receipt",
    "shop-codes": "Your keycodes",
    "shop-shipping-amount": "Shipping charge",
    "shop-shipping-paid": "Shipping receipt",
    "shop-shipping-link": "Shipping payment needed",
    "shop-shipping-waived": "Free shipping",
    "shop-shipped": "Order shipped",
    "shop-shortage": "Keycodes needed",
    "class-interest": "Class request",
    "class-interest-received": "Class request received",
    "class-open": "Class now open",
  };
  const category = categories[kind ?? ""] ?? "Your training";
  let { body } = job;
  if (kind === "receipt") {
    body =
      "Thank you for your payment. Keep this receipt for your records.\nClass details and materials are sent separately to each attendee.";
  }
  if (kind === "invoice" && invoice) {
    body = `Hello ${invoice.billToName}, your training invoice is ready.\nView the itemized invoice, download a PDF, or pay securely online using the button below.${invoice.notes ? `\n${invoice.notes}` : ""}`;
  }
  return { category, body };
}
/**
 * The order behind a job. Receipts and invoices bill it; an attendee's
 * confirmation only cites its policy, so it never shows the order's billing.
 */
async function jobOrder(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  seat: Doc<"registrationSeats"> | null
) {
  const [kind, reference] = job.key.split(":");
  const invoiceId =
    (kind === "invoice" || kind === "invoice-reminder") && reference
      ? ctx.db.normalizeId("registrationInvoices", reference)
      : null;
  const invoice = invoiceId ? await ctx.db.get(invoiceId) : null;
  const receiptId =
    kind === "receipt" && reference
      ? ctx.db.normalizeId("registrationOrders", reference)
      : null;
  const billingOrderId = invoice?.orderId ?? receiptId;
  const confirmedOrderId =
    kind === "order-confirmation" && reference
      ? ctx.db.normalizeId("registrationOrders", reference)
      : null;
  const orderId =
    billingOrderId ??
    confirmedOrderId ??
    (kind === "confirmation" ? seat?.orderId : undefined);
  const order = orderId ? await ctx.db.get(orderId) : null;
  return { invoice, order, billing: Boolean(billingOrderId) };
}

/** Receipts for orders nobody paid for say why instead of thanking for payment. */
function receiptMessage(
  kind: string | undefined,
  order: Doc<"registrationOrders"> | null
) {
  if (kind !== "receipt") {
    return null;
  }
  if (order?.source === "waived") {
    return {
      category: "Payment waived",
      body: "Your training payment has been waived. No payment was collected. Keep this confirmation for your records.",
    };
  }
  if (order?.source === "credit") {
    return {
      category: "Payment receipt",
      body: "Your account credit covered this order, so nothing was charged to a card. Keep this receipt for your records.\nClass details and materials are sent separately to each attendee.",
    };
  }
  if (order?.billedTo) {
    return {
      category: "Registration confirmed",
      body: `Your registration is covered by ${order.billedTo}. Nothing is due from you. Keep this confirmation for your records.\nClass details and materials are sent separately to each attendee.`,
    };
  }
  return null;
}

/** A $0 order's attendees and, for a class, when and where it meets. */
async function orderConfirmationDetails(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">
) {
  const session = order.sessionId ? await ctx.db.get(order.sessionId) : null;
  return [
    {
      label: "Attendees",
      value: order.seats.map((s) => s.attendee.name).join("\n"),
    },
    ...(session
      ? [{ label: "Dates and location", value: publicSchedule(session) }]
      : []),
  ];
}

async function messageContext(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  seat: Doc<"registrationSeats"> | null,
  session: Doc<"registrationSessions"> | null
) {
  const [kind] = job.key.split(":");
  const { invoice, order, billing } = await jobOrder(ctx, job, seat);
  const course = seat ? await ctx.db.get(seat.courseId) : null;
  const title =
    session?.title ?? course?.title ?? order?.title ?? "Taylored Instruction";
  const details: { label: string; value: string }[] = [];
  if (title !== "Taylored Instruction") {
    details.push({ label: "Course", value: title });
  }
  if (seat) {
    details.push({ label: "Attendee", value: seat.name });
    if (course?.delivery === "self-paced") {
      details.push({
        label: "Format",
        value: "Self-paced · start on your schedule",
      });
    }
  }
  details.push(...billingDetails(billing ? order : null, invoice));
  if (kind === "order-confirmation" && order) {
    details.push(...(await orderConfirmationDetails(ctx, order)));
  }
  const message =
    receiptMessage(kind, order) ?? messageBody(job, kind, invoice);
  const paid =
    kind === "receipt" && order ? await paidReceipt(ctx, order) : null;
  details.push(...(paid?.details ?? []));
  const policy = order ? await policyNotice(ctx, job, order) : null;
  return {
    title,
    details,
    ...message,
    ...(paid?.secondary ? { secondary: paid.secondary } : {}),
    ...(policy ? { policy } : {}),
  };
}

const SELLER = [
  BUSINESS.legalName,
  BUSINESS.address.streetAddress,
  `${BUSINESS.address.locality}, ${BUSINESS.address.region} ${BUSINESS.address.postalCode}`,
].join("\n");

function itemRows(order: Doc<"registrationOrders">) {
  const named = order.seats.length > 1;
  return order.seats.flatMap((seat) =>
    seat.lines.map(
      (line) =>
        `${line.title}${named ? ` (${seat.attendee.name})` : ""}: ${formatMoney(line.cents)}`
    )
  );
}

async function paymentSource(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">
) {
  if (order.paymentReceipt?.url) {
    return {
      method: order.paymentReceipt.method,
      secondary: {
        lead: "Stripe also keeps a copy of this payment.",
        label: "View your Stripe receipt",
        url: order.paymentReceipt.url,
      },
    };
  }
  const invoices = await ctx.db
    .query("registrationInvoices")
    .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
    .take(20);
  const invoice = invoices.find(
    (i) => i.status === "paid" && i.method === "stripe" && i.hostedUrl
  );
  return {
    method:
      order.paymentReceipt?.method ??
      (invoice ? `Invoice ${invoice.number}` : undefined),
    secondary: invoice?.hostedUrl
      ? {
          lead: "Your paid invoice and its PDF stay available from Stripe.",
          label: "View your paid invoice",
          url: invoice.hostedUrl,
        }
      : undefined,
  };
}

/**
 * What a paid receipt adds: the items, coupon, when and how it was paid, the
 * order reference, and who sold it. Waived and covered orders aren't receipts.
 */
async function paidReceipt(ctx: MutationCtx, order: Doc<"registrationOrders">) {
  if (order.source === "waived" || order.billedTo) {
    return null;
  }
  const details = [{ label: "Items", value: itemRows(order).join("\n") }];
  const discount = order.seats
    .flatMap((seat) => seat.lines)
    .reduce((sum, line) => sum + line.discount, 0);
  const coupon = order.couponId ? await ctx.db.get(order.couponId) : null;
  if (discount > 0) {
    details.push({
      label: coupon ? "Coupon" : "Credit",
      value: `${coupon ? `${coupon.code} ` : ""}−${formatMoney(discount)}`,
    });
  }
  const paidAt = order.paymentReceipt?.paidAt ?? order.settledAt;
  if (paidAt) {
    details.push({
      label: "Paid on",
      value: new Date(paidAt).toLocaleDateString("en-US", {
        dateStyle: "long",
        timeZone: "America/Los_Angeles",
      }),
    });
  }
  const source = await paymentSource(ctx, order);
  if (source.method) {
    details.push({ label: "Payment method", value: source.method });
  }
  details.push(
    { label: "Order reference", value: orderReference(order._id) },
    { label: "Sold by", value: SELLER }
  );
  return { details, secondary: source.secondary };
}

/** Only the purchaser agreed; anyone else is told the policy applies. */
async function policyNotice(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  order: Doc<"registrationOrders">
) {
  const acknowledgement = await citedAcknowledgement(ctx, order._id);
  if (!acknowledgement) {
    return null;
  }
  const agreedByRecipient =
    job.recipient.toLowerCase() === order.purchaser.toLowerCase();
  return policyEmailNotice(
    agreedByRecipient
      ? acknowledgement
      : { ...acknowledgement, kind: "disclosed" }
  );
}

async function dueJobs(ctx: QueryCtx, limit: number) {
  const pending = await ctx.db
    .query("registrationJobs")
    .withIndex("by_state_and_due", (q) =>
      q.eq("state", "pending").lte("due", Date.now())
    )
    .take(limit);
  const abandoned = await ctx.db
    .query("registrationJobs")
    .withIndex("by_state_and_due", (q) =>
      q.eq("state", "sending").lte("due", Date.now() - 300_000)
    )
    .take(limit);
  return [...pending, ...abandoned].map((j) => j._id);
}
export const due = internalQuery({
  args: {},
  returns: v.array(v.id("registrationJobs")),
  handler: async (ctx) => await dueJobs(ctx, BATCH),
});
/**
 * Cron entry for the outbox. Starts the Node sender only when mail is due, so
 * an idle minute costs one indexed read instead of a Node action.
 */
export const kickDelivery = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    if ((await dueJobs(ctx, 1)).length > 0) {
      await ctx.scheduler.runAfter(
        0,
        internal.registrationExternal.deliver,
        {}
      );
    }
    return null;
  },
});
/**
 * A step scheduled for after the class ends, not a certificate nudge. Late
 * pre-class reminders stay excluded because the step's anchor decides.
 */
async function sentAfterClass(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  session: Doc<"registrationSessions"> | null
) {
  if (
    !(job.stepId && session && session.lastEnd <= Date.now()) ||
    job.onlyMissingCertificate
  ) {
    return false;
  }
  return await afterClassStep(ctx, job.stepId, session);
}
async function afterClassStep(
  ctx: MutationCtx,
  stepId: string,
  session: Doc<"registrationSessions">
) {
  const course = await ctx.db.get(session.courseId);
  const step = course
    ? effective(course.settings, session.overrides).emails.find(
        (s) => s.id === stepId
      )
    : undefined;
  return Boolean(
    step?.anchor === "last" &&
      step.offsetMinutes >= 0 &&
      !step.onlyMissingCertificate
  );
}
/**
 * A post-class email that asked for a review is sending or went to this
 * attendee, so the certificate email should not ask again. Sends from before
 * `reviewAsked` was recorded count when their step ran after class.
 */
async function reviewLetterSent(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats"> | null,
  current: Id<"registrationJobs">
) {
  const session = seat?.sessionId ? await ctx.db.get(seat.sessionId) : null;
  if (!(seat && session)) {
    return false;
  }
  const [sent, sending] = await Promise.all(
    (["sent", "sending"] as const).map((state) =>
      ctx.db
        .query("registrationJobs")
        .withIndex("by_seatId_and_state", (q) =>
          q.eq("seatId", seat._id).eq("state", state)
        )
        .take(BATCH)
    )
  );
  if (
    [...sent, ...sending].some((job) => job._id !== current && job.reviewAsked)
  ) {
    return true;
  }
  const legacy = await Promise.all(
    sent.map((job) =>
      job.reviewAsked === undefined && job.stepId && !job.onlyMissingCertificate
        ? afterClassStep(ctx, job.stepId, session)
        : false
    )
  );
  return legacy.some(Boolean);
}
/**
 * A certificate email is queued or sent for this attendee. Post-class emails
 * then leave out their review ask; they still go out with their own content.
 */
async function certificateEmailQueued(
  ctx: MutationCtx,
  seat: Doc<"registrationSeats"> | null
) {
  if (!seat) {
    return false;
  }
  const certificates = await ctx.db
    .query("studentCertificates")
    .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
    .take(BATCH);
  const jobs = await Promise.all(
    certificates.map((certificate) =>
      ctx.db
        .query("registrationJobs")
        .withIndex("by_key", (q) =>
          q.eq("key", `certificate:${certificate._id}`)
        )
        .unique()
    )
  );
  return jobs.some(
    (job) => job && job.state !== "canceled" && job.state !== "failed"
  );
}

const CERTIFICATE_JOB = /^certificate(-reminder)?:([^:]+)(?::(\d+))?$/u;

export const certificateMailValidator = v.object({
  kind: v.union(v.literal("issued"), v.literal("reminder")),
  firstName: v.string(),
  course: v.string(),
  agency: certificateAgency,
  certificateId: v.string(),
  issuedOn: v.string(),
  expiresOn: v.string(),
  instructor: v.optional(v.string()),
  review: v.boolean(),
  renewPath: v.string(),
  today: v.optional(v.string()),
  unsubscribeToken: v.optional(v.string()),
});

/**
 * The certificate behind a certificate or reminder job: undefined for other
 * jobs, null when the job should be canceled (certificate gone, renewed, or
 * the student unsubscribed from reminders).
 */
async function certificateMail(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  seat: Doc<"registrationSeats"> | null
) {
  const match = job.key.match(CERTIFICATE_JOB);
  if (!match) {
    return;
  }
  const id = ctx.db.normalizeId("studentCertificates", match[2] ?? "");
  const certificate = id ? await ctx.db.get(id) : null;
  const reminder = Boolean(match[1]);
  if (!certificate || (reminder && (await reminderBlocked(ctx, certificate)))) {
    return null;
  }
  const session = certificate.sessionId
    ? await ctx.db.get(certificate.sessionId)
    : null;
  const course = session ? await ctx.db.get(session.courseId) : null;
  return {
    kind: reminder ? ("reminder" as const) : ("issued" as const),
    firstName: certificate.firstName,
    course: certificateCourseTitle(certificate.course),
    agency: certificate.agency,
    certificateId: certificate.certificateId,
    issuedOn: certificate.issuedOn,
    expiresOn: certificate.expiresOn,
    instructor: certificate.instructor,
    review: !(reminder || (await reviewLetterSent(ctx, seat, job._id))),
    renewPath:
      course?.publication === "published"
        ? `/courses/${course.slug}`
        : "/classes",
    today: businessDate(Date.now()),
    unsubscribeToken: reminder
      ? await preferenceToken(ctx, certificate.email)
      : undefined,
  };
}
function scheduleContent(
  session: Doc<"registrationSessions"> | null,
  seat: Doc<"registrationSeats"> | null
) {
  return {
    schedule: session
      ? formatSchedule(
          session.meetings.map((m) => ({
            ...m,
            instructions:
              seat?.state === "active" && seat.settledAt
                ? m.instructions
                : undefined,
          })),
          session.timeZone
        )
      : "",
    calendar:
      session && seat?.state === "active" && seat.settledAt
        ? calendar(session, Date.now())
        : undefined,
  };
}

async function invoiceStillOpen(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">
) {
  const [kind, reference] = job.key.split(":");
  const invoiceId =
    (kind === "invoice" || kind === "invoice-reminder") && reference
      ? ctx.db.normalizeId("registrationInvoices", reference)
      : null;
  const invoice = invoiceId ? await ctx.db.get(invoiceId) : null;
  return !invoiceId || invoice?.status === "open";
}

/**
 * The waitlist entry an offer job invites, and its token hash prefix. Offers
 * queued before keys carried the prefix hash the invitation in their body.
 */
async function offerEntry(ctx: MutationCtx, job: Doc<"registrationJobs">) {
  const [kind, reference, prefix] = job.key.split(":");
  const id =
    kind === "offer"
      ? ctx.db.normalizeId("registrationWaitlist", reference ?? "")
      : null;
  const entry = id ? await ctx.db.get(id) : null;
  const legacy = job.body.match(LEGACY_INVITATION)?.[1];
  const token = prefix ?? (legacy ? await hash(legacy) : "");
  return { entry, token };
}

/**
 * Waitlist mail still applies: a join confirmation only while the person is
 * waiting, and an offer only while its own token is the open one (a re-offer
 * mints a new token, so an older offer job for the entry is stale).
 */
async function waitlistStillOpen(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">
) {
  if (job.key.startsWith("waitlist:")) {
    const id = ctx.db.normalizeId(
      "registrationWaitlist",
      job.key.split(":")[1] ?? ""
    );
    const joined = id ? await ctx.db.get(id) : null;
    return (
      joined?.state === "waiting" &&
      !(await registered(ctx, joined.sessionId, joined.email))
    );
  }
  if (!job.key.startsWith("offer:")) {
    return true;
  }
  const { entry, token } = await offerEntry(ctx, job);
  return (
    entry?.state === "offered" &&
    (entry.expires ?? 0) > Date.now() &&
    token !== "" &&
    entry.tokenHash?.startsWith(token) === true
  );
}

export const waitlistMailValidator = v.union(
  v.object({
    kind: v.literal("offer"),
    name: v.string(),
    course: v.string(),
    schedule: v.string(),
    registerPath: v.string(),
    declinePath: v.string(),
    holdUntil: v.string(),
    when: v.string(),
  }),
  v.object({
    kind: v.literal("joined"),
    name: v.string(),
    course: v.string(),
    schedule: v.string(),
    classPath: v.string(),
    offerWindow: v.string(),
    closes: v.string(),
    when: v.string(),
  })
);

const LEGACY_INVITATION = /#invitation=([A-Za-z0-9-]+)/u;
const INVITATION_LINK = /^\/s\/[A-Za-z0-9_-]+#invitation=[A-Za-z0-9-]+$/u;

/** Dates and places only; meeting instructions are for registered attendees. */
function publicSchedule(session: Doc<"registrationSessions">) {
  return formatSchedule(
    session.meetings.map((m) => ({ ...m, instructions: undefined })),
    session.timeZone
  );
}

/** A day and time in the session's own time zone, with its abbreviation. */
function sessionTime(ms: number, timeZone: string) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZoneName: "short",
  }).format(ms);
}

/** "on Saturday, January 9", or "starting …" for a class that meets on more than one day. */
function sessionWhen(session: Doc<"registrationSessions">) {
  const day = new Intl.DateTimeFormat("en-US", {
    timeZone: session.timeZone,
    weekday: "long",
    month: "long",
    day: "numeric",
  });
  const days = new Set(session.meetings.map((m) => day.format(m.start)));
  const prefix = days.size > 1 ? "starting" : "on";
  return `${prefix} ${day.format(session.firstStart)}`;
}

function duration(minutes: number) {
  const [count, unit] =
    minutes % 60 === 0 ? [minutes / 60, "hour"] : [minutes, "minute"];
  return `${count} ${unit}${count === 1 ? "" : "s"}`;
}

/** A join confirmation: how offers work, the hold length, and when they stop. */
async function joinedMail(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  session: Doc<"registrationSessions">
) {
  const id = ctx.db.normalizeId(
    "registrationWaitlist",
    job.key.split(":")[1] ?? ""
  );
  const entry = id ? await ctx.db.get(id) : null;
  const course = await ctx.db.get(session.courseId);
  if (!(entry && course)) {
    return;
  }
  const cutoff =
    session.firstStart -
    effective(course.settings, session.overrides).cutoffMinutes * 60_000;
  return {
    kind: "joined" as const,
    name: entry.name,
    course: session.title,
    schedule: publicSchedule(session),
    classPath: `/s/${session.code}`,
    offerWindow: duration(session.offerMinutes),
    closes: sessionTime(cutoff, session.timeZone),
    when: sessionWhen(session),
  };
}

/**
 * The waitlist template's content for a join confirmation, or for an offer
 * queued with its invitation link. Offers queued before the template carry
 * the link in their body and render through the general registration
 * template instead.
 */
async function waitlistMail(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  session: Doc<"registrationSessions"> | null
) {
  if (session && job.key.startsWith("waitlist:")) {
    return await joinedMail(ctx, job, session);
  }
  const register = job.link?.url;
  if (!(session && register && INVITATION_LINK.test(register))) {
    return;
  }
  const { entry } = await offerEntry(ctx, job);
  if (!entry?.expires) {
    return;
  }
  return {
    kind: "offer" as const,
    name: entry.name,
    course: session.title,
    schedule: publicSchedule(session),
    registerPath: register,
    declinePath: `${register}&decline=1`,
    holdUntil: sessionTime(entry.expires, session.timeZone),
    when: sessionWhen(session),
  };
}

export const onlineAccessMailValidator = v.object({
  name: v.string(),
  provider: v.string(),
  course: v.string(),
  url: v.string(),
  schedule: v.string(),
  when: v.string(),
});

/**
 * A pasted online-course link's content: undefined for other jobs, null when
 * the link is gone. It always carries the current link, so an edit made
 * before the send goes out is the one the student gets.
 */
async function onlineAccessMail(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  entitlement: Doc<"registrationEntitlements"> | null,
  seat: Doc<"registrationSeats"> | null,
  session: Doc<"registrationSessions"> | null
) {
  if (!job.key.startsWith(`${ONLINE_ACCESS_JOB}:`)) {
    return;
  }
  if (
    !(
      seat &&
      entitlement?.manualProvider &&
      entitlement.state === "ready" &&
      entitlement.url
    )
  ) {
    return null;
  }
  const course = session ? null : await ctx.db.get(seat.courseId);
  return {
    name: seat.name,
    provider: entitlement.manualProvider,
    course: session?.title ?? course?.title ?? "your course",
    url: entitlement.url,
    schedule: session ? publicSchedule(session) : "",
    when: session ? sessionWhen(session) : "",
  };
}

export const recoveryMailValidator = v.object({
  firstName: v.string(),
  email: v.string(),
  course: v.string(),
  schedule: v.string(),
  registerPath: v.string(),
  when: v.string(),
  unsubscribeToken: v.string(),
});

/**
 * A finish-your-registration email's content: undefined for other jobs, null
 * when it must not go out after all (the rules are checked again here, and
 * the row records why).
 */
async function recoveryMail(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  session: Doc<"registrationSessions"> | null
) {
  const [kind, reference] = job.key.split(":");
  if (kind !== "recovery") {
    return;
  }
  const id = ctx.db.normalizeId("registrationRecoveries", reference ?? "");
  const row = id ? await ctx.db.get(id) : null;
  if (!(row && session)) {
    return null;
  }
  const reason = await recoverySkipReason(ctx, row, Date.now(), true);
  if (reason) {
    await ctx.db.patch(row._id, { state: "skipped", reason });
    return null;
  }
  return {
    firstName: row.firstName ?? "",
    email: row.email,
    course: session.title,
    schedule: publicSchedule(session),
    registerPath: `/s/${session.code}`,
    when: sessionWhen(session),
    unsubscribeToken: await preferenceToken(ctx, row.email),
  };
}

/** Credit emails name a balance, so theirs is written when they're sent. */
function mailSubject(
  job: Doc<"registrationJobs">,
  credit: CreditMail | undefined
) {
  return credit ? creditSubject(credit) : job.subject;
}

/**
 * An account credit email's content as the credit stands now: undefined for
 * other jobs, null when the credit was spent or ended before it went out.
 */
async function creditMail(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">
): Promise<CreditMail | null | undefined> {
  const [kind, reference, event] = job.key.split(":");
  if (kind !== "credit") {
    return;
  }
  const id = ctx.db.normalizeId("registrationCredits", reference ?? "");
  const credit = id ? await ctx.db.get(id) : null;
  if (!credit) {
    return null;
  }
  const order = credit.orderId ? await ctx.db.get(credit.orderId) : null;
  const mail = {
    balance: credit.available,
    code: credit.code,
    ...(credit.expires === undefined
      ? {}
      : { expires: formatExpiry(credit.expires) }),
    ...(order ? { refundOf: order.title } : {}),
  };
  if (event === "voided") {
    return { ...mail, event };
  }
  if (!live(credit)) {
    return null;
  }
  // Someone told their balance changed should hear it's now nothing.
  if (event === "updated") {
    return { ...mail, event };
  }
  if (credit.available === 0) {
    return null;
  }
  return { ...mail, event: event === "reminder" ? event : "issued" };
}

async function paymentStillOpen(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">
) {
  if (!job.key.startsWith("payment-request:")) {
    return true;
  }
  const [, reference] = job.key.split(":");
  const id = reference
    ? ctx.db.normalizeId("registrationOrders", reference)
    : null;
  const order = id ? await ctx.db.get(id) : null;
  return (
    order?.status === "unpaid" ||
    (order?.status === "hold" && order.expires > Date.now())
  );
}

/**
 * A reschedule can enqueue a replacement while the prior job for the same
 * seat and step is still sending; whichever runs first wins.
 */
async function stepAlreadyHandled(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">
) {
  if (!(job.seatId && job.stepId)) {
    return null;
  }
  const stepJobs = await ctx.db
    .query("registrationJobs")
    .withIndex("by_seatId_and_stepId_and_state", (q) =>
      q.eq("seatId", job.seatId).eq("stepId", job.stepId)
    )
    .take(BATCH);
  const others = stepJobs.filter((other) => other._id !== job._id);
  if (others.some((other) => other.state === "sent")) {
    return "sent";
  }
  if (
    others.some(
      (other) => other.state === "sending" && other.due > Date.now() - 300_000
    )
  ) {
    return "sending";
  }
  return null;
}
async function certificateReminderEligible(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  seat: Doc<"registrationSeats"> | null,
  session: Doc<"registrationSessions"> | null
) {
  if (!job.onlyMissingCertificate) {
    return true;
  }
  if (!(seat && session) || seat.sessionId !== session._id) {
    return false;
  }
  const certificate = await certificateStatus(ctx, seat);
  return certificate?.uploaded === false;
}

/**
 * Certificate jobs carry their certificate. A post-class email asks for a
 * review only when no certificate email will ask instead; whichever claims
 * first records the ask, so the attendee is asked once.
 */
async function certificateRouting(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  seat: Doc<"registrationSeats"> | null,
  session: Doc<"registrationSessions"> | null
) {
  const certificate = await certificateMail(ctx, job, seat);
  const afterClass =
    (await sentAfterClass(ctx, job, session)) &&
    !(await certificateEmailQueued(ctx, seat));
  return {
    certificate: certificate ?? undefined,
    afterClass,
    replaced: certificate === null,
    reviewAsked: afterClass || Boolean(certificate?.review),
  };
}

/**
 * The send's campaign, fixed by the step's schedule rather than the send
 * time, and the purchaser's browser identity when the email goes to the
 * purchaser, so the send joins their PostHog timeline.
 */
async function emailAnalytics(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">,
  seat: Doc<"registrationSeats"> | null,
  session: Doc<"registrationSessions"> | null,
  agency: Doc<"studentCertificates">["agency"] | undefined
) {
  const billed = (await jobOrder(ctx, job, seat)).order;
  const purchase = billed ?? (seat ? await ctx.db.get(seat.orderId) : null);
  const course = session ? await ctx.db.get(session.courseId) : null;
  const step =
    course && session && job.stepId
      ? effective(course.settings, session.overrides).emails.find(
          (s) => s.id === job.stepId
        )
      : undefined;
  return {
    campaign: registrationEmailCampaign(job.key, {
      agency,
      afterClass: step?.anchor === "last" && step.offsetMinutes >= 0,
    }),
    analytics:
      purchase?.purchaser.toLowerCase() === job.recipient.toLowerCase()
        ? purchase.analytics
        : undefined,
  };
}

export const claim = internalMutation({
  args: { id: v.id("registrationJobs") },
  returns: v.union(
    v.object({
      body: v.string(),
      subject: v.string(),
      recipient: v.string(),
      category: v.string(),
      details: v.array(v.object({ label: v.string(), value: v.string() })),
      name: v.string(),
      title: v.string(),
      schedule: v.string(),
      materials: v.array(
        v.object({ title: v.string(), url: v.union(v.string(), v.null()) })
      ),
      calendar: v.optional(v.string()),
      link: v.optional(v.object({ label: v.string(), url: v.string() })),
      secondary: v.optional(
        v.object({ lead: v.string(), label: v.string(), url: v.string() })
      ),
      afterClass: v.boolean(),
      certificate: v.optional(certificateMailValidator),
      waitlist: v.optional(waitlistMailValidator),
      credit: v.optional(creditMailValidator),
      recovery: v.optional(recoveryMailValidator),
      onlineAccess: v.optional(onlineAccessMailValidator),
      staffNotice: v.optional(
        v.object({
          links: v.array(v.object({ label: v.string(), url: v.string() })),
          mail: v.optional(staffNoticeMailValidator),
        })
      ),
      classRequest: v.optional(classRequestMailValidator),
      replyTo: v.optional(v.string()),
      campaign: v.string(),
      analytics: v.optional(analyticsContext),
      policy: v.optional(
        v.object({ url: v.string(), agreedOn: v.optional(v.string()) })
      ),
    }),
    v.null()
  ),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (
      !job ||
      job.state === "sent" ||
      job.state === "canceled" ||
      job.state === "failed" ||
      (job.state === "sending" && job.due > Date.now() - 300_000)
    ) {
      return null;
    }
    const seat = job.seatId ? await ctx.db.get(job.seatId) : null;
    const session = job.sessionId ? await ctx.db.get(job.sessionId) : null;
    const entitlementId = materialJobEntitlementId(ctx, job);
    const entitlement = entitlementId ? await ctx.db.get(entitlementId) : null;
    const explicit =
      job.key.startsWith("staff:") ||
      job.key.startsWith("schedule:") ||
      job.key.startsWith("instructor:");
    const invoiceOpen = await invoiceStillOpen(ctx, job);
    const paymentOpen = await paymentStillOpen(ctx, job);
    const offerOpen = await waitlistStillOpen(ctx, job);
    const certificateEligible = await certificateReminderEligible(
      ctx,
      job,
      seat,
      session
    );
    const { certificate, afterClass, replaced, reviewAsked } =
      await certificateRouting(ctx, job, seat, session);
    const recovery = await recoveryMail(ctx, job, session);
    const credit = await creditMail(ctx, job);
    const onlineAccess = await onlineAccessMail(
      ctx,
      job,
      entitlement,
      seat,
      session
    );
    if (
      !(
        invoiceOpen &&
        offerOpen &&
        paymentOpen &&
        certificateEligible &&
        !replaced
      ) ||
      recovery === null ||
      credit === null ||
      onlineAccess === null ||
      (seat && seat.state !== "active" && !explicit) ||
      (session &&
        ((session.state === "canceled" && !explicit) ||
          (job.stepId && job.scheduleRevision !== session.revision))) ||
      entitlement?.state === "canceled" ||
      (entitlement && job.kind !== "email" && entitlement.state !== "pending")
    ) {
      await ctx.db.patch(job._id, { state: "canceled" });
      return null;
    }
    const handled = await stepAlreadyHandled(ctx, job);
    if (handled === "sent") {
      await ctx.db.patch(job._id, { state: "canceled" });
      return null;
    }
    if (handled === "sending") {
      // Let the in-flight send finish; this job is retried afterwards and
      // canceled only if that send succeeded.
      await ctx.db.patch(job._id, { due: Date.now() + 60_000 });
      return null;
    }
    await ctx.db.patch(job._id, {
      state: "sending",
      attempts: job.attempts + 1,
      due: Date.now(),
      reviewAsked,
    });
    const entitlements = seat?.settledAt
      ? await activeSeatMaterials(ctx, seat._id)
      : [];
    const materials = await Promise.all(
      entitlements
        .filter((e) => e.state === "ready")
        .map(async (e) => ({
          title: e.title,
          url: e.storageId
            ? await ctx.storage.getUrl(e.storageId)
            : (e.url ?? null),
        }))
    );
    const context = await messageContext(ctx, job, seat, session);
    return {
      materials,
      ...context,
      subject: mailSubject(job, credit),
      recipient: job.recipient,
      name: seat?.name ?? "",
      ...scheduleContent(session, seat),
      link: job.link,
      afterClass,
      certificate,
      waitlist: await waitlistMail(ctx, job, session),
      credit,
      recovery,
      onlineAccess,
      staffNotice: await staffNotice(ctx, job),
      classRequest: await classRequest(ctx, job),
      replyTo: job.replyTo,
      ...(await emailAnalytics(ctx, job, seat, session, certificate?.agency)),
    };
  },
});
/**
 * A staff registration email's admin links and the order's details as they
 * stand at send time; undefined for other jobs.
 */
async function staffNotice(ctx: MutationCtx, job: Doc<"registrationJobs">) {
  const [kind, reference] = job.key.split(":");
  if (kind !== STAFF_NOTICE_JOB) {
    return;
  }
  const id = ctx.db.normalizeId("registrationOrders", reference ?? "");
  const order = id ? await ctx.db.get(id) : null;
  if (!order) {
    return { links: [] };
  }
  return {
    links: staffNoticeLinks(order),
    mail: await staffNoticeMail(ctx, order, order.source ?? ""),
  };
}

/** A class request's details for the staff email; undefined for other jobs. */
async function classRequest(ctx: MutationCtx, job: Doc<"registrationJobs">) {
  const [kind, reference] = job.key.split(":");
  if (kind !== "class-interest") {
    return;
  }
  const id = ctx.db.normalizeId("registrationClassInterest", reference ?? "");
  const row = id ? await ctx.db.get(id) : null;
  if (!row) {
    return;
  }
  return {
    name: row.name,
    email: row.email,
    ...(row.phone ? { phone: row.phone } : {}),
    course: row.courseTitle,
    headcount: row.headcount,
    timeframe: timeframeLabel(row.timeframe),
    ...(row.location ? { location: row.location } : {}),
    ...(row.notes ? { notes: row.notes } : {}),
    unmatched: !row.courseId,
  };
}

/** A follow-up the provider never accepted is not a send: it stops counting and blocks nothing. */
async function recoveryUndelivered(
  ctx: MutationCtx,
  job: Doc<"registrationJobs">
) {
  const [kind, reference] = job.key.split(":");
  const id =
    kind === "recovery"
      ? ctx.db.normalizeId("registrationRecoveries", reference ?? "")
      : null;
  if (id) {
    await ctx.db.patch(id, {
      state: "skipped",
      reason: "delivery failed",
      sentAt: undefined,
    });
  }
}

export const result = internalMutation({
  args: {
    id: v.id("registrationJobs"),
    success: v.boolean(),
    error: v.optional(v.string()),
    providerId: v.optional(v.string()),
    deliveredTo: v.optional(v.string()),
    copy: v.optional(v.object({ subject: v.string(), text: v.string() })),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const job = await ctx.db.get(args.id);
    if (job?.state !== "sending") {
      return null;
    }
    const failureState = job.attempts >= 5 ? "failed" : "pending";
    if (!args.success && failureState === "failed") {
      await recoveryUndelivered(ctx, job);
    }
    await ctx.db.patch(job._id, {
      state: args.success ? "sent" : failureState,
      due: Date.now() + 60_000 * 2 ** job.attempts,
      error: args.error,
      providerId: args.providerId,
      sentAt: args.success ? Date.now() : job.sentAt,
      deliveredTo: args.deliveredTo ?? job.deliveredTo,
      sentCopy: args.success ? args.copy : job.sentCopy,
    });
    return null;
  },
});
