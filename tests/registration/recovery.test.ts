import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Doc, Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { registrationEmailCampaign } from "../../shared/email-attribution";
import { recoveryEmail } from "../../shared/registration/email";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const ORIGIN = "https://tayloredinstruction.com";
const BUYER = "sam@example.test";
const TOKEN = /^[a-f0-9]{64}$/u;

function sessionFields(
  course: Id<"registrationCourses">,
  code: string,
  start: number
) {
  return {
    courseId: course,
    title: `BLS Provider, ${code}`,
    code,
    publication: "published" as const,
    visibility: "public" as const,
    state: "open" as const,
    capacity: 10,
    reserved: 0,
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
  };
}

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const course = await ctx.db.insert("registrationCourses", {
      slug: "bls",
      title: "BLS Provider",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings: {
        tuition: 10_000,
        materials: [],
        questions: [],
        outcomes: [],
        emails: [],
        cutoffMinutes: 120,
      },
      enrollmentOpen: true,
      revision: 1,
    });
    const session = await ctx.db.insert(
      "registrationSessions",
      sessionFields(course, "vancouver", Date.now() + 5 * DAY)
    );
    const other = await ctx.db.insert(
      "registrationSessions",
      sessionFields(course, "portland", Date.now() + 9 * DAY)
    );
    return { admin, course, session, other };
  });
  return {
    t,
    ...ids,
    admin: t.withIdentity({ subject: `${ids.admin}|session` }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function enter(
  f: Fixture,
  sessionId: Id<"registrationSessions"> = f.session,
  address = BUYER
) {
  return f.t.mutation(api.registrationRecovery.started, {
    sessionId,
    email: address,
    firstName: "Sam",
  });
}

function rows(f: Fixture) {
  return f.t.run((ctx) => ctx.db.query("registrationRecoveries").collect());
}

/** Moves every waiting follow-up past its delay and runs the cron. */
async function sweep(f: Fixture) {
  await f.t.run(async (ctx) => {
    const pending = await ctx.db.query("registrationRecoveries").collect();
    await Promise.all(
      pending
        .filter((row) => row.state === "pending")
        .map((row) => ctx.db.patch(row._id, { due: Date.now() - 1 }))
    );
  });
  await f.t.mutation(internal.registrationRecovery.sweep, {});
}

function jobs(f: Fixture) {
  return f.t.run(async (ctx) =>
    (await ctx.db.query("registrationJobs").collect()).filter((job) =>
      job.key.startsWith("recovery:")
    )
  );
}

async function reasonFor(f: Fixture, sessionId = f.session) {
  const row = (await rows(f)).find((r) => r.sessionId === sessionId);
  return row ? { state: row.state, reason: row.reason } : undefined;
}

function patchSession(
  f: Fixture,
  fields: Partial<Doc<"registrationSessions">>,
  id: Id<"registrationSessions"> = f.session
) {
  return f.t.run((ctx) => ctx.db.patch(id, fields));
}

async function reserve(
  f: Fixture,
  sessionId: Id<"registrationSessions">,
  purchaser = BUYER,
  attendee = BUYER
) {
  return await f.t.mutation(api.registration.reserve, {
    courseId: f.course,
    sessionId,
    requestKey: crypto.randomUUID(),
    purchaser,
    purchaserName: "Sam Rivera",
    purchaserPhone: "503-555-0123",
    cancellationPolicy: agreement,
    attendees: [
      {
        name: "Sam Rivera",
        email: attendee,
        phone: "503-555-0123",
        selected: [],
        waived: [],
        answers: [],
      },
    ],
  });
}

/** Marks a reserved order paid, as the Stripe webhook would. */
async function pay(f: Fixture, orderId: Id<"registrationOrders">) {
  await f.t.run(async (ctx) => {
    const settledAt = Date.now();
    await ctx.db.patch(orderId, { status: "settled", settledAt });
    const seats = await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
      .collect();
    await Promise.all(
      seats.map((seat) =>
        ctx.db.patch(seat._id, { state: "active", settledAt })
      )
    );
  });
}

/** Releases a reserved order unpaid, as the hold timeout would. */
async function abandonOrder(f: Fixture, orderId: Id<"registrationOrders">) {
  await f.t.run(async (ctx) => {
    await ctx.db.patch(orderId, { status: "expired" });
    const seats = await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
      .collect();
    await Promise.all(
      seats.map((seat) => ctx.db.patch(seat._id, { state: "canceled" }))
    );
    const order = await ctx.db.get(orderId);
    const session = order?.sessionId ? await ctx.db.get(order.sessionId) : null;
    if (session) {
      await ctx.db.patch(session._id, { reserved: 0 });
    }
  });
}

describe("finish-your-registration email", () => {
  it("records one start per address and session, due after the delay", async () => {
    const f = await fixture();
    await enter(f);
    await enter(f);
    await f.t.mutation(api.registrationRecovery.started, {
      sessionId: f.session,
      email: " SAM@example.test ",
    });
    const saved = await rows(f);
    expect(saved).toHaveLength(1);
    expect(saved[0]?.email).toBe(BUYER);
    expect(saved[0]?.firstName).toBe("Sam");
    expect(saved[0]?.due).toBeGreaterThan(Date.now() + 23.9 * HOUR);
    expect(saved[0]?.due).toBeLessThanOrEqual(Date.now() + DAY);
  });

  it("ignores invalid addresses", async () => {
    const f = await fixture();
    await f.t.mutation(api.registrationRecovery.started, {
      sessionId: f.session,
      email: "not-an-email",
    });
    expect(await rows(f)).toHaveLength(0);
  });

  it("waits for the delay before sending", async () => {
    const f = await fixture();
    await enter(f);
    await f.t.mutation(internal.registrationRecovery.sweep, {});
    expect((await rows(f))[0]?.state).toBe("pending");
    expect(await jobs(f)).toHaveLength(0);
  });

  it("sends exactly one email with a link back to the same class", async () => {
    const f = await fixture();
    await enter(f);
    await sweep(f);
    await sweep(f);
    const queued = await jobs(f);
    expect(queued).toHaveLength(1);
    expect(queued[0]?.recipient).toBe(BUYER);
    expect(queued[0]?.subject).toBe(
      "Finish registering for BLS Provider, vancouver"
    );
    expect((await rows(f))[0]?.state).toBe("sent");
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: queued[0]?._id as Id<"registrationJobs">,
    });
    expect(claimed?.campaign).toBe("registration_recovery");
    expect(claimed?.recovery).toMatchObject({
      firstName: "Sam",
      email: BUYER,
      course: "BLS Provider, vancouver",
      registerPath: "/s/vancouver",
    });
    expect(claimed?.recovery?.schedule).not.toContain("Door code");
    expect(claimed?.recovery?.unsubscribeToken).toMatch(TOKEN);
  });

  it("records a start when a public checkout is reserved, not a staff booking", async () => {
    const f = await fixture();
    await reserve(f, f.session);
    expect(await rows(f)).toHaveLength(1);
    await f.admin.mutation(api.registration.reserve, {
      courseId: f.course,
      sessionId: f.other,
      requestKey: crypto.randomUUID(),
      purchaser: "staff-booked@example.test",
      purchaserName: "Staff Booked",
      attendees: [
        {
          name: "Staff Booked",
          email: "staff-booked@example.test",
          selected: [],
          waived: [],
          answers: [],
        },
      ],
      admin: { overbook: false, reason: "Phone booking", payment: "unpaid" },
    });
    expect(await rows(f)).toHaveLength(1);
  });

  it("skips someone who paid for this class", async () => {
    const f = await fixture();
    await enter(f);
    await pay(f, (await reserve(f, f.session)).orderId);
    await sweep(f);
    expect(await reasonFor(f)).toEqual({
      state: "skipped",
      reason: "registered",
    });
    expect(await jobs(f)).toHaveLength(0);
  });

  it("skips someone still in checkout with a held seat", async () => {
    const f = await fixture();
    await enter(f);
    await reserve(f, f.session);
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("registered");
  });

  it("sends after a checkout was abandoned unpaid", async () => {
    const f = await fixture();
    const order = await reserve(f, f.session);
    await abandonOrder(f, order.orderId);
    await sweep(f);
    expect((await reasonFor(f))?.state).toBe("sent");
    expect(await jobs(f)).toHaveLength(1);
  });

  it("skips someone who paid for another date of the same course", async () => {
    const f = await fixture();
    await enter(f);
    await pay(f, (await reserve(f, f.other)).orderId);
    await sweep(f);
    expect(await reasonFor(f)).toEqual({
      state: "skipped",
      reason: "registered",
    });
  });

  it("skips a purchaser who paid for someone else's seat", async () => {
    const f = await fixture();
    await enter(f);
    await pay(
      f,
      (await reserve(f, f.other, BUYER, "coworker@example.test")).orderId
    );
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("registered");
  });

  it("skips someone who joined the waitlist", async () => {
    const f = await fixture();
    await enter(f);
    await patchSession(f, { reserved: 10 });
    await f.t.mutation(api.registrationWaitlist.join, {
      sessionId: f.session,
      name: "Sam Rivera",
      email: BUYER,
      phone: "503-555-0123",
    });
    await patchSession(f, { reserved: 0 });
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("joined the waitlist");
  });

  it("skips a full class", async () => {
    const f = await fixture();
    await enter(f);
    await patchSession(f, { reserved: 10 });
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("class full");
  });

  it("skips a canceled class", async () => {
    const f = await fixture();
    await enter(f);
    await patchSession(f, { state: "canceled" });
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("class canceled");
  });

  it("skips a class that starts within 24 hours", async () => {
    const f = await fixture();
    await enter(f);
    await patchSession(f, { firstStart: Date.now() + 20 * HOUR });
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("class starts within 24 hours");
  });

  it("skips a class in the past", async () => {
    const f = await fixture();
    await enter(f);
    await patchSession(f, { firstStart: Date.now() - HOUR });
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("registration closed");
  });

  it("skips a class no longer taking registrations", async () => {
    const f = await fixture();
    await enter(f);
    await f.t.run((ctx) => ctx.db.patch(f.course, { enrollmentOpen: false }));
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("registration closed");
  });

  it("skips an address that unsubscribed", async () => {
    const f = await fixture();
    await enter(f);
    await f.t.run((ctx) =>
      ctx.db.insert("emailPreferences", {
        email: BUYER,
        token: "t".repeat(64),
        unsubscribedAt: Date.now(),
        updatedAt: Date.now(),
      })
    );
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("unsubscribed");
  });

  it("honors an unsubscribe made through the email's link", async () => {
    const f = await fixture();
    await enter(f, f.session);
    await sweep(f);
    const [job] = await jobs(f);
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: job?._id as Id<"registrationJobs">,
    });
    await f.t.mutation(api.emailPreferences.unsubscribe, {
      token: claimed?.recovery?.unsubscribeToken ?? "",
    });
    await enter(f, f.other);
    await f.t.run(async (ctx) => {
      const sent = await ctx.db.query("registrationRecoveries").collect();
      await Promise.all(
        sent.map((row) =>
          row.sentAt
            ? ctx.db.patch(row._id, { sentAt: Date.now() - 8 * DAY })
            : null
        )
      );
    });
    await sweep(f);
    expect((await reasonFor(f, f.other))?.reason).toBe("unsubscribed");
  });

  it("skips everyone while the setting is off", async () => {
    const f = await fixture();
    await f.admin.mutation(api.registrationRecovery.saveSettings, {
      enabled: false,
      delayHours: 24,
    });
    await enter(f);
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("turned off");
    expect(await jobs(f)).toHaveLength(0);
  });

  it("sends at most one per address in 7 days", async () => {
    const f = await fixture();
    await enter(f, f.session);
    await enter(f, f.other);
    await sweep(f);
    const states = (await rows(f)).map((row) => row.state).sort();
    expect(states).toEqual(["sent", "skipped"]);
    expect((await rows(f)).find((row) => row.state === "skipped")?.reason).toBe(
      "emailed in the last 7 days"
    );
    expect(await jobs(f)).toHaveLength(1);
  });

  it("sends for another class once 7 days have passed", async () => {
    const f = await fixture();
    await enter(f, f.session);
    await sweep(f);
    await f.t.run(async (ctx) => {
      const [sent] = await ctx.db.query("registrationRecoveries").collect();
      if (sent) {
        await ctx.db.patch(sent._id, { sentAt: Date.now() - 8 * DAY });
      }
    });
    const second = await f.t.run(async (ctx) => {
      const course = await ctx.db.insert("registrationCourses", {
        slug: "heartsaver",
        title: "Heartsaver",
        description: "Test",
        delivery: "scheduled",
        publication: "published",
        settings: {
          tuition: 8000,
          materials: [],
          questions: [],
          outcomes: [],
          emails: [],
          cutoffMinutes: 0,
        },
        enrollmentOpen: true,
        revision: 1,
      });
      return await ctx.db.insert(
        "registrationSessions",
        sessionFields(course, "heartsaver", Date.now() + 6 * DAY)
      );
    });
    await enter(f, second);
    await sweep(f);
    expect((await reasonFor(f, second))?.state).toBe("sent");
  });

  it("cancels a queued email when they register before it goes out", async () => {
    const f = await fixture();
    await enter(f);
    await sweep(f);
    await pay(f, (await reserve(f, f.other)).orderId);
    const [job] = await jobs(f);
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: job?._id as Id<"registrationJobs">,
    });
    expect(claimed).toBeNull();
    const after = await f.t.run((ctx) =>
      ctx.db.get(job?._id as Id<"registrationJobs">)
    );
    expect(after?.state).toBe("canceled");
    expect(await reasonFor(f)).toEqual({
      state: "skipped",
      reason: "registered",
    });
  });

  it("uses the configured delay and validates it", async () => {
    const f = await fixture();
    await f.admin.mutation(api.registrationRecovery.saveSettings, {
      enabled: true,
      delayHours: 48,
    });
    await enter(f);
    expect((await rows(f))[0]?.due).toBeGreaterThan(Date.now() + 47.9 * HOUR);
    await expect(
      f.admin.mutation(api.registrationRecovery.saveSettings, {
        enabled: true,
        delayHours: 0,
      })
    ).rejects.toThrow("between 1 and 168");
    await expect(
      f.t.mutation(api.registrationRecovery.saveSettings, {
        enabled: false,
        delayHours: 24,
      })
    ).rejects.toThrow();
  });

  it("counts sends and the ones that paid afterwards for admins", async () => {
    const f = await fixture();
    await enter(f, f.session, BUYER);
    await enter(f, f.session, "lee@example.test");
    await sweep(f);
    await pay(f, (await reserve(f, f.other)).orderId);
    const overview = await f.admin.query(api.registrationRecovery.overview, {});
    expect(overview).toMatchObject({
      enabled: true,
      delayHours: 24,
      sent: 2,
      converted: 1,
      capped: false,
    });
    await expect(
      f.t.query(api.registrationRecovery.overview, {})
    ).rejects.toThrow();
  });
});

