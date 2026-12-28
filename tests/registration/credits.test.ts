import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import {
  creditToward,
  endOfPacificDay,
  looksLikeCreditCode,
  normalizeCreditCode,
} from "../../shared/registration/credit";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const DAY = 86_400_000;
const PRICE = 10_000;
const HOLDER = "pat@example.test";
const CODE = /^TI-[0-9A-Z]{4}-[0-9A-Z]{4}$/u;
const MISSPELLED = /recognize/u;

afterEach(() => {
  vi.useRealTimers();
});

const key = () => crypto.randomUUID();

async function fixture() {
  vi.useFakeTimers({ now: new Date("2027-01-04T18:00:00Z") });
  const t = convexTest(schema, modules);
  const start = Date.now() + 20 * DAY;
  const settings = {
    tuition: PRICE,
    materials: [],
    questions: [],
    outcomes: [],
    emails: [],
    cutoffMinutes: 0,
  };
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const holder = await ctx.db.insert("users", {
      email: HOLDER,
      emailVerificationTime: Date.now(),
    });
    const course = await ctx.db.insert("registrationCourses", {
      slug: "bls",
      title: "BLS Provider",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings,
      enrollmentOpen: true,
      revision: 1,
    });
    const selfPaced = await ctx.db.insert("registrationCourses", {
      slug: "online",
      title: "Online CPR",
      description: "Test",
      delivery: "self-paced",
      publication: "published",
      settings,
      enrollmentOpen: true,
      revision: 1,
    });
    const session = await ctx.db.insert("registrationSessions", {
      courseId: course,
      title: "BLS Provider",
      code: "bls-jan",
      publication: "published",
      visibility: "public",
      state: "open",
      capacity: 20,
      reserved: 0,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "one",
          start,
          end: start + 3 * 3_600_000,
          location: "Vancouver",
          instructions: "",
          sequence: 0,
        },
      ],
      firstStart: start,
      lastEnd: start + 3 * 3_600_000,
      overrides: {},
      revision: 1,
      instructors: [],
      offerMinutes: 1440,
    });
    return { admin, holder, course, selfPaced, session };
  });
  const staff = t.withIdentity({ subject: `${ids.admin}|session` });
  const holder = t.withIdentity({ subject: `${ids.holder}|session` });

  const issue = async (
    cents: number,
    expires: string | null = "2027-12-31",
    extra: { notify?: boolean; email?: string } = {}
  ) =>
    await staff.mutation(api.registrationCredits.issue, {
      requestKey: key(),
      email: HOLDER,
      cents,
      expires,
      source: "goodwill",
      reason: "Class was rescheduled",
      ...extra,
    });

  let buyers = 0;
  const reserve = async (
    caller: Pick<typeof t, "mutation">,
    options: {
      account?: boolean;
      token?: string;
      claim?: false;
      purchaser?: string;
      selfPaced?: boolean;
      attendees?: number;
    } = {}
  ) => {
    const requestKey = key();
    const people = Array.from({ length: options.attendees ?? 1 }, () => {
      buyers += 1;
      return {
        name: `Student ${buyers}`,
        email: `student${buyers}@example.test`,
        selected: [],
        waived: [],
        phone: "503-555-0123",
        answers: [],
      };
    });
    const order = await caller.mutation(api.registration.reserve, {
      courseId: options.selfPaced ? ids.selfPaced : ids.course,
      ...(options.selfPaced ? {} : { sessionId: ids.session }),
      requestKey,
      purchaser: options.purchaser ?? HOLDER,
      purchaserName: "Pat Doe",
      purchaserPhone: "503-555-0123",
      attendees: people,
      cancellationPolicy: agreement,
      ...(options.claim === false
        ? {}
        : {
            credit: {
              account: options.account ?? true,
              token: options.token,
            },
          }),
    });
    return { ...order, requestKey };
  };
  const priced = async (
    order: { orderId: Id<"registrationOrders">; requestKey: string },
    tax = 0
  ) =>
    await t.mutation(internal.registrationCredits.priced, {
      orderId: order.orderId,
      requestKey: order.requestKey,
      calculation: `taxcalc_${order.orderId}`,
      tax,
    });
  const credit = async (id: Id<"registrationCredits">) => {
    const row = await t.run(async (ctx) => await ctx.db.get(id));
    if (!row) {
      throw new Error("Credit missing");
    }
    return row;
  };
  const orderRow = async (id: Id<"registrationOrders">) => {
    const row = await t.run(async (ctx) => await ctx.db.get(id));
    if (!row) {
      throw new Error("Order missing");
    }
    return row;
  };
  const kinds = async (id: Id<"registrationCredits">) =>
    (
      await staff.query(api.registrationCredits.ledger, {
        id,
        paginationOpts: { cursor: null, numItems: 100 },
      })
    ).page
      .map((entry) => entry.kind)
      .reverse();
  const jobs = async (prefix: string) =>
    await t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").collect()).filter((job) =>
        job.key.startsWith(prefix)
      )
    );
  const pay = async (
    target: { orderId: Id<"registrationOrders">; requestKey: string },
    amount: number,
    tax = 0
  ) => {
    const session = `cs_${target.orderId}`;
    const { credit: held } = await orderRow(target.orderId);
    await t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: target.orderId,
      session,
      secret: "secret",
      due: held?.due,
    });
    await t.mutation(internal.registrationPayments.paymentEvent, {
      eventId: key(),
      orderId: target.orderId,
      session,
      amount: amount + tax,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.completed",
      paymentIntent: `pi_${target.orderId}`,
      tax,
    });
  };
  const seats = async (id: Id<"registrationOrders">) =>
    await t.run(
      async (ctx) =>
        await ctx.db
          .query("registrationSeats")
          .withIndex("by_orderId", (q) => q.eq("orderId", id))
          .collect()
    );
  return {
    t,
    ids,
    staff,
    holder,
    issue,
    reserve,
    priced,
    credit,
    order: orderRow,
    kinds,
    jobs,
    pay,
    seats,
  };
}

