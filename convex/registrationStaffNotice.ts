import { ConvexError, v } from "convex/values";
import { SUPPORT_EMAIL } from "../shared/email";
import {
  email,
  formatMoney,
  orderReference,
} from "../shared/registration/domain";
import { formatPhone } from "../shared/registration/phone";
import { formatSchedule } from "../shared/registration/schedule";
import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { mutation, query } from "./_generated/server";
import { audit, enqueue, staff } from "./registrationHelpers";

export const STAFF_NOTICE_JOB = "staff-registration";
const MAX_RECIPIENTS = 10;
const RECIPIENT_SEPARATOR = /[,;\s]+/u;
const ADDRESS = /^[^\s@]+@[^\s@]+\.[^\s@]+$/u;

/**
 * Confirmations the purchaser caused. Staff free, offline, waived, and
 * transfer settlements are made by staff, who already know about them.
 */
const CUSTOMER_SOURCES = new Set([
  "stripe-live",
  "stripe-test",
  "invoice",
  "free",
  "organization",
]);

export const STAFF_NOTICE_DEFAULTS = {
  enabled: true,
  recipients: [SUPPORT_EMAIL],
};

export async function staffNoticeSettings(ctx: QueryCtx) {
  const row = await ctx.db.query("registrationStaffNoticeSettings").first();
  return {
    enabled: row?.enabled ?? STAFF_NOTICE_DEFAULTS.enabled,
    recipients: row?.recipients ?? STAFF_NOTICE_DEFAULTS.recipients,
  };
}

function recipientAddress(part: string) {
  if (part.length > 254 || !ADDRESS.test(part)) {
    throw new ConvexError(`“${part}” isn’t a valid email address`);
  }
  return email(part);
}

/** Comma-separated addresses, normalized and deduplicated. */
export function staffNoticeRecipients(input: string) {
  const recipients = [
    ...new Set(
      input.split(RECIPIENT_SEPARATOR).filter(Boolean).map(recipientAddress)
    ),
  ];
  if (!recipients.length) {
    throw new ConvexError("Add at least one address");
  }
  if (recipients.length > MAX_RECIPIENTS) {
    throw new ConvexError(`Use at most ${MAX_RECIPIENTS} addresses`);
  }
  return recipients;
}

function shortDate(session: Doc<"registrationSessions">) {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: session.timeZone,
    weekday: "short",
    month: "short",
    day: "numeric",
  }).format(session.firstStart);
}

/** Staff booked the order and the purchaser paid it online later. */
async function staffBooked(ctx: QueryCtx, order: Doc<"registrationOrders">) {
  const activity = await ctx.db
    .query("registrationActivity")
    .withIndex("by_entity", (q) => q.eq("entity", order._id))
    .take(20);
  return activity.some(
    (row) => row.action === "reserved" && row.actor !== "guest"
  );
}

/** An attendee took a seat they were offered from this session's waitlist. */
async function fromWaitlist(ctx: QueryCtx, order: Doc<"registrationOrders">) {
  const { sessionId } = order;
  if (!sessionId) {
    return false;
  }
  const entries = await Promise.all(
    order.seats.map(({ attendee }) =>
      ctx.db
        .query("registrationWaitlist")
        .withIndex("by_sessionId_and_email", (q) =>
          q.eq("sessionId", sessionId).eq("email", attendee.email)
        )
        .take(20)
    )
  );
  return entries.flat().some((entry) => entry.state === "accepted");
}

async function howLine(
  ctx: QueryCtx,
  order: Doc<"registrationOrders">,
  source: string
) {
  if (source === "invoice") {
    const invoices = await ctx.db
      .query("registrationInvoices")
      .withIndex("by_orderId", (q) => q.eq("orderId", order._id))
      .take(20);
    const paid = invoices.find((invoice) => invoice.status === "paid");
    return `Group invoice paid online${paid ? ` (${paid.number}, billed to ${paid.billToName})` : ""}`;
  }
  if (await staffBooked(ctx, order)) {
    return "Staff booking, paid online by the purchaser";
  }
  const from = (await fromWaitlist(ctx, order)) ? " from a waitlist offer" : "";
  if (source === "organization") {
    return `Public checkout${from} with the ${order.billedTo ?? "organization"} billing code`;
  }
  return `Public checkout${from}`;
}

function paymentLines(
  order: Doc<"registrationOrders">,
  coupon: Doc<"registrationCoupons"> | null
) {
  const tax = order.tax ?? 0;
  const covered = order.billedTo ? `, covered by ${order.billedTo}` : "";
  const taxNote = tax ? ` (includes ${formatMoney(tax)} sales tax)` : "";
  const discount = order.seats
    .flatMap((seat) => seat.lines)
    .reduce((sum, line) => sum + line.discount, 0);
  const savings = discount > 0 ? ` (−${formatMoney(discount)})` : "";
  let couponLine = "Coupon: none";
  if (coupon) {
    couponLine = `Coupon: ${coupon.code}${savings}`;
  } else if (discount > 0) {
    couponLine = `Credit: ${formatMoney(discount)}`;
  }
  return [
    `Total paid: ${formatMoney(order.total + tax)}${taxNote}${covered}`,
    couponLine,
  ];
}