describe("finish-your-registration email review fixes", () => {
  it("does not count staff-released unpaid access as paid", async () => {
    const f = await fixture();
    await enter(f);
    await sweep(f);
    const order = await reserve(f, f.other);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(order.orderId, { status: "unpaid" });
      const seats = await ctx.db
        .query("registrationSeats")
        .withIndex("by_orderId", (q) => q.eq("orderId", order.orderId))
        .collect();
      await Promise.all(
        seats.map((seat) =>
          ctx.db.patch(seat._id, { state: "active", settledAt: Date.now() })
        )
      );
    });
    const before = await f.admin.query(api.registrationRecovery.overview, {});
    expect(before).toMatchObject({ sent: 1, converted: 0 });
    await pay(f, order.orderId);
    const after = await f.admin.query(api.registrationRecovery.overview, {});
    expect(after).toMatchObject({ sent: 1, converted: 1 });
  });

  it("finds a paid registration behind many newer records", async () => {
    const f = await fixture();
    await enter(f);
    await pay(f, (await reserve(f, f.other)).orderId);
    await f.t.run(async (ctx) => {
      const course = await ctx.db.insert("registrationCourses", {
        slug: "first-aid",
        title: "First Aid",
        description: "Test",
        delivery: "scheduled",
        publication: "published",
        settings: {
          tuition: 5000,
          materials: [],
          questions: [],
          outcomes: [],
          emails: [],
          cutoffMinutes: 0,
        },
        enrollmentOpen: true,
        revision: 1,
      });
      const [paid] = await ctx.db
        .query("registrationOrders")
        .withIndex("by_purchaser", (q) => q.eq("purchaser", BUYER))
        .collect();
      if (!paid) {
        throw new Error("Expected a paid order");
      }
      const [seat] = await ctx.db
        .query("registrationSeats")
        .withIndex("by_orderId", (q) => q.eq("orderId", paid._id))
        .collect();
      if (!seat) {
        throw new Error("Expected a seat");
      }
      const { _id: _o, _creationTime: _oc, ...orderFields } = paid;
      const { _id: _s, _creationTime: _sc, ...seatFields } = seat;
      await Promise.all(
        Array.from({ length: 60 }, async () => {
          const orderId = await ctx.db.insert("registrationOrders", {
            ...orderFields,
            requestKey: crypto.randomUUID(),
            courseId: course,
            sessionId: undefined,
          });
          await ctx.db.insert("registrationSeats", {
            ...seatFields,
            orderId,
            courseId: course,
            sessionId: undefined,
          });
        })
      );
    });
    await sweep(f);
    expect((await reasonFor(f))?.reason).toBe("registered");
  });

  it("frees the address when delivery finally fails", async () => {
    const f = await fixture();
    await enter(f);
    await sweep(f);
    const [job] = await jobs(f);
    const id = job?._id as Id<"registrationJobs">;
    await f.t.run((ctx) => ctx.db.patch(id, { attempts: 4 }));
    await f.t.mutation(internal.registrationMail.claim, { id });
    await f.t.mutation(internal.registrationMail.result, {
      id,
      success: false,
      error: "Rejected",
    });
    const [row] = await rows(f);
    expect(row).toMatchObject({ state: "skipped", reason: "delivery failed" });
    expect(row?.sentAt).toBeUndefined();
    await enter(f, f.other);
    await sweep(f);
    expect((await reasonFor(f, f.other))?.state).toBe("sent");
  });
});