describe("credit rules", () => {
  it("reads codes however they're typed", () => {
    expect(normalizeCreditCode("ti-7k2m-9xqd")).toBe("TI-7K2M-9XQD");
    expect(normalizeCreditCode(" 7k2m 9xqd ")).toBe("TI-7K2M-9XQD");
    expect(normalizeCreditCode("TI-O1IL-9XQD")).toBe("TI-0111-9XQD");
    expect(normalizeCreditCode("SAVE10")).toBeNull();
    expect(looksLikeCreditCode("ti-7k2m-9xqd")).toBe(true);
    expect(looksLikeCreditCode("TITANIUM")).toBe(false);
  });

  it("never leaves the card a charge Stripe would refuse", () => {
    expect(creditToward(10_000, 4000)).toBe(4000);
    expect(creditToward(10_000, 20_000)).toBe(10_000);
    expect(creditToward(10_000, 9980)).toBe(9950);
  });

  it("expires at the end of the Pacific day, across daylight saving", () => {
    expect(new Date(endOfPacificDay("2027-01-10") ?? 0).toISOString()).toBe(
      "2027-01-11T07:59:59.999Z"
    );
    expect(new Date(endOfPacificDay("2027-07-10") ?? 0).toISOString()).toBe(
      "2027-07-11T06:59:59.999Z"
    );
    expect(endOfPacificDay("next year")).toBeNull();
  });
});