function materialLines(order: Doc<"registrationOrders">) {
  const named = order.seats.length > 1;
  const items = order.seats.flatMap((seat) =>
    seat.lines
      .filter((line) => line.materialId)
      .map(
        (line) =>
          `- ${line.title}${named ? ` (${seat.attendee.name})` : ""}: ${line.cents > 0 ? formatMoney(line.cents) : "included"}`
      )
  );
  return items.length
    ? ["Materials and add-ons:", ...items]
    : ["Materials and add-ons: none"];
}

function attendeeLines(order: Doc<"registrationOrders">) {
  return [
    `Attendees (${order.seats.length}):`,
    ...order.seats.map(({ attendee }) =>
      [
        `- ${attendee.name}`,
        attendee.email,
        attendee.phone ? formatPhone(attendee.phone) : "",
      ]
        .filter(Boolean)
        .join(", ")
    ),
  ];
}

function purchaserLines(order: Doc<"registrationOrders">) {
  const purchaser = order.purchaser.toLowerCase();
  if (order.seats.some((s) => s.attendee.email.toLowerCase() === purchaser)) {
    return [];
  }
  const contact = [
    order.purchaserName,
    order.purchaser,
    order.purchaserPhone ? formatPhone(order.purchaserPhone) : "",
  ]
    .filter(Boolean)
    .join(", ");
  return [`Purchaser: ${contact}`];
}

function sessionLines(
  session: Doc<"registrationSessions"> | null,
  courseTitle: string
) {
  if (!session) {
    return ["Format: self-paced, the attendee starts on their own schedule"];
  }
  const schedule = formatSchedule(
    session.meetings.map((m) => ({ ...m, instructions: undefined })),
    session.timeZone
  );
  const filled = Math.min(session.reserved, session.capacity);
  return [
    ...(session.title === courseTitle ? [] : [`Session: ${session.title}`]),
    `When and where:\n${schedule}`,
    `Seats: ${session.reserved} of ${session.capacity} filled (${session.capacity - filled} open)`,
  ];
}

/** The staff email for a newly confirmed order: subject and plain body. */
export async function staffNoticeContent(
  ctx: QueryCtx,
  order: Doc<"registrationOrders">,
  source: string
) {
  const [course, session, coupon] = await Promise.all([
    ctx.db.get(order.courseId),
    order.sessionId ? ctx.db.get(order.sessionId) : null,
    order.couponId ? ctx.db.get(order.couponId) : null,
  ]);
  const courseTitle = course?.title ?? order.title;
  const [first] = order.seats;
  const others = order.seats.length - 1;
  const who = `${first?.attendee.name ?? order.purchaserName}${others > 0 ? ` (+${others})` : ""}`;
  const body = [
    session ? "New class registration" : "New self-paced course order",
    `How: ${await howLine(ctx, order, source)}`,
    "",
    `Course: ${courseTitle}`,
    ...sessionLines(session, courseTitle),
    "",
    ...attendeeLines(order),
    ...purchaserLines(order),
    "",
    ...paymentLines(order, coupon),
    ...materialLines(order),
    `Order reference: ${orderReference(order._id)}`,
  ].join("\n");
  return {
    subject: `New registration: ${courseTitle}, ${session ? shortDate(session) : "self-paced"}: ${who}`,
    body,
  };
}

/** Admin pages linked from the staff email, relative to the site. */
export function staffNoticeLinks(order: Doc<"registrationOrders">) {
  return [
    ...(order.sessionId
      ? [
          {
            label: "Session roster",
            url: `/admin/sessions/${order.sessionId}?tab=roster`,
          },
        ]
      : []),
    { label: "Order", url: `/admin/registrations?order=${order._id}` },
  ];
}

/**
 * Queues the staff email for an order the purchaser just confirmed, one job
 * per recipient. The job key carries the order, so a repeated settlement or
 * a redelivered webhook finds the existing job and sends nothing new.
 */
export async function notifyStaffOfRegistration(
  ctx: MutationCtx,
  order: Doc<"registrationOrders">,
  source: string,
  now: number
) {
  if (!CUSTOMER_SOURCES.has(source)) {
    return;
  }
  const settings = await staffNoticeSettings(ctx);
  if (!settings.enabled) {
    return;
  }
  const content = await staffNoticeContent(ctx, order, source);
  await Promise.all(
    settings.recipients.map((recipient) =>
      enqueue(ctx, {
        key: `${STAFF_NOTICE_JOB}:${order._id}:${recipient}`,
        kind: "email",
        recipient,
        subject: content.subject,
        body: content.body,
        due: now,
        replyTo: order.purchaser,
      })
    )
  );
}

export const settings = query({
  args: {},
  returns: v.object({
    enabled: v.boolean(),
    recipients: v.array(v.string()),
  }),
  handler: async (ctx) => {
    await staff(ctx);
    return await staffNoticeSettings(ctx);
  },
});

export const saveSettings = mutation({
  args: { enabled: v.boolean(), recipients: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const actor = await staff(ctx);
    const recipients = staffNoticeRecipients(args.recipients);
    const row = await ctx.db.query("registrationStaffNoticeSettings").first();
    const fields = {
      enabled: args.enabled,
      recipients,
      updatedAt: Date.now(),
      updatedBy: actor.userId,
    };
    if (row) {
      await ctx.db.patch(row._id, fields);
    } else {
      await ctx.db.insert("registrationStaffNoticeSettings", fields);
    }
    await audit(
      ctx,
      actor.userId,
      "staff-notice-settings",
      "registrationStaffNoticeSettings",
      `${args.enabled ? "On" : "Off"}, to ${recipients.join(", ")}`
    );
    return null;
  },
});
