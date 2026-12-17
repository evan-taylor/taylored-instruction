import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { hash } from "../../convex/registrationHelpers";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { orderReference } from "../../shared/registration/domain";
import { staffNoticeEmail } from "../../shared/registration/staff-notice-email";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ORIGIN = "https://tayloredinstruction.com";
const INFO = "info@tayloredinstruction.com";
const GROUP_INVOICE =
  /How: Group invoice paid online \(TI-\d{4}-\d{4}, billed to Clark County YMCA\)/u;
const bill = {
  billToName: "Clark County YMCA",
  billToEmail: "ap@example.test",
  billToAddress: "1 Main St",
  city: "Vancouver",
  state: "WA",
  postalCode: "98660",
  country: "US",
  poNumber: "",
  notes: "",
  dueDays: 30,
};

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const mask = await ctx.db.insert("registrationMaterials", {
      title: "Pocket mask",
      kind: "link",
      url: "https://example.test/mask",
      version: 1,
      archived: false,
    });
    const settings = {
      tuition: 10_000,
      materials: [
        {
          id: "mask",
          materialId: mask,
          title: "Pocket mask",
          policy: "optional" as const,
          cents: 1500,
        },
      ],
      questions: [],
      outcomes: [],
      emails: [],
      cutoffMinutes: 120,
    };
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
      slug: "heartcode",
      title: "HeartCode BLS Online",
      description: "Test",
      delivery: "self-paced",
      publication: "published",
      settings: { ...settings, tuition: 3500, materials: [] },
      enrollmentOpen: true,
      revision: 1,
    });
    const start = Date.UTC(2027, 0, 9, 17);
    const session = await ctx.db.insert("registrationSessions", {
      courseId: course,
      title: "BLS Provider",
      code: "bls-vancouver",
      publication: "published",
      visibility: "public",
      state: "open",
      capacity: 10,
      reserved: 5,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "first",
          start,
          end: start + 4 * HOUR,
          location: "2101 E 4th Plain Blvd, Vancouver, WA",
          instructions: "Door code 4417",
          sequence: 0,
        },
      ],
      firstStart: start,
      lastEnd: start + 4 * HOUR,
      overrides: {},
      revision: 1,
      instructors: [],
      offerMinutes: 1440,
    });
    await ctx.db.insert("registrationCoupons", {
      code: "SAVE10",
      type: "percent",
      amount: 10,
      materialIds: [],
      allMaterials: false,
      courseIds: [],
      expires: Date.now() + 30 * DAY,
      limit: 50,
      reserved: 0,
      consumed: 0,
      disabled: false,
    });
    return { admin, course, selfPaced, session };
  });
  return {
    t,
    ...ids,
    admin: t.withIdentity({ subject: `${ids.admin}|session` }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function person(name: string, selected: string[] = []) {
  return {
    name,
    email: `${name.split(" ")[0]?.toLowerCase()}@example.test`,
    phone: "503-555-0123",
    selected,
    waived: [],
    answers: [],
  };
}

function reserve(
  f: Fixture,
  extra: {
    attendees?: ReturnType<typeof person>[];
    coupon?: string;
    courseId?: Id<"registrationCourses">;
    sessionId?: Id<"registrationSessions">;
    invitation?: string;
  } = {}
) {
  const { attendees, ...rest } = extra;
  return f.t.mutation(api.registration.reserve, {
    courseId: f.course,
    sessionId: f.session,
    requestKey: crypto.randomUUID(),
    purchaser: "tori@example.test",
    purchaserName: "Tori Birdsong",
    purchaserPhone: "503-555-0199",
    cancellationPolicy: agreement,
    attendees: attendees ?? [person("Sam Lee")],
    ...rest,
  });
}

async function pay(
  f: Fixture,
  order: { orderId: Id<"registrationOrders">; total: number },
  eventId = `evt_${order.orderId}`
) {
  const session = `cs_${order.orderId}`;
  await f.t.mutation(internal.registrationPayments.attachCheckout, {
    orderId: order.orderId,
    session,
    secret: "secret",
  });
  await f.t.mutation(internal.registrationPayments.paymentEvent, {
    orderId: order.orderId,
    session,
    eventId,
    amount: order.total,
    currency: "usd",
    paid: true,
    live: false,
    type: "checkout.session.completed",
    paymentIntent: `pi_${order.orderId}`,
  });
}

function notices(f: Fixture) {
  return f.t.run(async (ctx) =>
    (await ctx.db.query("registrationJobs").collect()).filter((job) =>
      job.key.startsWith("staff-registration:")
    )
  );
}

async function onlyNotice(f: Fixture) {
  const jobs = await notices(f);
  expect(jobs).toHaveLength(1);
  const [job] = jobs;
  if (!job) {
    throw new Error("No staff notice");
  }
  return job;
}

describe("staff email for new registrations", () => {
  it("sends one email for a paid public checkout, with the order's details", async () => {
    const f = await fixture();
    const order = await reserve(f, {
      coupon: "SAVE10",
      attendees: [person("Sam Lee", ["mask"]), person("Ana Ruiz")],
    });
    expect(await notices(f)).toHaveLength(0);

    await pay(f, order);
    const job = await onlyNotice(f);
    expect(job.recipient).toBe(INFO);
    expect(job.replyTo).toBe("tori@example.test");
    expect(job.subject).toBe(
      "New registration: BLS Provider, Sat, Jan 9: Sam Lee (+1)"
    );
    expect(job.body).toContain("New class registration");
    expect(job.body).toContain("How: Public checkout");
    expect(job.body).toContain("Saturday, January 9, 2027");
    expect(job.body).toContain("2101 E 4th Plain Blvd, Vancouver, WA");
    expect(job.body).not.toContain("Door code");
    expect(job.body).toContain("Seats: 7 of 10 filled (3 open)");
    expect(job.body).toContain(
      "- Sam Lee, sam@example.test, (503) 555-0123\n- Ana Ruiz, ana@example.test, (503) 555-0123"
    );
    expect(job.body).toContain(
      "Purchaser: Tori Birdsong, tori@example.test, (503) 555-0199"
    );
    expect(job.body).toContain("Total paid: $195.00");
    expect(job.body).toContain("Coupon: SAVE10 (−$20.00)");
    expect(job.body).toContain("- Pocket mask (Sam Lee): $15.00");
    expect(job.body).toContain(
      `Order reference: ${orderReference(order.orderId)}`
    );

    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: job._id,
    });
    expect(claimed?.replyTo).toBe("tori@example.test");
    expect(claimed?.staffNotice?.links).toEqual([
      {
        label: "Open roster",
        url: `/admin/sessions/${f.session}?tab=roster`,
      },
      {
        label: "View order",
        url: `/admin/registrations?order=${order.orderId}`,
      },
    ]);
    if (!claimed?.staffNotice) {
      throw new Error("Not claimed as a staff notice");
    }
    expect(claimed.staffNotice.mail).toMatchObject({
      how: "Public checkout",
      course: "BLS Provider",
      session: { reserved: 7, capacity: 10 },
      attendees: [
        { name: "Sam Lee", email: "sam@example.test" },
        { name: "Ana Ruiz", email: "ana@example.test" },
      ],
      purchaser: { name: "Tori Birdsong", email: "tori@example.test" },
      coupon: "SAVE10",
      discount: 2000,
      total: 19_500,
      reference: orderReference(order.orderId),
    });
    const email = staffNoticeEmail(
      {
        subject: claimed.subject,
        body: claimed.body,
        links: claimed.staffNotice.links,
        mail: claimed.staffNotice.mail,
      },
      ORIGIN
    );
    expect(email.subject).toBe(claimed.subject);
    expect(email.text).toContain("Seats: 7 of 10 filled (3 open)");
    expect(email.text).toContain(
      `Open roster: ${ORIGIN}/admin/sessions/${f.session}?tab=roster`
    );
    expect(email.text).toContain(
      `View order: ${ORIGIN}/admin/registrations?order=${order.orderId}`
    );
    expect(email.text).toContain("Reply to this email to reach the purchaser.");
    expect(email.html).toContain("/email/logo.png");
    expect(email.html).toContain(">New registration</h1>");
    expect(email.html).toContain("7 of 10 filled");
    expect(email.html).toContain('href="mailto:sam@example.test"');
    expect(email.html).toContain('href="tel:+15035550123"');
    expect(email.html).toContain('href="mailto:tori@example.test"');
    expect(email.html).toContain("Coupon SAVE10");
    expect(email.html).toContain("−$20.00");
    expect(email.html).toContain("Total paid");
    expect(email.html).toContain("$195.00");
    expect(email.html).toContain(orderReference(order.orderId));
    expect(email.html).toContain(
      `href="${ORIGIN}/admin/registrations?order=${order.orderId}"`
    );
    expect(email.html).toContain("Taylored Instruction LLC");
    expect(email.html).not.toContain("Unsubscribe");
    expect(email.html).not.toContain("Questions? Reply to this email or call");
  });

  it("renders the stored body in the branded template when the order is gone", () => {
    const email = staffNoticeEmail(
      {
        subject: "New registration: BLS Provider",
        body: "New class registration\nHow: Public checkout",
        links: [],
      },
      ORIGIN
    );
    expect(email.html).toContain("/email/logo.png");
    expect(email.html).toContain("How: Public checkout");
    expect(email.text).toContain(
      "New class registration\nHow: Public checkout"
    );
  });

  it("doesn't send twice when Stripe redelivers or sends a second paid event", async () => {
    const f = await fixture();
    const order = await reserve(f);
    await pay(f, order, "evt_first");
    await pay(f, order, "evt_first");
    await f.t.mutation(internal.registrationPayments.paymentEvent, {
      orderId: order.orderId,
      session: `cs_${order.orderId}`,
      eventId: "evt_async_succeeded",
      amount: order.total,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.async_payment_succeeded",
      paymentIntent: `pi_${order.orderId}`,
    });
    await onlyNotice(f);
  });

  it("sends nothing for holds that are abandoned, expire, or fail", async () => {
    const f = await fixture();
    const walked = await reserve(f);
    await f.t.run((ctx) =>
      ctx.db.patch(walked.orderId, { requestKey: "k".repeat(32) })
    );
    await f.t.mutation(api.registration.abandon, {
      orderId: walked.orderId,
      requestKey: "k".repeat(32),
    });
    const failed = await reserve(f, { attendees: [person("Ana Ruiz")] });
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: failed.orderId,
      session: "cs_failed",
      secret: "secret",
    });
    await f.t.mutation(internal.registrationPayments.paymentEvent, {
      orderId: failed.orderId,
      session: "cs_failed",
      eventId: "evt_expired",
      amount: failed.total,
      currency: "usd",
      paid: false,
      live: false,
      type: "checkout.session.expired",
    });
    const held = await reserve(f, { attendees: [person("Kai Moss")] });
    await f.t.run((ctx) =>
      ctx.db.patch(held.orderId, { expires: Date.now() - 1 })
    );
    await f.t.mutation(internal.registrationPayments.expire, {});
    expect(await notices(f)).toHaveLength(0);
  });

  it("sends for a $0 registration confirmed inside reserve", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      const course = await ctx.db.get(f.course);
      if (course) {
        await ctx.db.patch(f.course, {
          settings: { ...course.settings, tuition: 0 },
        });
      }
    });
    const order = await reserve(f);
    expect(order.status).toBe("settled");
    const job = await onlyNotice(f);
    expect(job.body).toContain("How: Public checkout");
    expect(job.body).toContain("Total paid: $0.00");
  });

  it("labels a self-paced order and links the order instead of a roster", async () => {
    const f = await fixture();
    const order = await reserve(f, {
      courseId: f.selfPaced,
      sessionId: undefined,
    });
    await pay(f, order);
    const job = await onlyNotice(f);
    expect(job.subject).toBe(
      "New registration: HeartCode BLS Online, self-paced: Sam Lee"
    );
    expect(job.body).toContain("New self-paced course order");
    expect(job.body).not.toContain("Seats:");
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: job._id,
    });
    expect(claimed?.staffNotice?.links).toEqual([
      {
        label: "View order",
        url: `/admin/registrations?order=${order.orderId}`,
      },
    ]);
  });

  it("sends when a waitlist offer is accepted and paid", async () => {
    const f = await fixture();
    const token = crypto.randomUUID();
    await f.t.run(async (ctx) =>
      ctx.db.insert("registrationWaitlist", {
        sessionId: f.session,
        name: "Sam Lee",
        email: "sam@example.test",
        state: "offered",
        tokenHash: await hash(token),
        expires: Date.now() + DAY,
      })
    );
    const order = await reserve(f, { invitation: token });
    await pay(f, order);
    const job = await onlyNotice(f);
    expect(job.body).toContain("How: Public checkout from a waitlist offer");
  });

  it("doesn't label a later normal checkout after an abandoned offer checkout", async () => {
    const f = await fixture();
    const token = crypto.randomUUID();
    await f.t.run(async (ctx) =>
      ctx.db.insert("registrationWaitlist", {
        sessionId: f.session,
        name: "Sam Lee",
        email: "sam@example.test",
        state: "offered",
        tokenHash: await hash(token),
        expires: Date.now() + DAY,
      })
    );
    const offered = await reserve(f, { invitation: token });
    await f.t.run((ctx) =>
      ctx.db.patch(offered.orderId, { requestKey: "w".repeat(32) })
    );
    await f.t.mutation(api.registration.abandon, {
      orderId: offered.orderId,
      requestKey: "w".repeat(32),
    });
    await pay(f, await reserve(f));
    const job = await onlyNotice(f);
    expect(job.body).toContain("How: Public checkout\n");
  });

  it("sends when an organization billing code covers a public registration", async () => {
    const f = await fixture();
    const organizationId = await f.admin.mutation(
      api.registrationGroups.saveOrganization,
      {
        name: "Acme Health",
        contactName: "Pat Payables",
        contactEmail: "ap@acme.example.test",
        phone: "",
        address: "1 Main St",
        city: "Vancouver",
        state: "WA",
        postalCode: "98660",
        country: "US",
        notes: "",
        archived: false,
      }
    );
    await f.admin.mutation(api.registrationBilling.saveBillingCode, {
      organizationId,
      code: "ACMEBLS",
      pricing: "full",
      amount: 0,
      courseIds: [],
      active: true,
    });
    const order = await reserve(f, { coupon: "ACMEBLS" });
    expect(order.status).toBe("settled");
    const job = await onlyNotice(f);
    expect(job.body).toContain(
      "How: Public checkout with the Acme Health billing code"
    );
    expect(job.body).toContain("covered by Acme Health");
  });

  describe("group invoices and staff enrollments", () => {
    async function staffOrder(
      f: Fixture,
      payment: "unpaid" | "offline" | "waived"
    ) {
      return await f.admin.mutation(api.registration.reserve, {
        courseId: f.course,
        sessionId: f.session,
        requestKey: crypto.randomUUID(),
        purchaser: "tori@example.test",
        purchaserName: "Tori Birdsong",
        purchaserPhone: "503-555-0199",
        attendees: [person("Sam Lee"), person("Ana Ruiz")],
        admin: { payment, overbook: false, reason: "YMCA group" },
      });
    }
    async function invoiced(f: Fixture) {
      const { orderId } = await staffOrder(f, "unpaid");
      const invoiceId = await f.admin.mutation(
        api.registrationGroups.createInvoice,
        { orderId, ...bill }
      );
      const stripeInvoiceId = `in_${crypto.randomUUID()}`;
      await f.t.mutation(internal.registrationGroups.attachStripeInvoice, {
        id: invoiceId,
        stripeInvoiceId,
        stripeCustomerId: "cus_ymca",
        hostedUrl: "https://invoice.stripe.com/i/ymca",
        tax: 0,
      });
      return { orderId, invoiceId, stripeInvoiceId };
    }
    function invoicePaid(f: Fixture, stripeInvoiceId: string, eventId: string) {
      return f.t.mutation(internal.registrationGroups.invoicePaid, {
        eventId,
        stripeInvoiceId,
        amount: 20_000,
        tax: 0,
        currency: "usd",
        paymentIntent: "pi_ymca",
        live: false,
      });
    }

    it("sends when the group invoice is paid, not when the order or invoice is created", async () => {
      const f = await fixture();
      const { orderId, stripeInvoiceId } = await invoiced(f);
      expect(await notices(f)).toHaveLength(0);
      await f.admin.mutation(api.registrationOperations.releaseUnpaidAccess, {
        orderId,
        reason: "Early access",
      });
      expect(await notices(f)).toHaveLength(0);

      await invoicePaid(f, stripeInvoiceId, "evt_paid");
      await invoicePaid(f, stripeInvoiceId, "evt_paid");
      await invoicePaid(f, stripeInvoiceId, "evt_paid_again");
      const job = await onlyNotice(f);
      expect(job.body).toMatch(GROUP_INVOICE);
      expect(job.subject).toBe(
        "New registration: BLS Provider, Sat, Jan 9: Sam Lee (+1)"
      );
    });

    it("skips an invoice payment staff record offline", async () => {
      const f = await fixture();
      const { invoiceId } = await invoiced(f);
      await f.admin.mutation(api.registrationGroups.recordInvoicePayment, {
        id: invoiceId,
        reason: "Check 1042",
      });
      expect(await notices(f)).toHaveLength(0);
    });

    it("skips enrollments staff confirm themselves", async () => {
      const f = await fixture();
      await staffOrder(f, "offline");
      await f.admin.mutation(api.registration.reserve, {
        courseId: f.course,
        sessionId: f.session,
        requestKey: crypto.randomUUID(),
        purchaser: "kai@example.test",
        purchaserName: "Kai Moss",
        attendees: [person("Kai Moss")],
        admin: { payment: "waived", overbook: false, reason: "Comp seat" },
      });
      const unpaid = await f.admin.mutation(api.registration.reserve, {
        courseId: f.course,
        sessionId: f.session,
        requestKey: crypto.randomUUID(),
        purchaser: "lee@example.test",
        purchaserName: "Lee Park",
        attendees: [person("Lee Park")],
        admin: {
          payment: "unpaid",
          overbook: false,
          reason: "Free retake",
          tuition: 0,
          pricingNote: "Retake",
        },
      });
      expect(unpaid.status).toBe("settled");
      expect(await notices(f)).toHaveLength(0);
    });

    it("sends when the purchaser pays a staff booking online, labeled as such", async () => {
      const f = await fixture();
      const { orderId, total } = await staffOrder(f, "unpaid");
      await f.admin.mutation(api.registrationPayments.createPaymentLink, {
        orderId,
        requestKey: "r".repeat(32),
      });
      expect(await notices(f)).toHaveLength(0);
      await pay(f, { orderId, total });
      const job = await onlyNotice(f);
      expect(job.body).toContain(
        "How: Staff booking, paid online by the purchaser"
      );
    });
  });

  describe("settings", () => {
    it("defaults to on, sending to info@", async () => {
      const f = await fixture();
      expect(
        await f.admin.query(api.registrationStaffNotice.settings, {})
      ).toEqual({ enabled: true, recipients: [INFO] });
    });

    it("sends one email per configured address, still once per order", async () => {
      const f = await fixture();
      await f.admin.mutation(api.registrationStaffNotice.saveSettings, {
        enabled: true,
        recipients:
          " Info@TayloredInstruction.com, evan@example.test,info@tayloredinstruction.com ",
      });
      expect(
        await f.admin.query(api.registrationStaffNotice.settings, {})
      ).toEqual({ enabled: true, recipients: [INFO, "evan@example.test"] });
      const order = await reserve(f);
      await pay(f, order);
      await pay(f, order, "evt_again");
      expect((await notices(f)).map((job) => job.recipient).sort()).toEqual([
        "evan@example.test",
        INFO,
      ]);
    });

    it("sends nothing while turned off", async () => {
      const f = await fixture();
      await f.admin.mutation(api.registrationStaffNotice.saveSettings, {
        enabled: false,
        recipients: INFO,
      });
      await pay(f, await reserve(f));
      expect(await notices(f)).toHaveLength(0);
    });

    it("rejects bad addresses and non-staff callers", async () => {
      const f = await fixture();
      await expect(
        f.admin.mutation(api.registrationStaffNotice.saveSettings, {
          enabled: true,
          recipients: "info@tayloredinstruction.com, not-an-address",
        })
      ).rejects.toThrow("isn’t a valid email address");
      await expect(
        f.admin.mutation(api.registrationStaffNotice.saveSettings, {
          enabled: true,
          recipients: " , ",
        })
      ).rejects.toThrow("Add at least one address");
      await expect(
        f.t.mutation(api.registrationStaffNotice.saveSettings, {
          enabled: false,
          recipients: "attacker@example.test",
        })
      ).rejects.toThrow();
      await expect(
        f.t.query(api.registrationStaffNotice.settings, {})
      ).rejects.toThrow();
    });
  });
});