describe("staff", () => {
  it("issues a credit once per operation, with a code, a ledger entry, and an email", async () => {
    const f = await fixture();
    const args = {
      requestKey: key(),
      email: " Pat@Example.test ",
      cents: 7500,
      expires: "2027-12-31",
      source: "goodwill" as const,
      reason: "Late start",
    };
    const first = await f.staff.mutation(api.registrationCredits.issue, args);
    const again = await f.staff.mutation(api.registrationCredits.issue, args);
    expect(again).toEqual(first);
    expect(first.code).toMatch(CODE);
    expect(await f.credit(first.id)).toMatchObject({
      email: HOLDER,
      available: 7500,
      state: "active",
    });
    expect(await f.kinds(first.id)).toEqual(["issued"]);
    const [job, ...others] = await f.jobs("credit:");
    expect(others).toEqual([]);
    expect(job).toMatchObject({
      recipient: HOLDER,
      subject: "You have $75.00 in Taylored Instruction credit",
    });
    const mail = await f.t.mutation(internal.registrationMail.claim, {
      id: job?._id as Id<"registrationJobs">,
    });
    expect(mail).toMatchObject({
      campaign: "account_credit",
      credit: {
        event: "issued",
        balance: 7500,
        code: first.code,
        expires: "December 31, 2027",
      },
    });
  });

  it("can issue silently, and only staff can issue", async () => {
    const f = await fixture();
    await f.issue(500, null, { notify: false });
    expect(await f.jobs("credit:")).toEqual([]);
    await expect(
      f.holder.mutation(api.registrationCredits.issue, {
        requestKey: key(),
        email: HOLDER,
        cents: 500,
        expires: null,
        source: "other",
        reason: "Mine",
      })
    ).rejects.toThrow("Forbidden");
  });

  it("adjusts, extends an expired credit, and voids", async () => {
    const f = await fixture();
    const { id } = await f.issue(5000, "2027-01-10");
    await f.staff.mutation(api.registrationCredits.adjust, {
      id,
      available: 6000,
      reason: "Rounding up",
    });
    vi.setSystemTime(new Date("2027-01-12T18:00:00Z"));
    await f.t.mutation(internal.registrationCredits.expire, {});
    expect(await f.credit(id)).toMatchObject({
      state: "expired",
      available: 0,
      lapsed: 6000,
    });
    await f.staff.mutation(api.registrationCredits.adjust, {
      id,
      expires: "2027-06-30",
      reason: "Was out sick",
    });
    expect(await f.credit(id)).toMatchObject({
      state: "active",
      available: 6000,
      lapsed: 0,
    });
    await f.staff.mutation(api.registrationCredits.voidCredit, {
      id,
      reason: "Issued twice",
    });
    expect(await f.credit(id)).toMatchObject({ state: "voided", available: 0 });
    expect(await f.kinds(id)).toEqual([
      "issued",
      "adjusted",
      "expired",
      "reinstated",
      "voided",
    ]);
    expect((await f.reserve(f.holder)).credit).toBeUndefined();
  });

  it("finds credits by the start of an email and never returns the token", async () => {
    const f = await fixture();
    await f.issue(500);
    await f.issue(700, null, { email: "zed@example.test" });
    const { page } = await f.staff.query(api.registrationCredits.list, {
      search: "PAT@",
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(page.map((row) => row.email)).toEqual([HOLDER]);
    expect(page[0]).not.toHaveProperty("token");
  });
});

describe("whose credit a checkout can use", () => {
  it("applies a signed-in person's credit, soonest to expire first", async () => {
    const f = await fixture();
    const later = await f.issue(6000, "2027-12-31");
    const never = await f.issue(9000, null);
    const sooner = await f.issue(3000, "2027-02-28");
    const order = await f.reserve(f.holder);
    expect(order).toMatchObject({ status: "hold", credit: PRICE });
    expect((await f.order(order.orderId)).credit?.uses).toEqual([
      { creditId: sooner.id, cents: 3000 },
      { creditId: later.id, cents: 6000 },
      { creditId: never.id, cents: 1000 },
    ]);
  });

  it("ignores a typed email that nobody signed in with", async () => {
    const f = await fixture();
    const { id } = await f.issue(20_000);
    const order = await f.reserve(f.t);
    expect(order.credit).toBeUndefined();
    expect((await f.order(order.orderId)).credit).toBeUndefined();
    expect((await f.credit(id)).available).toBe(20_000);
  });

  it("ignores an account whose email was never verified", async () => {
    const f = await fixture();
    await f.issue(20_000);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.ids.holder, { emailVerificationTime: undefined });
    });
    expect((await f.reserve(f.holder)).credit).toBeUndefined();
  });

  it("lets a guest redeem a code, and lets a signed-in person decline", async () => {
    const f = await fixture();
    const { code } = await f.issue(4000);
    const redeemed = await f.t.mutation(api.registrationCredits.redeem, {
      code: code.toLowerCase(),
    });
    if (!redeemed.ok) {
      throw new Error(redeemed.message);
    }
    expect(redeemed.available).toBe(4000);
    const guest = await f.reserve(f.t, {
      token: redeemed.token,
      purchaser: "friend@example.test",
      selfPaced: true,
    });
    expect(guest.credit).toBe(4000);
    await f.issue(4000);
    expect((await f.reserve(f.holder, { account: false })).credit).toBe(
      undefined
    );
  });

  it("limits code guesses, counting the wrong ones", async () => {
    const f = await fixture();
    const { code } = await f.issue(4000);
    const guess = (value: string) =>
      f.t.mutation(api.registrationCredits.redeem, { code: value });
    for (let attempt = 0; attempt < 10; attempt += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: guesses arrive one at a time
      expect(await guess("TI-0000-0000")).toMatchObject({
        ok: false,
        message: expect.stringMatching(MISSPELLED),
      });
    }
    await expect(guess(code)).rejects.toThrow("Too many attempts");
  });

  it("refuses a code that isn't a token", async () => {
    const f = await fixture();
    const { code } = await f.issue(4000);
    expect((await f.reserve(f.t, { token: code })).credit).toBeUndefined();
  });
});

