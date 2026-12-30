import { type Infer, v } from "convex/values";
import { formatMoney } from "./domain";
import { businessDate } from "./student-certificates";

const TIME_ZONE = "America/Los_Angeles";
const DAY_MS = 86_400_000;
/** Crockford base32: no I, L, O, or U to misread over the phone. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 8;
const NOT_CODE_CHARACTERS = /[^0-9A-Z]/gu;
const LOOKS_LIKE_ZERO = /O/gu;
const LOOKS_LIKE_ONE = /[IL]/gu;
const CODE_BODY = /^[0-9A-HJKMNP-TV-Z]{8}$/u;
const CREDIT_PREFIX = /^TI-?[0-9A-Z]{4}-?[0-9A-Z]{4}$/u;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

/** Stripe refuses card charges under 50 cents. */
export const MIN_CARD_CENTS = 50;
export const DEFAULT_EXPIRY_DAYS = 365;
/** People hear from us this long before their credit expires. */
export const REMINDER_MS = 14 * DAY_MS;

export const creditEntryKind = v.union(
  v.literal("issued"),
  v.literal("held"),
  v.literal("released"),
  v.literal("used"),
  v.literal("adjusted"),
  v.literal("voided"),
  v.literal("expired"),
  v.literal("reinstated")
);
export type CreditEntryKind = Infer<typeof creditEntryKind>;

export const creditSource = v.union(
  v.literal("refund"),
  v.literal("goodwill"),
  v.literal("other")
);

/** The billing address sales tax is worked out from. */
export const creditAddress = v.object({
  line1: v.string(),
  line2: v.optional(v.string()),
  city: v.string(),
  state: v.string(),
  postalCode: v.string(),
});
export type CreditAddress = Infer<typeof creditAddress>;

/** How account credit pays for one registration order. */
export const orderCredit = v.object({
  /** Credits this checkout may draw on, fixed when the seats were reserved. */
  creditIds: v.array(v.id("registrationCredits")),
  /** What each credit is paying; empty once the hold is given back. */
  uses: v.array(
    v.object({ creditId: v.id("registrationCredits"), cents: v.number() })
  ),
  /** The sum of `uses`: held while the order is, spent once it settles. */
  applied: v.number(),
  /** What the card pays after credit, known once sales tax is. */
  due: v.optional(v.number()),
  /** Stripe Tax calculation behind the order's tax. */
  taxCalculation: v.optional(v.string()),
  /** The sale as recorded in Stripe Tax once the order settled. */
  taxTransaction: v.optional(v.string()),
});

/** What a credit order costs once its tax is known. */
export const creditPrice = v.object({
  subtotal: v.number(),
  tax: v.number(),
  credit: v.number(),
  due: v.number(),
});
export type CreditPrice = Infer<typeof creditPrice>;

/** An issued credit as its email shows it. */
export const creditMailValidator = v.object({
  event: v.union(
    v.literal("issued"),
    v.literal("updated"),
    v.literal("reminder"),
    v.literal("voided")
  ),
  balance: v.number(),
  code: v.string(),
  expires: v.optional(v.string()),
  /** The class a refund came from. */
  refundOf: v.optional(v.string()),
});
export type CreditMail = Infer<typeof creditMailValidator>;

export function creditSubject({ event, balance }: CreditMail) {
  const value = formatMoney(balance);
  return {
    issued: `You have ${value} in Taylored Instruction credit`,
    updated: `Your Taylored Instruction credit is now ${value}`,
    reminder: `Your ${value} in Taylored Instruction credit expires soon`,
    voided: "Your Taylored Instruction credit was canceled",
  }[event];
}

/** The canonical `TI-XXXX-XXXX` form of a typed code, or null when it isn't one. */
export function normalizeCreditCode(value: string) {
  const compact = value.toUpperCase().replace(NOT_CODE_CHARACTERS, "");
  const body = (compact.startsWith("TI") ? compact.slice(2) : compact)
    .replace(LOOKS_LIKE_ZERO, "0")
    .replace(LOOKS_LIKE_ONE, "1");
  return CODE_BODY.test(body)
    ? `TI-${body.slice(0, 4)}-${body.slice(4)}`
    : null;
}