describe("finish-your-registration email copy", () => {
  const mail = {
    firstName: "Sam",
    email: "sam+cpr@example.test",
    course: "BLS Provider, Vancouver",
    schedule: "Saturday, January 9, 9:00 AM–1:00 PM\nVancouver, WA",
    registerPath: "/s/vancouver",
    when: "on Saturday, January 9",
    unsubscribeToken: "abc123",
  };
  const rendered = recoveryEmail(
    mail,
    "Finish registering for BLS Provider, Vancouver",
    ORIGIN,
    { campaign: registrationEmailCampaign("recovery:x"), send: "job1" }
  );

  it("is plain, says seats are available, and promises no held seat", () => {
    expect(rendered.text).toContain(
      "Hi Sam, you started registering for BLS Provider, Vancouver on Saturday, January 9 but didn’t finish."
    );
    expect(rendered.text).toContain("Seats are still available.");
    expect(rendered.text.toLowerCase()).not.toContain("held");
    expect(rendered.text.toLowerCase()).not.toContain("reserved");
  });

  it("links back to the class with the email filled in and campaign tags", () => {
    const link =
      "https://tayloredinstruction.com/s/vancouver?utm_source=email&utm_medium=email&utm_campaign=registration_recovery&utm_content=job1#email=sam%2Bcpr%40example.test";
    expect(rendered.text).toContain(`Finish registering: ${link}`);
    expect(rendered.html).toContain(link.replaceAll("&", "&amp;"));
  });

  it("carries an unsubscribe link", () => {
    expect(rendered.unsubscribeUrl).toBe(
      "https://tayloredinstruction.com/unsubscribe?token=abc123"
    );
    expect(rendered.text).toContain(
      "You’re receiving this because you started registering for this class. Unsubscribe from reminder and marketing emails: https://tayloredinstruction.com/unsubscribe?token=abc123"
    );
    expect(rendered.html).toContain(
      "Unsubscribe from reminder and marketing emails"
    );
  });

  it("greets without a name when none was given", () => {
    const anonymous = recoveryEmail({ ...mail, firstName: "" }, "s", ORIGIN, {
      campaign: "registration_recovery",
    });
    expect(anonymous.text).toContain("Hi, you started registering");
  });
});