describe("holding and spending", () => {
  it("never spends the same credit in two checkouts", async () => {
    const f = await fixture();
    const { id } = await f.issue(12_000);
    const orders = await Promise.all([
      f.reserve(f.holder),
      f.reserve(f.holder),
      f.reserve(f.holder),
    ]);
    expect(orders.map((order) => order.credit)).toEqual([
      10_000,
      2000,
      undefined,
    ]);
    expect(await f.credit(id)).toMatchObject({ available: 0, held: 12_000 });
  });

  it("covers tax with credit and charges the card only what's left", async () => {
    const f = await fixture();
    const { id } = await f.issue(6000);
    const order = await f.reserve(f.holder);
    expect(await f.priced(order, 880)).toEqual({
      subtotal: PRICE,
      tax: 880,
      credit: 6000,
      due: 4880,
    });
    await f.pay(order, 4880);
    expect(await f.order(order.orderId)).toMatchObject({
      status: "settled",
      source: "stripe-test",
      total: PRICE,
      tax: 880,
      credit: { applied: 6000, due: 4880 },
    });
    expect(await f.credit(id)).toMatchObject({ available: 0, held: 0 });
    expect(await f.kinds(id)).toEqual(["issued", "held", "used"]);
  });

  it("refuses a card payment for anything but the amount left", async () => {
    const f = await fixture();
    await f.issue(6000);
    const order = await f.reserve(f.holder);
    await f.priced(order, 880);
    await expect(f.pay(order, 10_880)).rejects.toThrow("authoritative quote");
  });

  it("confirms a fully covered order without a card and sends a receipt", async () => {
    const f = await fixture();
    const { id } = await f.issue(15_000);
    const order = await f.reserve(f.holder);
    const confirm = () =>
      f.holder.mutation(api.registrationCredits.confirm, {
        orderId: order.orderId,
        requestKey: order.requestKey,
      });
    await expect(confirm()).rejects.toThrow("balance to pay");
    expect(await f.priced(order, 880)).toMatchObject({
      credit: 10_880,
      due: 0,
    });
    await confirm();
    await confirm();
    expect(await f.order(order.orderId)).toMatchObject({
      status: "settled",
      source: "credit",
    });
    expect(await f.credit(id)).toMatchObject({ available: 4120, held: 0 });
    const [receipt] = await f.jobs("receipt:");
    const mail = await f.t.mutation(internal.registrationMail.claim, {
      id: receipt?._id as Id<"registrationJobs">,
    });
    expect(mail?.details).toContainEqual({
      label: "Paid with account credit",
      value: "$108.80",
    });
    expect(mail?.body).toContain("nothing was charged to a card");
    const [notice] = await f.jobs("staff-registration:");
    expect(notice?.body).toContain("Paid with account credit: $108.80");
  });

  it("gives credit back when a checkout is abandoned or its hold expires", async () => {
    const f = await fixture();
    const { id } = await f.issue(5000);
    const left = await f.reserve(f.holder);
    await f.holder.mutation(api.registration.abandon, {
      orderId: left.orderId,
      requestKey: left.requestKey,
    });
    expect(await f.credit(id)).toMatchObject({ available: 5000, held: 0 });
    await f.reserve(f.holder);
    expect((await f.credit(id)).available).toBe(0);
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    await f.t.mutation(internal.registrationPayments.expire, {});
    expect(await f.credit(id)).toMatchObject({ available: 5000, held: 0 });
    expect(await f.kinds(id)).toEqual([
      "issued",
      "held",
      "released",
      "held",
      "released",
    ]);
  });

  it("leaves only the card part refundable when payment lands after the hold", async () => {
    const f = await fixture();
    const { id } = await f.issue(6000);
    const order = await f.reserve(f.holder);
    await f.priced(order);
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: order.orderId,
      session: `cs_${order.orderId}`,
      secret: "secret",
      due: 4000,
    });
    vi.setSystemTime(Date.now() + 2 * 3_600_000);
    await f.t.mutation(internal.registrationPayments.expire, {});
    await f.t.mutation(internal.registrationPayments.paymentEvent, {
      eventId: key(),
      orderId: order.orderId,
      session: `cs_${order.orderId}`,
      amount: 4000,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.completed",
      paymentIntent: "pi_late",
    });
    expect((await f.order(order.orderId)).status).toBe("exception");
    expect((await f.credit(id)).available).toBe(6000);
    const refund = (cents: number) =>
      f.staff.mutation(api.registrationPayments.requestRefund, {
        orderId: order.orderId,
        cents,
        key: key(),
        reason: "Late",
      });
    await expect(refund(4001)).rejects.toThrow("exceeds");
    await refund(4000);
  });
});