/** Whether something typed in the coupon field is really a credit code. */
export function looksLikeCreditCode(value: string) {
  return CREDIT_PREFIX.test(value.trim().toUpperCase());
}

export function creditCodeFrom(bytes: Uint8Array) {
  let body = "";
  for (const byte of bytes.slice(0, CODE_LENGTH)) {
    body += ALPHABET.charAt(byte % ALPHABET.length);
  }
  return `TI-${body.slice(0, 4)}-${body.slice(4)}`;
}

/**
 * How much credit pays toward an amount. Credit leaves the card at least
 * Stripe's minimum charge rather than a few cents it would refuse.
 */
export function creditToward(amount: number, available: number) {
  const applied = Math.max(0, Math.min(amount, available));
  const rest = amount - applied;
  if (rest === 0 || rest >= MIN_CARD_CENTS) {
    return applied;
  }
  return Math.max(0, amount - MIN_CARD_CENTS);
}

/** The last millisecond of a "YYYY-MM-DD" day in the Pacific time zone. */
export function endOfPacificDay(date: string) {
  const midnight = Date.parse(`${date}T00:00:00Z`);
  if (!ISO_DATE.test(date) || Number.isNaN(midnight)) {
    return null;
  }
  // Pacific days end at 07:00 or 08:00 UTC on the next day.
  const nextDay = midnight + DAY_MS;
  const early = nextDay + 7 * 3_600_000;
  return (businessDate(early) === date ? early + 3_600_000 : early) - 1;
}

export function pacificDate(ms: number) {
  return businessDate(ms, TIME_ZONE);
}

/** "December 31, 2027" */
export function formatExpiry(ms: number) {
  return new Date(ms).toLocaleDateString("en-US", {
    dateStyle: "long",
    timeZone: TIME_ZONE,
  });
}

export function defaultExpiryDate(now = Date.now()) {
  return pacificDate(now + DEFAULT_EXPIRY_DAYS * DAY_MS);
}

/** The last day a new credit starts with; a refund never expires on its own. */
export function startingExpiry(source: Infer<typeof creditSource>) {
  return source === "refund" ? null : defaultExpiryDate();
}

type PaidOrder = {
  total: number;
  tax?: number;
  refunded: number;
  refundReserved: number;
  refundedToCredit?: number;
  source?: string;
  credit?: { applied: number; due?: number };
};

/** What the purchaser handed over: card, offline money, and account credit. */
export function collected(order: PaidOrder) {
  if (order.source === "waived") {
    return 0;
  }
  return order.credit
    ? order.credit.applied + (order.credit.due ?? 0)
    : order.total + (order.tax ?? 0);
}

/** The part of `collected` that wasn't account credit. */
export function moneyCollected(order: PaidOrder) {
  return order.credit ? (order.credit.due ?? 0) : collected(order);
}

/** What can still go back as account credit. */
export function creditRefundable(order: PaidOrder) {
  return Math.max(0, collected(order) - order.refunded - order.refundReserved);
}

/** What can still go back to the card; credit never turns into cash. */
export function cardRefundable(order: PaidOrder) {
  const cardRefunded = order.refunded - (order.refundedToCredit ?? 0);
  return Math.max(
    0,
    Math.min(
      creditRefundable(order),
      moneyCollected(order) - cardRefunded - order.refundReserved
    )
  );
}

/** Money kept: collected less refunds to the card, so credit never counts twice. */
export function netMoney(order: PaidOrder) {
  return (
    moneyCollected(order) - (order.refunded - (order.refundedToCredit ?? 0))
  );
}

/** Whether Stripe Tax keeps counting a sale after it's refunded as credit. */
export function taxStaysFiled(order: {
  tax?: number;
  credit?: { taxCalculation?: string };
}) {
  return Boolean(order.tax) && !order.credit?.taxCalculation;
}
