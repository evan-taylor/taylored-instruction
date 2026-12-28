import { type Infer, v } from "convex/values";
import { formatMoney } from "./domain";
import { formatPhone } from "./phone";

const contact = v.object({
  name: v.string(),
  email: v.string(),
  phone: v.optional(v.string()),
});

/** What staff need to know about a confirmed order, rebuilt from the order. */
export const staffNoticeMailValidator = v.object({
  how: v.string(),
  course: v.string(),
  session: v.optional(
    v.object({
      title: v.optional(v.string()),
      schedule: v.string(),
      reserved: v.number(),
      capacity: v.number(),
    })
  ),
  attendees: v.array(contact),
  purchaser: v.optional(contact),
  items: v.array(
    v.object({
      title: v.string(),
      attendee: v.optional(v.string()),
      cents: v.number(),
      material: v.boolean(),
    })
  ),
  discount: v.number(),
  coupon: v.optional(v.string()),
  tax: v.number(),
  total: v.number(),
  /** The part of the total paid with account credit. */
  credit: v.optional(v.number()),
  coveredBy: v.optional(v.string()),
  reference: v.string(),
});

export type StaffNoticeMail = Infer<typeof staffNoticeMailValidator>;
export type StaffNoticeContact = StaffNoticeMail["attendees"][number];

/** Seats taken and still open, never counting past capacity. */
export function seatCounts(session: { reserved: number; capacity: number }) {
  const filled = Math.min(session.reserved, session.capacity);
  return { filled, open: session.capacity - filled };
}

/** "Tuition (Sam Lee)" when the order has more than one attendee. */
export function itemLabel(item: StaffNoticeMail["items"][number]) {
  return item.attendee ? `${item.title} (${item.attendee})` : item.title;
}

/** "Coupon SAVE10" or "Credit" for the order's discount, if any. */
export function discountLabel(mail: StaffNoticeMail) {
  if (mail.coupon) {
    return `Coupon ${mail.coupon}`;
  }
  return mail.discount > 0 ? "Credit" : null;
}

function contactLine(person: StaffNoticeContact) {
  return [
    person.name,
    person.email,
    person.phone ? formatPhone(person.phone) : "",
  ]
    .filter(Boolean)
    .join(", ");
}

function sessionLines(mail: StaffNoticeMail) {
  if (!mail.session) {
    return ["Format: self-paced, the attendee starts on their own schedule"];
  }
  const { open } = seatCounts(mail.session);
  return [
    ...(mail.session.title ? [`Session: ${mail.session.title}`] : []),
    `When and where:\n${mail.session.schedule}`,
    `Seats: ${mail.session.reserved} of ${mail.session.capacity} filled (${open} open)`,
  ];
}

function paymentLines(mail: StaffNoticeMail) {
  const taxNote = mail.tax
    ? ` (includes ${formatMoney(mail.tax)} sales tax)`
    : "";
  const covered = mail.coveredBy ? `, covered by ${mail.coveredBy}` : "";
  let discount = "Coupon: none";
  if (mail.coupon) {
    discount = `Coupon: ${mail.coupon}${mail.discount > 0 ? ` (−${formatMoney(mail.discount)})` : ""}`;
  } else if (mail.discount > 0) {
    discount = `Credit: ${formatMoney(mail.discount)}`;
  }
  const materials = mail.items
    .filter((item) => item.material)
    .map(
      (item) =>
        `- ${itemLabel(item)}: ${item.cents > 0 ? formatMoney(item.cents) : "included"}`
    );
  return [
    `Total paid: ${formatMoney(mail.total)}${taxNote}${covered}`,
    ...(mail.credit
      ? [
          `Paid with account credit: ${formatMoney(mail.credit)} (card: ${formatMoney(mail.total - mail.credit)})`,
        ]
      : []),
    discount,
    ...(materials.length
      ? ["Materials and add-ons:", ...materials]
      : ["Materials and add-ons: none"]),
  ];
}

/** The plain-text staff email body, also kept on the job as its record. */
export function staffNoticeText(mail: StaffNoticeMail) {
  return [
    mail.session ? "New class registration" : "New self-paced course order",
    `How: ${mail.how}`,
    "",
    `Course: ${mail.course}`,
    ...sessionLines(mail),
    "",
    `Attendees (${mail.attendees.length}):`,
    ...mail.attendees.map((person) => `- ${contactLine(person)}`),
    ...(mail.purchaser ? [`Purchaser: ${contactLine(mail.purchaser)}`] : []),
    "",
    ...paymentLines(mail),
    `Order reference: ${mail.reference}`,
  ].join("\n");
}