describe("expiration", () => {
  it("stops applying after the last day, even before the sweep runs", async () => {
    const f = await fixture();
    const { code } = await f.issue(5000, "2027-01-10");
    vi.setSystemTime(new Date("2027-01-11T07:59:00Z"));
    expect(
      await f.t.mutation(api.registrationCredits.redeem, { code })
    ).toMatchObject({ ok: true });
    vi.setSystemTime(new Date("2027-01-11T08:00:00Z"));
    expect(
      await f.t.mutation(api.registrationCredits.redeem, { code })
    ).toMatchObject({ ok: false, message: expect.stringContaining("expired") });
    expect((await f.reserve(f.holder)).credit).toBeUndefined();
  });

  it("honors a hold made before expiration, but not one given back after", async () => {
    const f = await fixture();
    const { id } = await f.issue(20_000, "2027-01-10");
    vi.setSystemTime(new Date("2027-01-11T07:55:00Z"));
    const kept = await f.reserve(f.holder);
    const dropped = await f.reserve(f.holder);
    vi.setSystemTime(new Date("2027-01-11T08:01:00Z"));
    await f.t.mutation(internal.registrationCredits.expire, {});
    await f.priced(kept);
    await f.holder.mutation(api.registrationCredits.confirm, {
      orderId: kept.orderId,
      requestKey: kept.requestKey,
    });
    expect((await f.order(kept.orderId)).status).toBe("settled");
    await f.holder.mutation(api.registration.abandon, {
      orderId: dropped.orderId,
      requestKey: dropped.requestKey,
    });
    expect(await f.credit(id)).toMatchObject({
      state: "expired",
      available: 0,
      held: 0,
      lapsed: 10_000,
    });
  });

  it("won't draw more from a credit that expired mid-checkout", async () => {
    const f = await fixture();
    const { id } = await f.issue(20_000, "2027-01-05");
    const order = await f.reserve(f.holder);
    const expires = (await f.credit(id)).expires ?? 0;
    await f.t.run(
      async (ctx) =>
        await ctx.db.patch(order.orderId, { expires: expires + 600_000 })
    );
    vi.setSystemTime(expires + 1);
    expect(await f.priced(order, 880)).toMatchObject({
      credit: PRICE,
      due: 880,
    });
  });

  it("emails the balance as it stands, zero included, and never a dead credit", async () => {
    const f = await fixture();
    const send = async () => {
      const queued = (await f.jobs("credit:")).at(-1);
      if (!queued) {
        throw new Error("Email missing");
      }
      return await f.t.mutation(internal.registrationMail.claim, {
        id: queued._id,
      });
    };
    const { id } = await f.issue(10_000, "2027-01-05");
    const adjust = (available: number, notify: boolean) =>
      f.staff.mutation(api.registrationCredits.adjust, {
        id,
        available,
        reason: "Correction",
        notify,
      });
    await adjust(4000, false);
    expect(await send()).toMatchObject({
      subject: "You have $40.00 in Taylored Instruction credit",
      credit: { balance: 4000 },
    });
    vi.setSystemTime(Date.now() + 1000);
    await adjust(0, true);
    expect(await send()).toMatchObject({
      subject: "Your Taylored Instruction credit is now $0.00",
    });
    vi.setSystemTime(Date.now() + 1000);
    await adjust(3000, true);
    vi.setSystemTime(((await f.credit(id)).expires ?? 0) + 1);
    expect(await send()).toBeNull();
  });

  it("reminds once, two weeks ahead", async () => {
    const f = await fixture();
    await f.issue(5000, "2027-03-01", { notify: false });
    await f.t.mutation(internal.registrationCredits.remind, {});
    expect(await f.jobs("credit:")).toEqual([]);
    vi.setSystemTime(new Date("2027-02-20T18:00:00Z"));
    await f.t.mutation(internal.registrationCredits.remind, {});
    await f.t.mutation(internal.registrationCredits.remind, {});
    expect((await f.jobs("credit:")).map((job) => job.subject)).toEqual([
      "Your $50.00 in Taylored Instruction credit expires soon",
    ]);
  });
});

describe("refunding to credit", () => {
  async function paidOrder(
    f: Awaited<ReturnType<typeof fixture>>,
    attendees = 1
  ) {
    const order = await f.reserve(f.t, { claim: false, attendees });
    await f.pay(order, PRICE * attendees);
    return order;
  }

  it("cancels the seat, issues credit for what was paid, and moves no money", async () => {
    const f = await fixture();
    const order = await paidOrder(f, 2);
    const [seat] = await f.seats(order.orderId);
    const args = {
      orderId: order.orderId,
      seatIds: [seat?._id as Id<"registrationSeats">],
      expires: "2028-01-04",
      reason: "Can't make it",
      key: key(),
    };
    const result = await f.staff.mutation(
      api.registrationCredits.refundToCredit,
      args
    );
    expect(result).toMatchObject({ cents: PRICE, canceled: 1 });
    expect(
      await f.staff.mutation(api.registrationCredits.refundToCredit, args)
    ).toMatchObject({ creditId: result.creditId });
    expect(await f.credit(result.creditId)).toMatchObject({
      email: HOLDER,
      available: PRICE,
      source: "refund",
      orderId: order.orderId,
    });
    expect((await f.seats(order.orderId)).map((s) => s.state)).toEqual([
      "canceled",
      "active",
    ]);
    expect(await f.order(order.orderId)).toMatchObject({
      refunded: PRICE,
      refundedToCredit: PRICE,
      refundReserved: 0,
    });
    expect(
      await f.t.query(internal.registrationPayments.pendingRefunds, {})
    ).toEqual([]);
    const [canceled] = await f.jobs("cancel:");
    expect(canceled?.body).toContain("returned as account credit");
    expect(await f.jobs("credit:")).toHaveLength(1);
  });

  it("refunds only what's left of an attendee, with their share of the tax", async () => {
    const f = await fixture();
    const order = await f.reserve(f.t, { claim: false, attendees: 2 });
    await f.pay(order, PRICE * 2, 2001);
    const [one, two] = (await f.seats(order.orderId)).map((seat) => seat._id);
    if (!(one && two)) {
      throw new Error("Seats missing");
    }
    const refund = (seatIds: Id<"registrationSeats">[], amount?: number) =>
      f.staff.mutation(api.registrationCredits.refundToCredit, {
        orderId: order.orderId,
        seatIds,
        cents: amount,
        expires: null,
        reason: "Refund",
        key: key(),
      });
    const left = (seatIds: Id<"registrationSeats">[]) =>
      f.staff.query(api.registrationCredits.refundAmount, {
        orderId: order.orderId,
        seatIds,
      });
    expect(await left([one, two])).toBe(22_001);
    await refund([], 4000);
    expect(await left([one])).toBe(7001);
    expect(await left([two])).toBe(11_000);
    expect((await refund([one])).cents).toBe(7001);
    expect(await left([one])).toBe(0);
    expect(await left([two])).toBe(11_000);
    expect((await refund([two])).cents).toBe(11_000);
    expect(await f.order(order.orderId)).toMatchObject({ refunded: 22_001 });
  });

  it("remembers an attendee's refunded tax after their email is corrected", async () => {
    const f = await fixture();
    const order = await f.reserve(f.t, { claim: false, attendees: 2 });
    await f.pay(order, PRICE * 2, 2000);
    const [one, two] = (await f.seats(order.orderId)).map((seat) => seat._id);
    if (!(one && two)) {
      throw new Error("Seats missing");
    }
    const { orderId } = order;
    await f.staff.mutation(api.registrationPayments.requestRefund, {
      orderId,
      cents: 100,
      key: key(),
      reason: "Discount",
    });
    await f.staff.mutation(api.registrationCredits.refundToCredit, {
      orderId,
      seatIds: [two],
      expires: null,
      reason: "Refund",
      key: key(),
    });
    await f.t.run(async (ctx) => await ctx.db.patch(two, { state: "active" }));
    await f.staff.mutation(api.registrationAttendees.updateContact, {
      seatId: two,
      firstName: "Student",
      lastName: "Corrected",
      email: "corrected@example.test",
    });
    const left = (seatId: Id<"registrationSeats">) =>
      f.staff.query(api.registrationCredits.refundAmount, {
        orderId,
        seatIds: [seatId],
      });
    expect(await left(two)).toBe(0);
    expect(await left(one)).toBe(10_900);
  });

  it("cancels an attendee listed twice only once", async () => {
    const f = await fixture();
    const order = await paidOrder(f, 2);
    const [seat] = await f.seats(order.orderId);
    const id = seat?._id as Id<"registrationSeats">;
    const result = await f.staff.mutation(
      api.registrationCredits.refundToCredit,
      {
        orderId: order.orderId,
        seatIds: [id, id],
        expires: null,
        reason: "Can't make it",
        key: key(),
      }
    );
    expect(result).toMatchObject({ canceled: 1, cents: PRICE });
    const session = await f.t.run(
      async (ctx) => await ctx.db.get(f.ids.session)
    );
    expect(session?.reserved).toBe(1);
  });

  it("can't return the same payment twice, by card or credit", async () => {
    const f = await fixture();
    const order = await paidOrder(f);
    await f.staff.mutation(api.registrationCredits.refundToCredit, {
      orderId: order.orderId,
      seatIds: [],
      cents: 6000,
      expires: null,
      reason: "Partial",
      key: key(),
      notify: false,
    });
    await expect(
      f.staff.mutation(api.registrationPayments.requestRefund, {
        orderId: order.orderId,
        cents: 4001,
        key: key(),
        reason: "Too much",
      })
    ).rejects.toThrow("exceeds");
    await expect(
      f.staff.mutation(api.registrationCredits.refundToCredit, {
        orderId: order.orderId,
        seatIds: [],
        cents: 4001,
        expires: null,
        reason: "Too much",
        key: key(),
      })
    ).rejects.toThrow("$40.00");
    expect(await f.jobs("credit:")).toEqual([]);
  });

  it("splits a part-credit order: the card gets back only its share", async () => {
    const f = await fixture();
    await f.issue(6000);
    const order = await f.reserve(f.holder);
    await f.priced(order);
    await f.pay(order, 4000);
    const card = (cents: number) =>
      f.staff.mutation(api.registrationPayments.requestRefund, {
        orderId: order.orderId,
        cents,
        key: key(),
        reason: "Refund",
      });
    await expect(card(4001)).rejects.toThrow("exceeds");
    await card(4000);
    const back = await f.staff.mutation(
      api.registrationCredits.refundToCredit,
      {
        orderId: order.orderId,
        seatIds: [],
        cents: 6000,
        expires: null,
        reason: "The credit part",
        key: key(),
      }
    );
    expect(back.cents).toBe(6000);
  });

  it("counts money once on the dashboard when credit is spent again", async () => {
    const f = await fixture();
    const first = await paidOrder(f);
    await f.staff.mutation(api.registrationCredits.refundToCredit, {
      orderId: first.orderId,
      seatIds: [],
      expires: null,
      cents: PRICE,
      reason: "Moving classes",
      key: key(),
    });
    const second = await f.reserve(f.holder);
    await f.priced(second);
    await f.holder.mutation(api.registrationCredits.confirm, {
      orderId: second.orderId,
      requestKey: second.requestKey,
    });
    const summary = await f.staff.query(api.registrationDashboard.summary, {});
    expect(summary.revenue).toBe(PRICE);
  });
});

it("holds credit on an emailed payment request", async () => {
  const f = await fixture();
  await f.issue(4000);
  const requestKey = key();
  const { orderId } = await f.staff.mutation(api.registration.reserve, {
    courseId: f.ids.course,
    sessionId: f.ids.session,
    requestKey,
    purchaser: HOLDER,
    purchaserName: "Pat Doe",
    attendees: [
      {
        name: "Pat Doe",
        email: HOLDER,
        selected: [],
        waived: [],
        answers: [],
      },
    ],
    admin: { overbook: false, reason: "Phone booking", payment: "unpaid" },
  });
  const started = await f.holder.mutation(
    api.registrationPayments.beginRequestedPayment,
    {
      orderId,
      requestKey,
      cancellationPolicy: agreement,
      credit: { account: true },
    }
  );
  expect(started.credit).toBe(4000);
});
