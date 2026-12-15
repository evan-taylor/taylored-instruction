import { createHmac } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ConvexHttpClient } from "convex/browser";
import { convexTest } from "convex-test";
import { PDFDocument } from "pdf-lib";
import { Resend } from "resend";
import Stripe from "stripe";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { createMcpServer } from "../../lib/mcp/server";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import {
  completion,
  csv,
  effective,
  formatMoney,
  inventoryPreview,
  orderReference,
  quote,
  validateSettings,
} from "../../shared/registration/domain";
import { parseRoster, rosterSummary } from "../../shared/registration/roster";
import { recurrence } from "../../shared/registration/schedule";
import { agreement } from "./fixtures/policy";

afterEach(() => vi.unstubAllEnvs());

const modules = import.meta.glob("../../convex/**/*.ts");
const INVOICE_NUMBER = /^TI-\d{4}-\d{4}$/u;
const ORDER_REFERENCE = /^[0-9A-HJKMNP-TV-Z]{8}$/u;
const config = {
  tuition: 10_000,
  materials: [],
  questions: [],
  outcomes: [],
  emails: [],
  cutoffMinutes: 0,
};
async function fixture(capacity = 3) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const instructor = await ctx.db.insert("users", {
      email: "teacher@example.test",
      emailVerificationTime: Date.now(),
    });
    const outsider = await ctx.db.insert("users", {
      email: "other@example.test",
      emailVerificationTime: Date.now(),
    });
    await ctx.db.insert("profiles", { userId: instructor, isInstructor: true });
    await ctx.db.insert("profiles", { userId: outsider, isInstructor: true });
    const material = await ctx.db.insert("registrationMaterials", {
      title: "Online code",
      kind: "keycode",
      version: 1,
      archived: false,
    });
    const course = await ctx.db.insert("registrationCourses", {
      slug: "blended",
      title: "Blended course",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings: config,
      enrollmentOpen: true,
      revision: 1,
    });
    const session = await ctx.db.insert("registrationSessions", {
      courseId: course,
      title: "Test class",
      code: "test-stable-code",
      publication: "published",
      visibility: "public",
      state: "open",
      capacity,
      reserved: 0,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "first",
          start: Date.now() + 86_400_000,
          end: Date.now() + 90_000_000,
          location: "Training center",
          instructions: "Private",
          sequence: 0,
        },
      ],
      firstStart: Date.now() + 86_400_000,
      lastEnd: Date.now() + 90_000_000,
      overrides: {},
      revision: 1,
      instructors: [instructor],
      offerMinutes: 1440,
    });
    return { admin, instructor, outsider, course, session, material };
  });
  return {
    t,
    ...ids,
    adminClient: t.withIdentity({ subject: `${ids.admin}|session` }),
    instructorClient: t.withIdentity({ subject: `${ids.instructor}|session` }),
    outsiderClient: t.withIdentity({ subject: `${ids.outsider}|session` }),
  };
}
const seat = (email: string) => ({
  name: "Student",
  email,
  selected: [],
  waived: [],
  phone: "503-555-0123",
  answers: [],
});
function attempt(
  courseId: Awaited<ReturnType<typeof fixture>>["course"],
  sessionId: Awaited<ReturnType<typeof fixture>>["session"],
  address = "student@example.test"
) {
  return {
    courseId,
    sessionId,
    requestKey: crypto.randomUUID(),
    purchaser: "buyer@example.test",
    purchaserName: "Buyer",
    purchaserPhone: "503-555-0123",
    attendees: [seat(address)],
    cancellationPolicy: agreement,
  };
}

describe("Registration transactions", () => {
  it("schedules reservation and settlement analytics once with browser identity and no purchaser data", async () => {
    const f = await fixture();
    const args = {
      ...attempt(f.course, f.session),
      analytics: { distinctId: "browser-id", sessionId: "session-id" },
    };
    const order = await f.t.mutation(api.registration.reserve, args);
    await f.t.mutation(api.registration.reserve, args);
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: order.orderId,
      session: "cs_analytics",
      secret: "secret",
    });
    const event = {
      orderId: order.orderId,
      session: "cs_analytics",
      eventId: "evt_analytics",
      amount: order.total,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.completed",
    };
    await f.t.mutation(internal.registrationPayments.paymentEvent, event);
    await f.t.mutation(internal.registrationPayments.paymentEvent, event);
    const jobs = await f.t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect()
    );
    const analytics = jobs.filter((job) =>
      job.name.includes("captureAnalytics")
    );
    expect(analytics).toHaveLength(2);
    expect(analytics.map((job) => job.args[0].event)).toEqual([
      "registration_reserved",
      "registration_settled",
    ]);
    for (const job of analytics) {
      expect(job.args[0].analytics).toEqual(args.analytics);
      expect(job.args[0].properties.order_id).toBe(order.orderId);
      expect(JSON.stringify(job.args)).not.toContain("@example.test");
      expect(JSON.stringify(job.args)).not.toContain(args.requestKey);
    }
  });
  it("credits the email a purchaser clicked through on reservation and settlement", async () => {
    const f = await fixture();
    const order = await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      analytics: {
        distinctId: "browser-id",
        emailCampaign: "cert_reminder_30d",
        emailSend: "job123",
      },
    });
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: order.orderId,
      session: "cs_email",
      secret: "secret",
    });
    await f.t.mutation(internal.registrationPayments.paymentEvent, {
      orderId: order.orderId,
      session: "cs_email",
      eventId: "evt_email",
      amount: order.total,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.completed",
    });
    const jobs = await f.t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect()
    );
    const settled = jobs.find(
      (job) =>
        job.name.includes("captureAnalytics") &&
        job.args[0].event === "registration_settled"
    );
    expect(settled?.args[0].properties).toMatchObject({
      email_campaign: "cert_reminder_30d",
      email_send: "job123",
    });
  });
  it("does not tag a self-paced order as a waitlist offer from an invitation fragment", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { delivery: "self-paced" });
    });
    const { sessionId: _sessionId, ...selfPaced } = attempt(
      f.course,
      f.session
    );
    const order = await f.t.mutation(api.registration.reserve, {
      ...selfPaced,
      invitation: "not-a-real-invitation",
      analytics: { distinctId: "browser-id" },
    });
    const saved = await f.t.run((ctx) => ctx.db.get(order.orderId));
    expect(saved?.analytics).toEqual({ distinctId: "browser-id" });
  });
  it("drops browser analytics context with oversized fields", async () => {
    const f = await fixture();
    const order = await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      analytics: { distinctId: "browser-id", emailCampaign: "x".repeat(65) },
    });
    const saved = await f.t.run((ctx) => ctx.db.get(order.orderId));
    expect(saved?.analytics).toBeUndefined();
  });
  it("allows only staff to delete unused templates and preserves materials with an audit record", async () => {
    const f = await fixture();
    await f.t.run((ctx) => ctx.db.delete(f.session));
    await expect(
      f.t.mutation(api.registration.deleteCourse, { id: f.course })
    ).rejects.toThrow();
    await expect(
      f.instructorClient.mutation(api.registration.deleteCourse, {
        id: f.course,
      })
    ).rejects.toThrow();
    await f.adminClient.mutation(api.registration.deleteCourse, {
      id: f.course,
    });
    expect(await f.t.run((ctx) => ctx.db.get(f.course))).toBeNull();
    expect(await f.t.run((ctx) => ctx.db.get(f.material))).not.toBeNull();
    const activity = await f.t.run((ctx) =>
      ctx.db.query("registrationActivity").collect()
    );
    expect(activity).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: "course-deleted",
          entity: f.course,
          actor: f.admin,
        }),
      ])
    );
    await expect(
      f.adminClient.mutation(api.registration.deleteCourse, { id: f.course })
    ).rejects.toThrow("no longer exists");
  });
  it("blocks deletion for sessions, orders, and seats independently", async () => {
    const f = await fixture();
    await expect(
      f.adminClient.mutation(api.registration.deleteCourse, { id: f.course })
    ).rejects.toThrow("Archive it instead");
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    await f.t.run(async (ctx) => {
      await ctx.db.delete(f.session);
      const seats = await ctx.db.query("registrationSeats").collect();
      await Promise.all(seats.map((item) => ctx.db.delete(item._id)));
    });
    await expect(
      f.adminClient.mutation(api.registration.deleteCourse, { id: f.course })
    ).rejects.toThrow("Archive it instead");
    expect(await f.t.run((ctx) => ctx.db.get(f.course))).not.toBeNull();
  });
  it("blocks deletion when a coupon targets the template", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.delete(f.session);
      await ctx.db.insert("registrationCoupons", {
        code: "LEGACY",
        type: "percent",
        amount: 10,
        materialIds: [],
        allMaterials: false,
        courseIds: [f.course],
        expires: 0,
        limit: 0,
        reserved: 0,
        consumed: 0,
        disabled: true,
      });
    });
    await expect(
      f.adminClient.mutation(api.registration.deleteCourse, { id: f.course })
    ).rejects.toThrow("coupons");
    expect(await f.t.run((ctx) => ctx.db.get(f.course))).not.toBeNull();
  });
  it("preserves a template with seats even if its session and order are missing", async () => {
    const f = await fixture();
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    await f.t.run(async (ctx) => {
      await ctx.db.delete(f.session);
      const orders = await ctx.db.query("registrationOrders").collect();
      await Promise.all(orders.map((item) => ctx.db.delete(item._id)));
    });
    await expect(
      f.adminClient.mutation(api.registration.deleteCourse, { id: f.course })
    ).rejects.toThrow("Archive it instead");
    expect(await f.t.run((ctx) => ctx.db.get(f.course))).not.toBeNull();
  });
  it("allows only one concurrent last-seat reservation and expires it without leaks", async () => {
    const f = await fixture(1);
    const results = await Promise.allSettled([
      f.t.mutation(api.registration.reserve, attempt(f.course, f.session)),
      f.t.mutation(
        api.registration.reserve,
        attempt(f.course, f.session, "second@example.test")
      ),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    await f.t.run(async (ctx) => {
      const order = await ctx.db.query("registrationOrders").first();
      if (order) {
        await ctx.db.patch(order._id, { expires: Date.now() - 1 });
      }
    });
    await f.t.mutation(internal.registrationPayments.expire, {});
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(0);
  });
  it("lets the purchaser abandon a hold early, but never a paid or foreign order", async () => {
    const f = await fixture(1);
    const args = attempt(f.course, f.session);
    const held = await f.t.mutation(api.registration.reserve, args);
    await f.t.mutation(api.registration.abandon, {
      orderId: held.orderId,
      requestKey: "wrong-key",
    });
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(1);
    await f.t.mutation(api.registration.abandon, {
      orderId: held.orderId,
      requestKey: args.requestKey,
    });
    const session = await f.t.run((ctx) => ctx.db.get(f.session));
    const order = await f.t.run((ctx) => ctx.db.get(held.orderId));
    expect(session?.reserved).toBe(0);
    expect(order?.status).toBe("expired");
    // The seat is free again for the next purchaser.
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session, "next@example.test")
    );
    await f.t.run(async (ctx) => {
      const latest = await ctx.db
        .query("registrationOrders")
        .order("desc")
        .first();
      if (latest) {
        await ctx.db.patch(latest._id, { status: "settled" });
      }
    });
    const latest = await f.t.run((ctx) =>
      ctx.db.query("registrationOrders").order("desc").first()
    );
    await f.t.mutation(api.registration.abandon, {
      orderId: latest?._id as Awaited<typeof held>["orderId"],
      requestKey: latest?.requestKey ?? "",
    });
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(1);
  });
  it("rejects normalized duplicate attendee emails, including simultaneous attempts", async () => {
    const f = await fixture();
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    await expect(
      f.t.mutation(
        api.registration.reserve,
        attempt(f.course, f.session, " STUDENT@example.test ")
      )
    ).rejects.toThrow("already");
    await expect(
      f.t.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session),
        attendees: [seat("same@example.test"), seat("Same@example.test")],
      })
    ).rejects.toThrow("distinct");
  });
  it("reserves a coupon by discounted seats and fulfills signed-payment facts only once", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.insert("registrationCoupons", {
        code: "TWO",
        type: "percent",
        amount: 100,
        materialIds: [],
        allMaterials: false,
        courseIds: [],
        expires: Date.now() + 86_400_000,
        limit: 2,
        reserved: 0,
        consumed: 0,
        disabled: false,
      });
    });
    const order = await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      coupon: "TWO",
      attendees: [
        seat("a@example.test"),
        seat("b@example.test"),
        seat("c@example.test"),
      ],
    });
    expect(order.total).toBe(10_000);
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: order.orderId,
      session: "cs_test",
      secret: "cs_local_secret",
    });
    const event = {
      orderId: order.orderId,
      session: "cs_test",
      eventId: "evt_test",
      amount: 10_000,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.completed",
      paymentIntent: "pi_test",
    };
    await expect(
      f.t.mutation(internal.registrationPayments.paymentEvent, {
        ...event,
        amount: 1,
      })
    ).rejects.toThrow("quote");
    await f.t.mutation(internal.registrationPayments.paymentEvent, event);
    await f.t.mutation(internal.registrationPayments.paymentEvent, event);
    expect(
      await f.t.run(
        async (ctx) =>
          (await ctx.db.query("registrationCoupons").first())?.consumed
      )
    ).toBe(2);
    expect(
      await f.t.run(
        async (ctx) => (await ctx.db.query("registrationJobs").collect()).length
      )
    ).toBe(4);
  });
  it("keeps outcomes and private answers out of purchaser access and rejects unassigned staff", async () => {
    const f = await fixture();
    await expect(
      f.outsiderClient.query(api.registrationOperations.roster, {
        sessionId: f.session,
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).rejects.toThrow("Forbidden");
    expect(
      (
        await f.instructorClient.query(api.registrationOperations.roster, {
          sessionId: f.session,
          paginationOpts: { cursor: null, numItems: 20 },
        })
      ).page
    ).toEqual([]);
    await expect(
      f.t.query(api.registrationPortal.registrations, {
        paginationOpts: { cursor: null, numItems: 20 },
      })
    ).rejects.toThrow("Verified");
  });
  it("shows the payment status on roster rows to administrators only", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } });
    });
    await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      attendees: [seat("one@example.test")],
    });
    const rosterArgs = {
      sessionId: f.session,
      paginationOpts: { cursor: null, numItems: 20 },
    };
    const [adminRow] = (
      await f.adminClient.query(api.registrationOperations.roster, rosterArgs)
    ).page;
    const [instructorRow] = (
      await f.instructorClient.query(
        api.registrationOperations.roster,
        rosterArgs
      )
    ).page;
    expect(adminRow?.payment).toBe("settled");
    expect(instructorRow?.email).toBe("one@example.test");
    expect(instructorRow).not.toHaveProperty("payment");
  });
  it("refuses roster emails to canceled or transferred attendees", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } });
    });
    await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      attendees: [seat("one@example.test")],
    });
    const seatId = await f.t.run(async (ctx) => {
      const row = await ctx.db.query("registrationSeats").first();
      if (!row) {
        throw new Error("Missing seat");
      }
      await ctx.db.patch(row._id, { state: "transferred" });
      return row._id;
    });
    await expect(
      f.adminClient.mutation(api.registrationOperations.selectedEmail, {
        sessionId: f.session,
        seats: [seatId],
        subject: "Parking",
        body: "Use the north lot.",
        requestKey: "parking",
      })
    ).rejects.toThrow("no longer on the roster");
  });
  it("queues one roster email per attendee when a send is retried", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } });
    });
    await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      attendees: [seat("one@example.test"), seat("two@example.test")],
    });
    const [first, second] = await f.t.run((ctx) =>
      ctx.db.query("registrationSeats").collect()
    );
    if (!(first && second)) {
      throw new Error("Missing seats");
    }
    const message = {
      sessionId: f.session,
      subject: "Parking",
      body: "Use the north lot.",
      requestKey: "parking",
    };
    await f.adminClient.mutation(api.registrationOperations.selectedEmail, {
      ...message,
      seats: [first._id],
    });
    await f.adminClient.mutation(api.registrationOperations.selectedEmail, {
      ...message,
      seats: [first._id, second._id],
    });
    const staffJobs = await f.t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").collect()).filter((job) =>
        job.key.startsWith("staff:parking:")
      )
    );
    expect(staffJobs.map((job) => job.recipient).sort()).toEqual([
      "one@example.test",
      "two@example.test",
    ]);
  });
  it("records bulk attendance for the chosen meeting and rejects invalid batches", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } });
    });
    await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      attendees: [
        seat("one@example.test"),
        seat("two@example.test"),
        seat("three@example.test"),
      ],
    });
    const rosterArgs = {
      sessionId: f.session,
      paginationOpts: { cursor: null, numItems: 20 },
    };
    const [first, second, canceled] = (
      await f.instructorClient.query(
        api.registrationOperations.roster,
        rosterArgs
      )
    ).page;
    if (!(first && second && canceled)) {
      throw new Error("Missing attendees");
    }
    await f.t.run(async (ctx) => {
      const session = await ctx.db.get(f.session);
      const meeting = session?.meetings.at(0);
      if (!meeting) {
        throw new Error("Missing meeting");
      }
      await ctx.db.patch(f.session, {
        meetings: [meeting, { ...meeting, id: "second", sequence: 1 }],
      });
      await ctx.db.patch(canceled._id, { state: "canceled" });
    });
    await f.instructorClient.mutation(api.registrationOperations.attendance, {
      seatId: first._id,
      meetingId: "first",
      status: "absent",
    });

    const batch = {
      sessionId: f.session,
      seatIds: [first._id, second._id],
      meetingId: "second",
      status: "present" as const,
    };
    await expect(
      f.outsiderClient.mutation(
        api.registrationOperations.bulkAttendance,
        batch
      )
    ).rejects.toThrow("Forbidden");
    await expect(
      f.instructorClient.mutation(api.registrationOperations.bulkAttendance, {
        ...batch,
        meetingId: "missing",
      })
    ).rejects.toThrow("Meeting not found");
    await expect(
      f.instructorClient.mutation(api.registrationOperations.bulkAttendance, {
        ...batch,
        seatIds: [first._id, canceled._id],
      })
    ).rejects.toThrow("active attendees");
    expect(
      (
        await f.instructorClient.query(
          api.registrationOperations.roster,
          rosterArgs
        )
      ).page.find((row) => row._id === first._id)?.attendance
    ).toEqual([{ meetingId: "first", status: "absent" }]);

    await f.instructorClient.mutation(
      api.registrationOperations.bulkAttendance,
      batch
    );
    await f.instructorClient.mutation(
      api.registrationOperations.bulkAttendance,
      batch
    );
    const rows = (
      await f.instructorClient.query(
        api.registrationOperations.roster,
        rosterArgs
      )
    ).page;
    expect(rows.find((row) => row._id === first._id)?.attendance).toEqual([
      { meetingId: "first", status: "absent" },
      { meetingId: "second", status: "present" },
    ]);
    expect(rows.find((row) => row._id === second._id)?.attendance).toEqual([
      { meetingId: "second", status: "present" },
    ]);
    expect(rows.some((row) => row._id === canceled._id)).toBe(false);
  });
  it("free settlement creates missing entitlements and restock assigns one code once", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          tuition: 0,
          materials: [
            {
              id: "code",
              materialId: f.material,
              title: "Online",
              policy: "included",
              cents: 0,
            },
          ],
        },
      });
    });
    const result = await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session)
    );
    expect(result.status).toBe("settled");
    expect(
      await f.t.run(
        async (ctx) =>
          (await ctx.db.query("registrationEntitlements").first())?.state
      )
    ).toBe("pending");
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.material,
      input:
        "https://codes.example.test/one\nhttps://codes.example.test/one\njavascript:alert(1)",
      preview: false,
    });
    await f.t.mutation(internal.registrationOperations.restock, {
      materialId: f.material,
    });
    await f.t.mutation(internal.registrationOperations.restock, {
      materialId: f.material,
    });
    expect(
      await f.t.run(
        async (ctx) =>
          (await ctx.db.query("registrationAssignments").collect()).length
      )
    ).toBe(1);
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(jobs.filter((job) => job.key.startsWith("assigned:"))).toHaveLength(
      1
    );
  });
});
describe("Pricing and privacy utilities", () => {
  it("preserves empty and zero overrides", () => {
    expect(effective(config, { tuition: 0, materials: [] }).tuition).toBe(0);
  });
  it("never treats absent rules or values as passing", () => {
    expect(completion([], [])).toBe("not-evaluated");
    expect(
      completion(
        [
          {
            id: "exam",
            title: "Exam",
            type: "percentage",
            required: true,
            minimum: 80,
            options: [],
            version: 1,
          },
        ],
        []
      )
    ).toBe("incomplete");
  });
  it("rejects unsafe links and neutralizes CSV formulas", () => {
    expect(
      inventoryPreview(
        "javascript:alert(1)\nhttps://example.test/one\nhttps://example.test/one"
      ).duplicates
    ).toHaveLength(1);
    expect(csv([["=1+1"]])).toBe('"\'=1+1"');
  });
  it("recurs at the same local time across daylight saving", () => {
    const dates = recurrence({
      startDate: "2026-03-01",
      endDate: "2026-03-15",
      weekdays: [7],
      timeZone: "America/Los_Angeles",
      meetings: [{ dayOffset: 0, startTime: "09:00", endTime: "10:00" }],
    });
    expect(dates).toHaveLength(3);
    expect(dates[1]?.[0]?.start).toBe(Date.parse("2026-03-08T16:00:00Z"));
  });
});

describe("Operational acceptance", () => {
  it("preserves stable short links and explicit empty overrides across template edits", async () => {
    const f = await fixture();
    const original = await f.t.run((ctx) => ctx.db.get(f.session));
    if (!original) {
      throw new Error("Fixture missing");
    }
    const {
      _id,
      _creationTime,
      code,
      state,
      reserved,
      revision,
      firstStart,
      lastEnd,
      ...editable
    } = original;
    await f.adminClient.mutation(api.registration.saveSession, {
      ...editable,
      id: _id,
      notify: false,
      title: "Renamed",
      overrides: { tuition: 0, materials: [] },
    });
    const detail = await f.t.query(api.registration.detail, { code });
    expect(detail?.title).toBe("Renamed");
    expect(detail?.config.tuition).toBe(0);
    expect(detail?.config.outcomes).toEqual([]);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, {
        settings: { ...config, tuition: 50_000 },
      });
    });
    expect(
      (await f.t.query(api.registration.detail, { code }))?.config.tuition
    ).toBe(0);
  });
  it("blocks public cutoff while allowing audited admin overbooking and unpaid withholding", async () => {
    const f = await fixture(1);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.session, { firstStart: Date.now() - 1 });
    });
    await expect(
      f.t.mutation(api.registration.reserve, attempt(f.course, f.session))
    ).rejects.toThrow("closed");
    const unpaid = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      attendees: [seat("one@example.test"), seat("two@example.test")],
      admin: {
        overbook: true,
        reason: "Test capacity override",
        payment: "unpaid",
      },
    });
    expect(unpaid.status).toBe("unpaid");
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(2);
    expect(
      await f.t.run(
        async (ctx) =>
          (await ctx.db.query("registrationEntitlements").collect()).length
      )
    ).toBe(0);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: unpaid.orderId,
      source: "waived",
      reason: "Test waiver",
    });
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(unpaid.orderId))?.status)
    ).toBe("settled");
  });
  it("does not overbook when a payment arrives after expiration", async () => {
    const f = await fixture(1);
    const first = await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session)
    );
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: first.orderId,
      session: "cs_late",
      secret: "cs_local_secret",
    });
    await f.t.run(async (ctx) => {
      await ctx.db.patch(first.orderId, { expires: Date.now() - 1 });
    });
    await f.t.mutation(internal.registrationPayments.expire, {});
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session, "other@example.test")
    );
    await f.t.mutation(internal.registrationPayments.paymentEvent, {
      orderId: first.orderId,
      session: "cs_late",
      eventId: "evt_late",
      amount: 10_000,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.completed",
    });
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(first.orderId))?.status)
    ).toBe("exception");
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(1);
  });
  it("exchanges waitlist capacity without double counting and rejects invitation theft", async () => {
    const f = await fixture(1);
    const offer = await f.t.run(async (ctx) => {
      const tokenHash = await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode("test-invitation")
      );
      await ctx.db.patch(f.session, { reserved: 1 });
      return await ctx.db.insert("registrationWaitlist", {
        sessionId: f.session,
        email: "invited@example.test",
        name: "Invited",
        state: "offered",
        tokenHash: Array.from(new Uint8Array(tokenHash), (b) =>
          b.toString(16).padStart(2, "0")
        ).join(""),
        expires: Date.now() + 60_000,
      });
    });
    await expect(
      f.t.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session),
        invitation: "test-invitation",
      })
    ).rejects.toThrow("Invitation");
    await f.t.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session, "invited@example.test"),
      invitation: "test-invitation",
    });
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(1);
    expect(await f.t.run(async (ctx) => (await ctx.db.get(offer))?.state)).toBe(
      "accepted"
    );
  });
  it("scopes the portal to the signed-in verified email and refuses anyone else", async () => {
    const f = await fixture();
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    const { buyer, unverified } = await f.t.run(async (ctx) => ({
      buyer: await ctx.db.insert("users", {
        email: "Buyer@example.test",
        emailVerificationTime: Date.now(),
      }),
      unverified: await ctx.db.insert("users", { email: "buyer@example.test" }),
    }));
    const paginationOpts = { cursor: null, numItems: 20 };
    await expect(
      f.t.query(api.registrationPortal.orders, { paginationOpts })
    ).rejects.toThrow("Verified access required");
    await expect(
      f.t
        .withIdentity({ subject: `${unverified}|session` })
        .query(api.registrationPortal.orders, { paginationOpts })
    ).rejects.toThrow("Verified access required");
    const signedIn = f.t.withIdentity({ subject: `${buyer}|session` });
    const orders = await signedIn.query(api.registrationPortal.orders, {
      paginationOpts,
    });
    expect(orders.page).toHaveLength(1);
    expect(JSON.stringify(orders)).not.toContain("outcome");
    expect(JSON.stringify(orders)).not.toContain("answers");
    const own = await signedIn.query(api.registrationPortal.registrations, {
      paginationOpts,
    });
    expect(own.page).toHaveLength(0);
    // Staff accounts see only their own registrations here, never the roster.
    const staff = await f.adminClient.query(
      api.registrationPortal.registrations,
      { paginationOpts }
    );
    expect(staff.page).toHaveLength(0);
  });
  it("caps concurrent refund intents to remaining payment and leaves coupon usage unchanged", async () => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { overbook: false, reason: "Test", payment: "offline" },
    });
    await f.t.run(async (ctx) => {
      await ctx.db.patch(order.orderId, { paymentIntent: "pi_test" });
    });
    const results = await Promise.allSettled([
      f.adminClient.mutation(api.registrationPayments.requestRefund, {
        orderId: order.orderId,
        cents: 7000,
        key: crypto.randomUUID(),
        reason: "Test",
      }),
      f.adminClient.mutation(api.registrationPayments.requestRefund, {
        orderId: order.orderId,
        cents: 7000,
        key: crypto.randomUUID(),
        reason: "Test",
      }),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const intent = await f.t.run(
      async (ctx) => await ctx.db.query("registrationRefunds").first()
    );
    if (!intent) {
      throw new Error("Intent missing");
    }
    expect(intent.allocations?.reduce((sum, a) => sum + a.cents, 0)).toBe(7000);
    expect(intent.allocations?.[0]?.lineId).toBe("tuition");
    await f.t.mutation(internal.registrationPayments.finishRefund, {
      id: intent._id,
      stripeId: "re_test",
    });
    await f.t.mutation(internal.registrationPayments.finishRefund, {
      id: intent._id,
      stripeId: "re_test",
    });
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(order.orderId))?.refunded)
    ).toBe(7000);
  });
  it("rejects invalid signatures before payment state can change", async () => {
    const f = await fixture();
    const response = await f.t.fetch("/registration/stripe", {
      method: "POST",
      headers: { "stripe-signature": "invalid" },
      body: "{}",
    });
    expect(response.status).toBe(400);
  });
});

describe("Payment and material policies", () => {
  it("demonstrates the approved $130, $110, $125, $25 and $0 examples", async () => {
    const f = await fixture();
    const extraMaterials = await f.t.run(async (ctx) =>
      Promise.all(
        ["Waivable", "Optional"].map((title) =>
          ctx.db.insert("registrationMaterials", {
            title,
            kind: "link",
            version: 1,
            archived: false,
          })
        )
      )
    );
    const pricing = {
      ...config,
      materials: [
        {
          id: "included",
          materialId: f.material,
          title: "Included",
          policy: "included" as const,
          cents: 1000,
        },
        {
          id: "waivable",
          materialId: extraMaterials[0] ?? f.material,
          title: "Waivable",
          policy: "waivable" as const,
          cents: 2000,
        },
        {
          id: "optional",
          materialId: extraMaterials[1] ?? f.material,
          title: "Optional",
          policy: "optional" as const,
          cents: 1500,
        },
      ],
    };
    const attendee = seat("test@example.test");
    const coupon = {
      code: "FULL",
      type: "percent" as const,
      amount: 100,
      materialIds: [],
      allMaterials: false,
      courseIds: [],
      expires: Date.now() + 1000,
      limit: 2,
      reserved: 0,
      consumed: 0,
      disabled: false,
    };
    expect(quote(pricing, [attendee], null, 0)[0]?.total).toBe(13_000);
    expect(
      quote(pricing, [{ ...attendee, waived: ["waivable"] }], null, 0)[0]?.total
    ).toBe(11_000);
    const choices = {
      ...attendee,
      waived: ["waivable"],
      selected: ["optional"],
    };
    expect(quote(pricing, [choices], null, 0)[0]?.total).toBe(12_500);
    expect(quote(pricing, [choices], coupon, 2)[0]?.total).toBe(2500);
    expect(
      quote(pricing, [choices], { ...coupon, allMaterials: true }, 2)[0]?.total
    ).toBe(0);
    expect(() =>
      quote(pricing, [{ ...attendee, waived: ["included"] }], null, 0)
    ).toThrow("waivable");
  });
  it.each([false, true])(
    "verifies signatures and replay with live=%s",
    async (live) => {
      vi.stubEnv("REGISTRATION_MODE", live ? "live" : "test");
      vi.stubEnv(
        "STRIPE_SECRET_KEY",
        `sk_${live ? "live" : "test"}_local_signature_only`
      );
      vi.stubEnv(
        "REGISTRATION_STRIPE_WEBHOOK_SECRET",
        "whsec_local_acceptance"
      );
      const retrieve = vi
        .spyOn(
          Object.getPrototypeOf(new Stripe("sk_test_prototype").paymentIntents),
          "retrieve"
        )
        .mockResolvedValue({
          id: "pi_signed",
          latest_charge: {
            receipt_url: "https://pay.stripe.com/receipts/signed",
            payment_method_details: {
              card: { brand: "visa", last4: "4242" },
            },
          },
        });
      const f = await fixture();
      const order = await f.t.mutation(
        api.registration.reserve,
        attempt(f.course, f.session)
      );
      await f.t.mutation(internal.registrationPayments.attachCheckout, {
        orderId: order.orderId,
        session: "cs_signed",
        secret: "cs_local_secret",
      });
      const payload = JSON.stringify({
        id: "evt_signed",
        type: "checkout.session.completed",
        livemode: live,
        data: {
          object: {
            id: "cs_signed",
            metadata: { registrationOrder: order.orderId },
            amount_total: 10_000,
            currency: "usd",
            payment_status: "paid",
            livemode: live,
            payment_intent: "pi_signed",
          },
        },
      });
      const signature = new Stripe(
        `sk_${live ? "live" : "test"}_local_signature_only`
      ).webhooks.generateTestHeaderString({
        payload,
        secret: "whsec_local_acceptance",
      });
      const options = {
        method: "POST",
        headers: { "stripe-signature": signature },
        body: payload,
      };
      expect(
        (
          await f.t.fetch("/registration/stripe", {
            ...options,
            body: `${payload} `,
          })
        ).status
      ).toBe(400);
      expect((await f.t.fetch("/registration/stripe", options)).status).toBe(
        200
      );
      expect((await f.t.fetch("/registration/stripe", options)).status).toBe(
        200
      );
      expect(
        await f.t.run(async (ctx) => (await ctx.db.get(order.orderId))?.status)
      ).toBe("settled");
      expect(
        await f.t.run(
          async (ctx) =>
            (await ctx.db.query("registrationEvents").collect()).length
        )
      ).toBe(1);
      expect(retrieve).toHaveBeenCalledWith("pi_signed", {
        expand: ["latest_charge"],
      });
      expect(
        await f.t.run(
          async (ctx) => (await ctx.db.get(order.orderId))?.paymentReceipt
        )
      ).toMatchObject({
        method: "Visa •••• 4242",
        url: "https://pay.stripe.com/receipts/signed",
      });
      retrieve.mockRestore();
    }
  );
  it("propagates included materials only into paid upcoming inheriting sessions", async () => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { overbook: false, payment: "offline", reason: "Test" },
    });
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          materials: [
            {
              id: "new",
              materialId: f.material,
              title: "New included material",
              policy: "included",
              cents: 500,
            },
          ],
        },
      });
    });
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    expect(
      await f.t.run(
        async (ctx) =>
          (await ctx.db.query("registrationEntitlements").collect()).length
      )
    ).toBe(1);
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(order.orderId))?.total)
    ).toBe(10_000);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.session, { firstStart: Date.now() - 1 });
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          materials: [
            {
              id: "late",
              materialId: f.material,
              title: "Late addition",
              policy: "included",
              cents: 0,
            },
          ],
        },
      });
    });
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    expect(
      await f.t.run(
        async (ctx) =>
          (await ctx.db.query("registrationEntitlements").collect()).length
      )
    ).toBe(1);
  });
  it("transfers a settled seat at higher price while preserving history and withholding new fulfillment", async () => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { overbook: false, payment: "offline", reason: "Test" },
    });
    const target = await f.t.run(async (ctx) => {
      const source = await ctx.db.get(f.session);
      if (!source) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = source;
      return await ctx.db.insert("registrationSessions", {
        ...value,
        code: "target",
        reserved: 0,
        overrides: { tuition: 15_000 },
      });
    });
    const source = await f.t.run(
      async (ctx) =>
        await ctx.db
          .query("registrationSeats")
          .withIndex("by_orderId", (q) => q.eq("orderId", order.orderId))
          .first()
    );
    if (!source) {
      throw new Error("Missing seat");
    }
    const result = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: source._id,
        sessionId: target,
        choice: "collect",
        reason: "Test transfer",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(result.adjustment).toBe(5000);
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(result.orderId))?.status)
    ).toBe("unpaid");
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(source._id))?.state)
    ).toBe("transferred");
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(0);
  });
});

describe("Public catalog for marketing pages and search engines", () => {
  it("lists a course's open public sessions by slug or title keyword, honouring exclusions", async () => {
    const f = await fixture(5);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { title: "AHA BLS Provider" });
      const instructor = await ctx.db.insert("registrationCourses", {
        slug: "bls-instructor",
        title: "AHA BLS Instructor",
        description: "Teach BLS",
        delivery: "scheduled",
        publication: "published",
        settings: config,
        enrollmentOpen: true,
        revision: 1,
      });
      const session = await ctx.db.get(f.session);
      if (!session) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...fields } = session;
      await ctx.db.insert("registrationSessions", {
        ...fields,
        courseId: instructor,
        code: "instructor-code",
        title: "BLS Instructor class",
      });
      await ctx.db.insert("registrationSessions", {
        ...fields,
        code: "unlisted-code",
        title: "Private class",
        visibility: "private",
      });
    });
    const bySlug = await f.t.query(api.registration.upcomingClasses, {
      slugs: ["blended"],
      keywords: [],
    });
    expect(bySlug.courses.map((c) => c.slug)).toEqual(["blended"]);
    expect(bySlug.sessions.map((s) => s.code)).toEqual(["test-stable-code"]);
    expect(bySlug.sessions[0]?.price).toBe(10_000);
    const byKeyword = await f.t.query(api.registration.upcomingClasses, {
      slugs: [],
      keywords: ["bls"],
      exclude: ["instructor"],
    });
    expect(byKeyword.courses.map((c) => c.slug)).toEqual(["blended"]);
    const instructors = await f.t.query(api.registration.upcomingClasses, {
      slugs: [],
      keywords: ["bls instructor"],
    });
    expect(instructors.sessions.map((s) => s.code)).toEqual([
      "instructor-code",
    ]);
    const catalog = await f.t.query(api.registration.publicCatalog, {});
    expect(catalog.courses.map((c) => c.slug).sort()).toEqual([
      "blended",
      "bls-instructor",
    ]);
    expect(catalog.sessions.map((s) => s.code).sort()).toEqual([
      "instructor-code",
      "test-stable-code",
    ]);
    const unlisted = await f.t.query(api.registration.detail, {
      code: "unlisted-code",
    });
    expect(unlisted?.unlisted).toBe(true);
    const listed = await f.t.query(api.registration.detail, {
      code: "test-stable-code",
    });
    expect(listed?.unlisted).toBe(false);
  });
  it("drops sessions that are full of cutoff, closed, or on an unpublished course", async () => {
    const f = await fixture(1);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, {
        settings: { ...config, cutoffMinutes: 2000 },
      });
    });
    const cutoff = await f.t.query(api.registration.publicCatalog, {});
    expect(cutoff.sessions).toHaveLength(0);
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { settings: config, enrollmentOpen: false });
    });
    const closed = await f.t.query(api.registration.publicCatalog, {});
    expect(closed.courses).toHaveLength(0);
  });
});

describe("Operational regression coverage", () => {
  it("cancellation clears pending material demand and restock cannot fulfill the canceled seat", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          tuition: 0,
          materials: [
            {
              id: "code",
              materialId: f.material,
              title: "Code",
              policy: "included",
              cents: 0,
            },
          ],
        },
      });
    });
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    const original = await f.t.run(
      async (ctx) => await ctx.db.query("registrationSeats").first()
    );
    if (!original) {
      throw new Error("Missing registration");
    }
    await f.adminClient.mutation(api.registrationOperations.cancelSeat, {
      seatId: original._id,
      reason: "Test cancellation",
      notify: false,
    });
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.material,
      input: "https://codes.example.test/cancellation",
      preview: false,
    });
    await f.t.mutation(internal.registrationOperations.restock, {
      materialId: f.material,
    });
    const state = await f.t.run(async (ctx) => ({
      entitlement: await ctx.db.query("registrationEntitlements").first(),
      code: await ctx.db.query("registrationCodes").first(),
    }));
    expect(state.entitlement?.state).toBe("canceled");
    expect(state.code?.state).toBe("available");
  });
  it("rescheduling with notifications suppressed still replaces pending reminder jobs", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          tuition: 0,
          emails: [
            {
              id: "reminder",
              anchor: "first",
              offsetMinutes: -60,
              subject: "Reminder",
              body: "Hello {{attendeeName}}",
            },
          ],
        },
      });
    });
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    await f.t.run(async (ctx) => {
      const session = await ctx.db.get(f.session);
      if (session) {
        await ctx.db.patch(f.session, {
          revision: 2,
          firstStart: session.firstStart + 86_400_000,
        });
      }
    });
    await f.t.mutation(internal.registrationOperations.reschedule, {
      sessionId: f.session,
      notify: false,
      cursor: null,
    });
    const jobs = await f.t.run(
      async (ctx) => await ctx.db.query("registrationJobs").collect()
    );
    expect(
      jobs.filter((j) => j.stepId === "reminder" && j.state === "pending")
    ).toHaveLength(1);
    expect(
      jobs.filter((j) => j.stepId === "reminder" && j.state === "canceled")
    ).toHaveLength(1);
    expect(jobs.some((j) => j.key.startsWith("schedule:"))).toBe(false);
  });
  it("queues the configured confirmation once and preserves it at delivery", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      const course = await ctx.db.get(f.course);
      if (!course) {
        throw new Error("Missing course");
      }
      await ctx.db.patch(f.course, {
        settings: {
          ...course.settings,
          confirmationEmail: {
            subject: "Welcome to {{courseTitle}}",
            body: "Hi {{attendeeName}}\n\n- ++Bring ID++",
          },
        },
      });
    });
    await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: {
        overbook: false,
        reason: "Custom confirmation test",
        payment: "offline",
      },
    });
    const jobs = await f.t.run(
      async (ctx) => await ctx.db.query("registrationJobs").collect()
    );
    const confirmations = jobs.filter((job) =>
      job.key.startsWith("confirmation:")
    );
    expect(confirmations).toHaveLength(1);
    const confirmation = confirmations.at(0);
    if (!confirmation) {
      throw new Error("Missing confirmation");
    }
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: confirmation._id,
    });
    expect(claimed?.subject).toBe("Welcome to {{courseTitle}}");
    expect(claimed?.body).toBe("Hi {{attendeeName}}\n\n- ++Bring ID++");
    expect(claimed?.schedule).toBeTruthy();
    expect(claimed?.calendar).toBeTruthy();
  });
  it("email context keeps self-paced course names and tax-inclusive receipts", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { delivery: "self-paced" });
    });
    const args = attempt(f.course, f.session);
    const { sessionId: _sessionId, ...selfPaced } = args;
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...selfPaced,
      admin: { overbook: false, reason: "Email test", payment: "offline" },
    });
    await f.t.run(async (ctx) => {
      await ctx.db.patch(order.orderId, { tax: 890 });
    });
    const jobs = await f.t.run(
      async (ctx) => await ctx.db.query("registrationJobs").take(20)
    );
    const confirmation = jobs.find((job) =>
      job.key.startsWith("confirmation:")
    );
    const receipt = jobs.find((job) => job.key.startsWith("receipt:"));
    if (!(confirmation && receipt)) {
      throw new Error("Missing settlement emails");
    }
    const confirmed = await f.t.mutation(internal.registrationMail.claim, {
      id: confirmation._id,
    });
    const paid = await f.t.mutation(internal.registrationMail.claim, {
      id: receipt._id,
    });
    expect(confirmed?.title).toBe("Blended course");
    expect(confirmed?.details).toContainEqual({
      label: "Attendee",
      value: "Student",
    });
    expect(confirmed?.body).toContain("self-paced");
    expect(paid?.details).toContainEqual({
      label: "Total paid",
      value: "$108.90",
    });
    expect(paid?.details).toContainEqual({
      label: "Sales tax",
      value: "$8.90",
    });
  });
  it("email leases prevent parallel delivery and exhaust retries into attention", async () => {
    const f = await fixture();
    const job = await f.t.run(
      async (ctx) =>
        await ctx.db.insert("registrationJobs", {
          key: "test-lease",
          kind: "email",
          recipient: "safe@example.test",
          subject: "Test",
          body: "Test",
          due: Date.now(),
          attempts: 4,
          state: "pending",
        })
    );
    const claims = await Promise.all([
      f.t.mutation(internal.registrationMail.claim, { id: job }),
      f.t.mutation(internal.registrationMail.claim, { id: job }),
    ]);
    expect(claims.filter(Boolean)).toHaveLength(1);
    await f.t.mutation(internal.registrationMail.result, {
      id: job,
      success: false,
      error: "Provider unavailable",
    });
    const attention = await f.adminClient.query(
      api.registrationOperations.attention,
      {}
    );
    expect(attention.emails.map((j) => j._id)).toContain(job);
    expect(
      await f.t.mutation(internal.registrationMail.claim, { id: job })
    ).toBeNull();
  });
  it("rejects duplicate and unknown answers and preserves explicit policy acceptance", () => {
    const settings = {
      ...config,
      questions: [
        {
          id: "policy",
          title: "Policy",
          type: "checkbox" as const,
          required: true,
          options: [],
          version: 2,
          policyUrl: "https://example.test/policy",
        },
      ],
    };
    expect(() =>
      quote(
        settings,
        [
          {
            ...seat("one@example.test"),
            answers: [
              { id: "policy", value: true },
              { id: "policy", value: false },
            ],
          },
        ],
        null,
        0
      )
    ).toThrow();
    expect(() =>
      quote(
        settings,
        [
          {
            ...seat("one@example.test"),
            answers: [
              { id: "policy", value: true },
              { id: "extra", value: "bad" },
            ],
          },
        ],
        null,
        0
      )
    ).toThrow();
    const result = quote(
      settings,
      [
        {
          ...seat("one@example.test"),
          answers: [{ id: "policy", value: true }],
        },
      ],
      null,
      0
    );
    expect(result[0]?.questions[0]?.version).toBe(2);
    expect(result[0]?.acceptedAt).toBeGreaterThan(0);
  });
});

describe("Shared development service settings", () => {
  it("rejects a live shared Stripe key before creating checkout", async () => {
    const f = await fixture();
    const args = attempt(f.course, f.session);
    const order = await f.t.mutation(api.registration.reserve, args);
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_live_local_rejection_fixture");
    await expect(
      f.t.action(api.registrationExternal.checkout, {
        orderId: order.orderId,
        requestKey: args.requestKey,
      })
    ).rejects.toThrow("Configure STRIPE_SECRET_KEY with a test key");
  });
  it("purges legacy portal grants and stored tokens in bounded batches", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.insert("registrationGrants", {
        hash: "a".repeat(64),
        email: "student@example.test",
        purpose: "portal",
        expires: Date.now(),
        consumed: false,
      });
      const base = {
        kind: "email" as const,
        recipient: "student@example.test",
        subject: "Confirmed",
        body: "See your portal",
        due: Date.now(),
        attempts: 0,
        state: "sent" as const,
      };
      await ctx.db.insert("registrationJobs", { ...base, key: "plain" });
      await ctx.db.insert("registrationJobs", {
        ...base,
        key: "tokened",
        portalToken: "legacy",
      });
    });
    expect(
      await f.t.mutation(
        internal.registrationMigration.purgeLegacyPortalGrants,
        {}
      )
    ).toEqual({ grants: 1, jobs: 1 });
    expect(
      await f.t.mutation(
        internal.registrationMigration.purgeLegacyPortalGrants,
        {}
      )
    ).toEqual({ grants: 0, jobs: 0 });
    const leftovers = await f.t.run(async (ctx) => ({
      grants: await ctx.db.query("registrationGrants").collect(),
      tokens: (await ctx.db.query("registrationJobs").collect()).filter(
        (job) => job.portalToken !== undefined
      ),
    }));
    expect(leftovers.grants).toHaveLength(0);
    expect(leftovers.tokens).toHaveLength(0);
  });
  it.each([false, true])(
    "routes the sign-in code email correctly with live=%s",
    async (live) => {
      vi.stubEnv("REGISTRATION_MODE", live ? "live" : "test");
      vi.stubEnv("AUTH_EMAIL_FROM", "Training <sender@example.test>");
      vi.stubEnv("REGISTRATION_TEST_RECIPIENT", "safe@example.test");
      const send = vi.spyOn(globalThis, "fetch").mockResolvedValue(
        new Response(JSON.stringify({ id: "local-email" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        })
      );
      try {
        const { ResendOTP } = await import("../../convex/ResendOTP");
        await ResendOTP.sendVerificationRequest({
          identifier: "student@example.test",
          url: "",
          expires: new Date(Date.now() + 600_000),
          provider: { ...ResendOTP, apiKey: "re_local_mock_only" },
          token: "123456",
          theme: {},
          request: new Request("https://example.test/api/auth"),
        });
        expect(send).toHaveBeenCalledTimes(1);
        const body = JSON.parse(String(send.mock.calls[0]?.[1]?.body));
        expect(body.to).toEqual([
          live ? "student@example.test" : "safe@example.test",
        ]);
        expect(body.from).toBe("Training <sender@example.test>");
        expect(body.text).toContain("123456");
      } finally {
        send.mockRestore();
      }
    }
  );
});

describe("Group training and invoicing", () => {
  const bill = {
    billToName: "Acme Safety",
    billToEmail: "ap@example.test",
    billToAddress: "1 Main St",
    city: "Vancouver",
    state: "WA",
    postalCode: "98660",
    country: "US",
    poNumber: "PO-7",
    notes: "Net 30",
    dueDays: 30,
  };
  const group = (payment: "unpaid" | "offline" | "waived" = "unpaid") => ({
    payment,
    overbook: false,
    reason: "Group booking",
  });
  it("lets staff price a large group roster while public checkout keeps template limits", async () => {
    const f = await fixture(40);
    const roster = Array.from({ length: 25 }, (_, i) =>
      seat(`person${i}@example.test`)
    );
    await expect(
      f.t.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session),
        attendees: roster,
      })
    ).rejects.toThrow("between 1 and 20");
    const result = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      attendees: roster,
      admin: { ...group(), tuition: 8000, pricingNote: "Volume rate" },
    });
    expect(result.total).toBe(25 * 8000);
    expect(result.status).toBe("unpaid");
    const order = await f.t.run((ctx) => ctx.db.get(result.orderId));
    expect(order?.seats[0]?.lines[0]?.cents).toBe(8000);
    expect(order?.pricingNote).toBe("Volume rate");
    await expect(
      f.adminClient.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session, "x@example.test"),
        admin: { ...group(), tuition: 1 },
      })
    ).rejects.toThrow("Explain the custom group price");
    await expect(
      f.t.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session, "y@example.test"),
        admin: { ...group(), tuition: 1, pricingNote: "guest" },
      })
    ).rejects.toThrow();
  });
  it("issues unique invoices once per order, emails a pay link, and settles exactly once on a matching paid event", async () => {
    const f = await fixture(10);
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      attendees: [seat("a@example.test"), seat("b@example.test")],
      admin: group(),
    });
    const second = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session, "c@example.test"),
      admin: group(),
    });
    const [first, other] = await Promise.all([
      f.adminClient.mutation(api.registrationGroups.createInvoice, {
        orderId: order.orderId,
        ...bill,
      }),
      f.adminClient.mutation(api.registrationGroups.createInvoice, {
        orderId: second.orderId,
        ...bill,
      }),
    ]);
    const numbers = await f.t.run(async (ctx) => [
      (await ctx.db.get(first))?.number,
      (await ctx.db.get(other))?.number,
    ]);
    expect(new Set(numbers).size).toBe(2);
    expect(numbers[0]).toMatch(INVOICE_NUMBER);
    await expect(
      f.adminClient.mutation(api.registrationGroups.createInvoice, {
        orderId: order.orderId,
        ...bill,
      })
    ).rejects.toThrow("already open");
    await expect(
      f.outsiderClient.query(api.registrationGroups.invoices, {
        paginationOpts: { cursor: null, numItems: 50 },
      })
    ).rejects.toThrow("Forbidden");
    await f.t.mutation(internal.registrationGroups.attachStripeInvoice, {
      id: first,
      stripeInvoiceId: "in_test_1",
      stripeCustomerId: "cus_1",
      hostedUrl: "https://invoice.stripe.com/i/test",
      pdfUrl: "https://pay.stripe.com/invoice/test/pdf",
      tax: 1700,
    });
    const job = await f.t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").take(100)).find(
        (j) => j.key === `invoice:${first}`
      )
    );
    expect(job?.recipient).toBe("ap@example.test");
    expect(job?.link?.url).toBe("https://invoice.stripe.com/i/test");
    await expect(
      f.adminClient.mutation(api.registrationPayments.createPaymentLink, {
        orderId: order.orderId,
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("Void the open invoice");
    await expect(
      f.t.mutation(internal.registrationGroups.invoicePaid, {
        eventId: "evt_bad",
        stripeInvoiceId: "in_test_1",
        amount: 1,
        currency: "usd",
        live: false,
      })
    ).rejects.toThrow("does not match");
    await expect(
      f.t.mutation(internal.registrationGroups.invoicePaid, {
        eventId: "evt_untaxed",
        stripeInvoiceId: "in_test_1",
        amount: order.total + 1700,
        tax: 0,
        currency: "usd",
        live: false,
      })
    ).rejects.toThrow("does not match");
    const paid = {
      eventId: "evt_paid",
      stripeInvoiceId: "in_test_1",
      amount: order.total + 1700,
      tax: 1700,
      currency: "usd",
      paymentIntent: "pi_group",
      live: false,
    };
    await f.t.mutation(internal.registrationGroups.invoicePaid, paid);
    await f.t.mutation(internal.registrationGroups.invoicePaid, paid);
    const state = await f.t.run(async (ctx) => ({
      order: await ctx.db.get(order.orderId),
      invoice: await ctx.db.get(first),
      seats: await ctx.db
        .query("registrationSeats")
        .withIndex("by_orderId", (q) => q.eq("orderId", order.orderId))
        .take(10),
      events: (await ctx.db.query("registrationEvents").take(100)).filter(
        (e) => e.type === "invoice.paid"
      ),
    }));
    expect(state.order?.status).toBe("settled");
    expect(state.order?.tax).toBe(1700);
    expect(state.order?.source).toBe("invoice");
    expect(state.order?.paymentIntent).toBe("pi_group");
    expect(state.invoice?.status).toBe("paid");
    expect(state.seats.every((s) => s.state === "active")).toBe(true);
    expect(state.events).toHaveLength(1);
    await expect(
      f.adminClient.mutation(api.registrationGroups.voidInvoice, {
        id: first,
        reason: "oops",
      })
    ).rejects.toThrow("Paid invoices cannot be voided");
  });
  it("records offline invoice payment through the shared finalizer and voids without touching the order", async () => {
    const f = await fixture(10);
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: group(),
    });
    const id = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      { orderId: order.orderId, ...bill }
    );
    await f.adminClient.mutation(api.registrationGroups.recordInvoicePayment, {
      id,
      reason: "Check #1001",
    });
    const paid = await f.t.run(async (ctx) => ({
      order: await ctx.db.get(order.orderId),
      invoice: await ctx.db.get(id),
    }));
    expect(paid.order?.status).toBe("settled");
    expect(paid.order?.source).toBe("offline");
    expect(paid.invoice?.method).toBe("offline");
    const second = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session, "second@example.test"),
      admin: group(),
    });
    const voided = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      { orderId: second.orderId, ...bill, dueDays: 0 }
    );
    await f.t.run(async (ctx) => {
      await ctx.db.patch(voided, { status: "open", dueAt: Date.now() - 1 });
    });
    const attention = await f.adminClient.query(
      api.registrationOperations.attention
    );
    expect(attention.invoices.map((i) => i._id)).toEqual([voided]);
    await f.adminClient.mutation(api.registrationGroups.voidInvoice, {
      id: voided,
      reason: "Customer will pay by card",
    });
    const after = await f.t.run(async (ctx) => ({
      order: await ctx.db.get(second.orderId),
      invoice: await ctx.db.get(voided),
    }));
    expect(after.invoice?.status).toBe("void");
    expect(after.order?.status).toBe("unpaid");
    await expect(
      f.adminClient.mutation(api.registrationPayments.createPaymentLink, {
        orderId: second.orderId,
        requestKey: crypto.randomUUID(),
      })
    ).resolves.toBeNull();
    const summary = await f.adminClient.query(
      api.registrationDashboard.summary
    );
    expect(summary.ordersSettled).toBe(1);
    expect(summary.revenue).toBe(10_000);
  });
  it("accepts public group requests with rate limiting and queues a staff alert with a link", async () => {
    const f = await fixture();
    const request = {
      organization: "Acme Safety",
      contactName: "Pat",
      email: "pat@example.test",
      phone: "",
      courseInterest: "BLS for 12 nurses",
      headcount: 12,
      preferredDates: "Early next month",
      location: "On-site",
      notes: "",
    };
    const id = await f.t.mutation(
      api.registrationGroups.submitGroupRequest,
      request
    );
    const job = await f.t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").take(100)).find(
        (j) => j.key === `group-request:${id}`
      )
    );
    expect(job?.link?.url).toBe("/admin/groups");
    expect(job?.body).toContain("Acme Safety");
    await expect(
      f.t.mutation(api.registrationGroups.submitGroupRequest, {
        ...request,
        headcount: 0,
      })
    ).rejects.toThrow("number of attendees");
    await expect(
      f.outsiderClient.query(api.registrationGroups.groupRequests, {
        paginationOpts: { numItems: 50, cursor: null },
      })
    ).rejects.toThrow("Forbidden");
    expect(
      (
        await f.adminClient.query(api.registrationGroups.groupRequests, {
          paginationOpts: { numItems: 50, cursor: null },
          status: "new",
        })
      ).page
    ).toHaveLength(1);
    await f.adminClient.mutation(api.registrationGroups.updateGroupRequest, {
      id,
      status: "contacted",
      internalNotes: "Called and left a message",
    });
    expect(
      (await f.adminClient.query(api.registrationDashboard.summary))
        .newGroupRequests
    ).toBe(0);
    await Promise.all(
      Array.from({ length: 4 }, () =>
        f.t.mutation(api.registrationGroups.submitGroupRequest, request)
      )
    );
    await expect(
      f.t.mutation(api.registrationGroups.submitGroupRequest, request)
    ).rejects.toThrow("Too many attempts");
  });
});

describe("Roster parsing", () => {
  it("accepts common paste formats, ignores headers, and flags problems", () => {
    const rows = parseRoster(
      [
        "Name, Email",
        "Jane Doe, jane@example.test",
        "JOHN@example.test, John Smith",
        "Ann Lee <ann@example.test>",
        "Bob\tbob@example.test",
        "nobody@example.test",
        "Missing Email Person",
        "jane@example.test, Jane Again",
        "",
      ].join("\n"),
      (index) => `row-${index}`
    );
    expect(rows.map((r) => [r.name, r.email, r.issue])).toEqual([
      ["Jane Doe", "jane@example.test", undefined],
      ["John Smith", "john@example.test", undefined],
      ["Ann Lee", "ann@example.test", undefined],
      ["Bob", "bob@example.test", undefined],
      ["", "nobody@example.test", "Missing name"],
      ["Missing Email Person", "", "Missing email"],
      ["Jane Again", "jane@example.test", "Duplicate email in roster"],
    ]);
    expect(rosterSummary(rows)).toEqual({ total: 7, ready: 4, problems: 3 });
  });
});

describe("Stripe Tax", () => {
  it("stamps tax codes on quoted lines from the template, session override, and material", async () => {
    const f = await fixture();
    expect(
      effective(
        { ...config, taxCode: "txcd_20030000" },
        { taxCode: "txcd_10000000" }
      ).taxCode
    ).toBe("txcd_10000000");
    expect(effective(config, { taxCode: "txcd_10000000" }).taxCode).toBe(
      "txcd_10000000"
    );
    expect(() => validateSettings({ ...config, taxCode: "nope" })).toThrow(
      "txcd_"
    );
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.material, { taxCode: "txcd_10000000" });
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          taxCode: "txcd_20030000",
          materials: [
            {
              id: "online",
              materialId: f.material,
              title: "Online code",
              policy: "included",
              cents: 1000,
            },
          ],
        },
      });
    });
    const order = await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session)
    );
    const lines = await f.t.run(
      async (ctx) => (await ctx.db.get(order.orderId))?.seats[0]?.lines
    );
    expect(lines?.map((l) => [l.id, l.taxCode])).toEqual([
      ["tuition", "txcd_20030000"],
      ["online", "txcd_10000000"],
    ]);
  });
  it("accepts checkout payments only when the amount equals the quote plus the reported tax, records tax, and lets refunds include it", async () => {
    const f = await fixture();
    const order = await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session)
    );
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: order.orderId,
      session: "cs_tax",
      secret: "cs_local_secret",
    });
    const event = {
      orderId: order.orderId,
      session: "cs_tax",
      eventId: "evt_tax",
      amount: 10_850,
      tax: 850,
      currency: "usd",
      paid: true,
      live: false,
      type: "checkout.session.completed",
      paymentIntent: "pi_tax",
    };
    await expect(
      f.t.mutation(internal.registrationPayments.paymentEvent, {
        ...event,
        tax: 0,
      })
    ).rejects.toThrow("quote");
    await f.t.mutation(internal.registrationPayments.paymentEvent, event);
    const settled = await f.t.run((ctx) => ctx.db.get(order.orderId));
    expect(settled?.status).toBe("settled");
    expect(settled?.tax).toBe(850);
    const receipt = await f.t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").take(100)).find(
        (j) => j.key === `receipt:${order.orderId}`
      )
    );
    expect(receipt?.body).toContain("108.50");
    expect(receipt?.body).toContain("8.50 sales tax");
    await expect(
      f.adminClient.mutation(api.registrationPayments.requestRefund, {
        orderId: order.orderId,
        cents: 10_851,
        key: crypto.randomUUID(),
        reason: "Too much",
      })
    ).rejects.toThrow("exceeds");
    const id = await f.adminClient.mutation(
      api.registrationPayments.requestRefund,
      {
        orderId: order.orderId,
        cents: 10_850,
        key: crypto.randomUUID(),
        reason: "Full refund including tax",
      }
    );
    const refund = await f.t.run((ctx) => ctx.db.get(id));
    expect(refund?.allocations).toEqual([
      { email: "student@example.test", lineId: "tuition", cents: 10_000 },
      { email: "order", lineId: "tax", cents: 850 },
    ]);
  });
});

describe("PR review regressions", () => {
  const admin = {
    payment: "unpaid" as const,
    overbook: false,
    reason: "Regression test",
  };
  const bill = {
    billToName: "Test",
    billToEmail: "buyer@example.test",
    billToAddress: "100 Main St",
    city: "Vancouver",
    state: "WA",
    postalCode: "98660",
    country: "US",
    poNumber: "",
    notes: "",
    dueDays: 30,
  };
  it("settles all 100 supported seats and requires explicit whole-group cancellation", async () => {
    const f = await fixture(200);
    const result = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin,
      attendees: Array.from({ length: 100 }, (_, i) =>
        seat(`large${i}@example.test`)
      ),
    });
    const seats = await f.adminClient.query(
      api.registrationOperations.orderSeats,
      { orderId: result.orderId }
    );
    expect(seats).toHaveLength(100);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: result.orderId,
      source: "offline",
      reason: "Paid",
    });
    const paid = await f.adminClient.query(
      api.registrationOperations.orderSeats,
      { orderId: result.orderId }
    );
    expect(paid.every((s) => s.state === "active" && s.settledAt)).toBe(true);
    const unpaid = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin,
      attendees: Array.from({ length: 60 }, (_, i) =>
        seat(`cancel${i}@example.test`)
      ),
    });
    const members = await f.adminClient.query(
      api.registrationOperations.orderSeats,
      { orderId: unpaid.orderId }
    );
    const first = members.at(0);
    if (!first) {
      throw new Error("Missing seat");
    }
    await expect(
      f.adminClient.mutation(api.registrationOperations.cancelSeat, {
        seatId: first._id,
        reason: "Cancel",
        notify: true,
      })
    ).rejects.toThrow("whole order");
    expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(160);
    await f.adminClient.mutation(api.registrationOperations.cancelSeat, {
      seatId: first._id,
      reason: "Cancel",
      notify: true,
      cancelWholeOrder: true,
    });
    expect(
      (
        await f.adminClient.query(api.registrationOperations.orderSeats, {
          orderId: unpaid.orderId,
        })
      ).every((s) => s.state === "canceled")
    ).toBe(true);
    // A second cancel must say so instead of quietly succeeding.
    await expect(
      f.adminClient.mutation(api.registrationOperations.cancelSeat, {
        seatId: first._id,
        reason: "Again",
        notify: false,
      })
    ).rejects.toThrow("already canceled");
    // The bulk mutation reports the already-canceled group as skipped.
    expect(
      await f.adminClient.mutation(
        api.registrationOperations.cancelOrderSeats,
        { orderId: unpaid.orderId, reason: "Bulk", notify: false }
      )
    ).toEqual({ canceled: 0, skipped: members.length });
    expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(100);
  });
  it("retains invoice tax on offline settlement and blocks bypassing a payable invoice", async () => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin,
    });
    const id = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      { orderId: order.orderId, ...bill }
    );
    await expect(
      f.adminClient.mutation(api.registrationOperations.recordPayment, {
        orderId: order.orderId,
        source: "offline",
        reason: "Paid",
      })
    ).rejects.toThrow("invoice");
    await f.t.mutation(internal.registrationGroups.attachStripeInvoice, {
      id,
      stripeInvoiceId: "in_tax",
      stripeCustomerId: "cus_test",
      hostedUrl: "https://invoice.stripe.com/test",
      tax: 850,
    });
    await f.adminClient.mutation(api.registrationGroups.recordInvoicePayment, {
      id,
      reason: "Check",
    });
    expect((await f.t.run((ctx) => ctx.db.get(order.orderId)))?.tax).toBe(850);
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(
      jobs.find((j) => j.key === `receipt:${order.orderId}`)?.body
    ).toContain("108.50");
    const invoiceJob = jobs.find((j) => j.key === `invoice:${id}`);
    if (!invoiceJob) {
      throw new Error("Missing invoice job");
    }
    expect(
      await f.t.mutation(internal.registrationMail.claim, {
        id: invoiceJob._id,
      })
    ).toBeNull();
    vi.stubEnv("REGISTRATION_MODE", "test");
    await f.t.mutation(internal.registrationGroups.invoicePaid, {
      eventId: "evt_extra",
      stripeInvoiceId: "in_tax",
      amount: 10_850,
      tax: 850,
      currency: "usd",
      paymentIntent: "pi_extra",
      live: false,
    });
    const extra = await f.t.run((ctx) => ctx.db.get(order.orderId));
    expect(extra?.status).toBe("exception");
    expect(extra?.paymentIntent).toBe("pi_extra");
    const refund = await f.adminClient.mutation(
      api.registrationPayments.requestRefund,
      {
        orderId: order.orderId,
        cents: 10_850,
        reason: "Extra card payment",
        key: crypto.randomUUID(),
      }
    );
    await f.t.mutation(internal.registrationPayments.refundFailure, {
      id: refund,
      error: "Rejected",
      terminal: true,
    });
    expect(
      (await f.t.run((ctx) => ctx.db.get(order.orderId)))?.refundReserved
    ).toBe(0);
    expect((await f.t.run((ctx) => ctx.db.get(refund)))?.state).toBe("failed");
    const originalSeat = (
      await f.adminClient.query(api.registrationOperations.orderSeats, {
        orderId: order.orderId,
      })
    ).at(0);
    if (!originalSeat) {
      throw new Error("Missing attendee");
    }
    const cheaper = await f.t.run(async (ctx) => {
      const session = await ctx.db.get(f.session);
      if (!session) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = session;
      return await ctx.db.insert("registrationSessions", {
        ...value,
        code: "duplicate-payment-transfer",
        reserved: 0,
        overrides: { tuition: 5000 },
      });
    });
    await expect(
      f.adminClient.mutation(api.registrationTransfers.transfer, {
        seatId: originalSeat._id,
        sessionId: cheaper,
        choice: "refund",
        reason: "Lower price",
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("reconcile first");
    const returned = await f.adminClient.mutation(
      api.registrationPayments.requestRefund,
      {
        orderId: order.orderId,
        cents: 10_850,
        reason: "Return duplicate payment",
        key: crypto.randomUUID(),
      }
    );
    await f.t.mutation(internal.registrationPayments.finishRefund, {
      id: returned,
      stripeId: "re_duplicate",
    });
    expect((await f.t.run((ctx) => ctx.db.get(order.orderId)))?.status).toBe(
      "settled"
    );
    // Revenue is tax-inclusive for every settled order, so the original
    // offline sale keeps its tax after the duplicate card payment is returned.
    expect(
      (await f.adminClient.query(api.registrationDashboard.summary, {})).revenue
    ).toBe(10_850);
    const attendee = (
      await f.adminClient.query(api.registrationOperations.orderSeats, {
        orderId: order.orderId,
      })
    ).at(0);
    if (!attendee) {
      throw new Error("Missing attendee");
    }
    expect(
      (
        await f.adminClient.query(api.registrationTransfers.preview, {
          seatId: attendee._id,
          sessionId: f.session,
        })
      ).original
    ).toBe(10_000);
  });
  it("closes an invoice attached after cancellation without emailing its payment link", async () => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin,
    });
    const id = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      { orderId: order.orderId, ...bill }
    );
    await f.adminClient.mutation(api.registrationGroups.voidInvoice, {
      id,
      reason: "Cancel",
    });
    await f.t.mutation(internal.registrationGroups.attachStripeInvoice, {
      id,
      stripeInvoiceId: "in_late",
      stripeCustomerId: "cus_test",
      hostedUrl: "https://invoice.stripe.com/test",
      tax: 850,
    });
    expect((await f.t.run((ctx) => ctx.db.get(id)))?.status).toBe("void");
    expect(
      (await f.t.run((ctx) => ctx.db.query("registrationJobs").collect())).some(
        (j) => j.key === `invoice:${id}`
      )
    ).toBe(false);
  });
  it("preserves unpaid staff enrollment when checkout is past the public cutoff", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.session, { firstStart: Date.now() - 1000 })
    );
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin,
    });
    await expect(
      f.adminClient.mutation(api.registrationPayments.createPaymentLink, {
        orderId: order.orderId,
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("closed");
    expect((await f.t.run((ctx) => ctx.db.get(order.orderId)))?.status).toBe(
      "unpaid"
    );
    expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(1);
  });
  it("revokes instructor access even when stale assignments remain", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.insert("registrationInstructorAssignments", {
        userId: f.instructor,
        sessionId: f.session,
      });
      const profile = await ctx.db
        .query("profiles")
        .withIndex("by_user", (q) => q.eq("userId", f.instructor))
        .unique();
      if (profile) {
        await ctx.db.patch(profile._id, { isInstructor: false });
      }
    });
    await expect(
      f.instructorClient.query(api.registrationOperations.assignedSessions, {
        paginationOpts: { numItems: 50, cursor: null },
      })
    ).rejects.toThrow("instructor");
  });
  it("does not invite waitlists for a closed course", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.course, { enrollmentOpen: false });
      await ctx.db.insert("registrationWaitlist", {
        sessionId: f.session,
        name: "Waiting",
        email: "wait@example.test",
        state: "waiting",
      });
    });
    await f.t.mutation(internal.registrationWaitlist.advance, {
      sessionId: f.session,
    });
    expect(
      (await f.t.run((ctx) => ctx.db.query("registrationWaitlist").first()))
        ?.state
    ).toBe("waiting");
    expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(0);
  });
  it("keeps reminders after repeated reschedules and applies edited grading rules", async () => {
    const f = await fixture();
    const email = {
      id: "reminder",
      anchor: "first" as const,
      offsetMinutes: -10,
      subject: "Old",
      body: "Old",
    };
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, { settings: { ...config, emails: [email] } })
    );
    await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { ...admin, payment: "offline" },
    });
    const outcome = {
      id: "exam",
      title: "Exam",
      type: "percentage" as const,
      required: true,
      minimum: 90,
      options: [],
      version: 2,
    };
    await f.t.run((ctx) =>
      ctx.db.patch(f.session, {
        revision: 2,
        overrides: {
          outcomes: [outcome],
          emails: [{ ...email, subject: "New" }],
        },
      })
    );
    await f.t.mutation(internal.registrationOperations.reschedule, {
      sessionId: f.session,
      notify: false,
      cursor: null,
    });
    await f.t.mutation(internal.registrationOperations.reschedule, {
      sessionId: f.session,
      notify: false,
      cursor: null,
    });
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(jobs.filter((j) => j.stepId && j.state === "pending")).toHaveLength(
      1
    );
    expect(jobs.find((j) => j.stepId && j.state === "pending")?.subject).toBe(
      "New"
    );
    expect(
      (await f.t.run((ctx) => ctx.db.query("registrationSeats").first()))
        ?.outcomeDefinitions
    ).toEqual([outcome]);
  });
  it("finds future classes after more than 50 historical sessions and pages staff catalogs", async () => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      const original = await ctx.db.get(f.session);
      if (!original) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = original;
      await ctx.db.patch(_id, { firstStart: Date.now() - 86_400_000 });
      await Promise.all(
        Array.from({ length: 60 }, (_, i) =>
          ctx.db.insert("registrationSessions", {
            ...value,
            code: `past-${i}`,
            firstStart: Date.now() - 86_400_000,
          })
        )
      );
      await ctx.db.insert("registrationSessions", {
        ...value,
        code: "future-last",
      });
    });
    const upcoming = await f.t.query(api.registration.publicCourseSessions, {
      courseId: f.course,
    });
    expect(upcoming.map((s) => s.code)).toContain("future-last");
    const page = await f.adminClient.query(api.registration.sessions, {
      paginationOpts: { cursor: null, numItems: 50 },
    });
    expect(page.isDone).toBe(false);
    const rest = await f.adminClient.query(api.registration.sessions, {
      paginationOpts: { cursor: page.continueCursor, numItems: 50 },
    });
    expect(page.page.length + rest.page.length).toBe(62);
  });
  it("refunds the original payment after a keep-price transfer chain", async () => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { ...admin, payment: "offline" },
    });
    const targets = await f.t.run(async (ctx) => {
      await ctx.db.patch(order.orderId, { paymentIntent: "pi_original" });
      const original = await ctx.db.get(f.session);
      if (!original) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = original;
      return await Promise.all(
        [15_000, 8000].map((tuition, i) =>
          ctx.db.insert("registrationSessions", {
            ...value,
            code: `transfer-${i}`,
            reserved: 0,
            overrides: { tuition },
          })
        )
      );
    });
    const source = (
      await f.adminClient.query(api.registrationOperations.orderSeats, {
        orderId: order.orderId,
      })
    ).at(0);
    const [higher, lower] = targets;
    if (!(source && higher && lower)) {
      throw new Error("Missing transfer fixture");
    }
    const first = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: source._id,
        sessionId: higher,
        choice: "keep",
        reason: "Keep paid price",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(
      (await f.t.run((ctx) => ctx.db.get(first.seatId)))?.snapshot.total
    ).toBe(10_000);
    const second = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: first.seatId,
        sessionId: lower,
        choice: "refund",
        reason: "Lower price",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(second.adjustment).toBe(-2000);
    const refund = await f.t.run((ctx) =>
      ctx.db.query("registrationRefunds").first()
    );
    expect(refund?.orderId).toBe(order.orderId);
    expect(refund?.cents).toBe(2000);
  });
  it("releases failed refund reservations and reports zero after a tax-inclusive full refund", async () => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { ...admin, payment: "offline" },
    });
    await f.t.run((ctx) =>
      ctx.db.patch(order.orderId, { paymentIntent: "pi_refund", tax: 850 })
    );
    const id = await f.adminClient.mutation(
      api.registrationPayments.requestRefund,
      {
        orderId: order.orderId,
        cents: 10_850,
        key: crypto.randomUUID(),
        reason: "Test",
      }
    );
    await f.t.mutation(internal.registrationPayments.refundEvent, {
      id,
      stripeId: "re_failed",
      amount: 10_850,
      paymentIntent: "pi_refund",
      succeeded: false,
      failed: true,
    });
    expect(
      (await f.t.run((ctx) => ctx.db.get(order.orderId)))?.refundReserved
    ).toBe(0);
    const retry = await f.adminClient.mutation(
      api.registrationPayments.requestRefund,
      {
        orderId: order.orderId,
        cents: 10_850,
        key: crypto.randomUUID(),
        reason: "Retry",
      }
    );
    await f.t.mutation(internal.registrationPayments.finishRefund, {
      id: retry,
      stripeId: "re_success",
    });
    expect(
      (await f.adminClient.query(api.registrationDashboard.summary, {})).revenue
    ).toBe(0);
  });
});

describe("Fulfillment and transfer review coverage", () => {
  it("does not let a later buyer consume inventory ahead of an earlier paid entitlement", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, {
        settings: {
          ...config,
          tuition: 0,
          materials: [
            {
              id: "code",
              materialId: f.material,
              title: "Code",
              policy: "included",
              cents: 0,
            },
          ],
        },
      })
    );
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session, "first@example.test")
    );
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.material,
      input: "https://codes.example.test/fifo",
      preview: false,
    });
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session, "second@example.test")
    );
    await f.t.mutation(internal.registrationOperations.restock, {
      materialId: f.material,
    });
    const entitlements = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").collect()
    );
    const ready = entitlements.find((e) => e.state === "ready");
    expect(ready).toBeDefined();
    expect(
      ready ? (await f.t.run((ctx) => ctx.db.get(ready.seatId)))?.email : ""
    ).toBe("first@example.test");
    expect(entitlements.filter((e) => e.state === "pending")).toHaveLength(1);
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(jobs.filter((j) => j.key.startsWith("assigned:"))).toHaveLength(1);
  });
  it("restores a retired code to the pool with an audit entry and refuses delivered codes", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, {
        settings: {
          ...config,
          tuition: 0,
          materials: [
            {
              id: "code",
              materialId: f.material,
              title: "Code",
              policy: "included",
              cents: 0,
            },
          ],
        },
      })
    );
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.material,
      input:
        "https://codes.example.test/held\nhttps://codes.example.test/spare",
      preview: false,
    });
    const codes = await f.t.run((ctx) =>
      ctx.db.query("registrationCodes").collect()
    );
    const held = codes.find((c) => c.url.endsWith("/held"));
    const spare = codes.find((c) => c.url.endsWith("/spare"));
    if (!(held && spare)) {
      throw new Error("Missing codes");
    }
    await expect(
      f.adminClient.mutation(api.registrationOperations.restoreCode, {
        codeId: held._id,
        reason: "Not retired",
      })
    ).rejects.toThrow("Only retired codes");
    await f.adminClient.mutation(api.registrationOperations.manageCode, {
      codeId: held._id,
      reason: "Hand sale",
    });
    await f.adminClient.mutation(api.registrationOperations.manageCode, {
      codeId: spare._id,
      reason: "Hand sale",
    });
    await expect(
      f.t.mutation(api.registrationOperations.restoreCode, {
        codeId: held._id,
        reason: "Anonymous",
      })
    ).rejects.toThrow();
    await expect(
      f.adminClient.mutation(api.registrationOperations.restoreCode, {
        codeId: held._id,
        reason: " ",
      })
    ).rejects.toThrow("Reason required");
    await f.adminClient.mutation(api.registrationOperations.restoreCode, {
      codeId: held._id,
      reason: "Still valid with the AHA",
    });
    const after = await f.t.run(async (ctx) => ({
      code: await ctx.db.get(held._id),
      material: await ctx.db.get(f.material),
      activity: await ctx.db
        .query("registrationActivity")
        .filter((q) => q.eq(q.field("action"), "code-restored"))
        .collect(),
    }));
    expect(after.code?.state).toBe("available");
    expect(after.material?.availableCount).toBe(1);
    expect(after.material?.retiredCount).toBe(1);
    expect(after.activity).toHaveLength(1);
    expect(after.activity.at(0)?.entity).toBe(held._id);
    const scheduled = (
      await f.t.run((ctx) =>
        ctx.db.system.query("_scheduled_functions").collect()
      )
    ).filter((job) => job.name.includes("restock"));
    const restoreJob = scheduled.at(-1);
    expect(scheduled).toHaveLength(2);
    expect(restoreJob?.args[0]).toEqual({ materialId: f.material });
    await f.t.mutation(
      internal.registrationOperations.restock,
      restoreJob?.args[0]
    );
    const entitlement = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").first()
    );
    expect(entitlement?.state).toBe("ready");
    expect(entitlement?.codeId).toBe(held._id);
    await f.t.run((ctx) =>
      ctx.db.patch(spare._id, { entitlementId: entitlement?._id })
    );
    await expect(
      f.adminClient.mutation(api.registrationOperations.restoreCode, {
        codeId: spare._id,
        reason: "Delivered before",
      })
    ).rejects.toThrow("delivered to a student");
  });
  it("requires new destination answers and stamps transfer adjustment tax codes", async () => {
    const f = await fixture();
    const original = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { payment: "offline", overbook: false, reason: "Test" },
    });
    const target = await f.t.run(async (ctx) => {
      await ctx.db.patch(f.material, { taxCode: "txcd_10000000" });
      const source = await ctx.db.get(f.session);
      if (!source) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = source;
      return await ctx.db.insert("registrationSessions", {
        ...value,
        code: "questions-and-tax",
        reserved: 0,
        overrides: {
          tuition: 15_000,
          taxCode: "txcd_20030000",
          materials: [
            {
              id: "new-code",
              materialId: f.material,
              title: "Online",
              policy: "included",
              cents: 5000,
            },
          ],
          questions: [
            {
              id: "new-policy",
              title: "New policy",
              type: "checkbox",
              required: true,
              options: [],
              version: 1,
            },
          ],
        },
      });
    });
    const source = (
      await f.adminClient.query(api.registrationOperations.orderSeats, {
        orderId: original.orderId,
      })
    ).at(0);
    if (!source) {
      throw new Error("Missing seat");
    }
    const args = {
      seatId: source._id,
      sessionId: target,
      choice: "collect" as const,
      reason: "Transfer",
      requestKey: crypto.randomUUID(),
    };
    expect(
      (
        await f.adminClient.query(api.registrationTransfers.preview, {
          seatId: source._id,
          sessionId: target,
        })
      ).difference
    ).toBe(10_000);
    await expect(
      f.adminClient.mutation(api.registrationTransfers.transfer, args)
    ).rejects.toThrow("Required");
    const moved = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      { ...args, answers: [{ id: "new-policy", value: true }] }
    );
    const order = await f.t.run((ctx) => ctx.db.get(moved.orderId));
    expect(order?.seats.at(0)?.lines.map((l) => [l.cents, l.taxCode])).toEqual([
      [7500, "txcd_20030000"],
      [2500, "txcd_10000000"],
    ]);
    expect(
      (await f.t.run((ctx) => ctx.db.get(source._id)))?.snapshot.attendee
        .answers
    ).toEqual([]);
  });
  it("applies template reminder edits and removes deleted reminders from existing registrations", async () => {
    const f = await fixture();
    const reminder = {
      id: "reminder",
      anchor: "first" as const,
      offsetMinutes: -10,
      subject: "Before",
      body: "Before",
    };
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, { settings: { ...config, emails: [reminder] } })
    );
    await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { payment: "offline", overbook: false, reason: "Test" },
    });
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, {
        settings: {
          ...config,
          emails: [{ ...reminder, subject: "After", offsetMinutes: -20 }],
        },
      })
    );
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(jobs.find((j) => j.stepId && j.state === "pending")?.subject).toBe(
      "After"
    );
    await f.t.run((ctx) => ctx.db.patch(f.course, { settings: config }));
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    expect(
      (
        await f.t.run((ctx) => ctx.db.query("registrationJobs").collect())
      ).filter((j) => j.stepId && j.state === "pending")
    ).toHaveLength(0);
  });
  it("retains real roster rows whose names look like headers", () => {
    const rows = parseRoster(
      "Name Person, name@example.test\nFirst Student, first@example.test",
      String
    );
    expect(rows).toHaveLength(2);
    expect(rows.map((r) => r.email)).toEqual([
      "name@example.test",
      "first@example.test",
    ]);
  });
});

describe("Staff-only settlement", () => {
  it("settles authorized free enrollment even when public enrollment is closed", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, {
        enrollmentOpen: false,
        settings: { ...config, tuition: 0 },
      })
    );
    const result = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { payment: "unpaid", overbook: false, reason: "Private group" },
    });
    expect(result.status).toBe("settled");
    expect((await f.t.run((ctx) => ctx.db.get(result.orderId)))?.status).toBe(
      result.status
    );
    expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(1);
  });
});

it("refuses manual code assignment after a paid seat is canceled", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, {
      settings: {
        ...config,
        tuition: 0,
        materials: [
          {
            id: "code",
            materialId: f.material,
            title: "Code",
            policy: "included",
            cents: 0,
          },
        ],
      },
    })
  );
  await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
  const entitlement = await f.t.run((ctx) =>
    ctx.db.query("registrationEntitlements").first()
  );
  if (!entitlement) {
    throw new Error("Missing entitlement");
  }
  await f.t.run((ctx) =>
    ctx.db.patch(entitlement.seatId, { state: "canceled" })
  );
  await f.adminClient.mutation(api.registrationOperations.addStock, {
    materialId: f.material,
    input: "https://codes.example.test/manual",
    preview: false,
  });
  const code = await f.t.run((ctx) =>
    ctx.db.query("registrationCodes").first()
  );
  if (!code) {
    throw new Error("Missing code");
  }
  await expect(
    f.adminClient.mutation(api.registrationOperations.manageCode, {
      codeId: code._id,
      entitlementId: entitlement._id,
      reason: "Assign",
    })
  ).rejects.toThrow("active paid");
  expect((await f.t.run((ctx) => ctx.db.get(code._id)))?.state).toBe(
    "available"
  );
});

it("rejects late checkout attachment without exposing a payable URL", async () => {
  const f = await fixture();
  const order = await f.t.mutation(
    api.registration.reserve,
    attempt(f.course, f.session)
  );
  await f.t.run((ctx) => ctx.db.patch(order.orderId, { status: "expired" }));
  expect(
    await f.t.mutation(internal.registrationPayments.attachCheckout, {
      orderId: order.orderId,
      session: "cs_race",
      secret: "cs_race_secret_local",
    })
  ).toBe(false);
  expect(
    (await f.t.run((ctx) => ctx.db.get(order.orderId)))?.checkoutSecret
  ).toBeUndefined();
});

it("retains late card payments for refund without activating seats after cutoff", async () => {
  const f = await fixture();
  const order = await f.t.mutation(
    api.registration.reserve,
    attempt(f.course, f.session)
  );
  await f.t.run(async (ctx) => {
    await ctx.db.patch(f.session, { firstStart: Date.now() - 1 });
    const saved = await ctx.db.get(order.orderId);
    if (!saved) {
      throw new Error("Missing order");
    }
    const { settle } = await import("../../convex/registrationHelpers");
    await settle(ctx, saved, "stripe-test", "pi_after_cutoff");
  });
  const saved = await f.t.run((ctx) => ctx.db.get(order.orderId));
  expect(saved?.status).toBe("exception");
  expect(saved?.paymentIntent).toBe("pi_after_cutoff");
  expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(0);
  expect(
    (await f.t.query(api.registration.detail, { code: "test-stable-code" }))
      ?.state
  ).toBe("closed");
});

it("delivers explicit staff messages to unpaid attendees without private joining instructions", async () => {
  const f = await fixture();
  await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    admin: { payment: "unpaid", overbook: false, reason: "Group" },
  });
  const enrolled = await f.t.run((ctx) =>
    ctx.db.query("registrationSeats").first()
  );
  if (!enrolled) {
    throw new Error("Missing attendee");
  }
  const id = await f.t.run((ctx) =>
    ctx.db.insert("registrationJobs", {
      key: "staff:test",
      kind: "email",
      recipient: enrolled.email,
      subject: "Please confirm",
      body: "Contact us",
      state: "pending",
      attempts: 0,
      due: Date.now(),
      seatId: enrolled._id,
      sessionId: f.session,
    })
  );
  const message = await f.t.mutation(internal.registrationMail.claim, { id });
  expect(message?.body).toBe("Contact us");
  expect(message?.schedule).not.toContain("Private");
  expect(message?.calendar).toBeUndefined();
});

it("marks scheduled steps sent after the class ends for the review request", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } })
  );
  await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
  const enrolled = await f.t.run((ctx) =>
    ctx.db.query("registrationSeats").first()
  );
  if (!enrolled) {
    throw new Error("Missing attendee");
  }
  const emailStep = (id: string, anchor: "first" | "last", offset: number) => ({
    id,
    anchor,
    offsetMinutes: offset,
    subject: id,
    body: id,
  });
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, {
      settings: {
        ...config,
        tuition: 0,
        emails: [
          emailStep("reminder", "first", -60),
          emailStep("follow-up", "last", 60),
        ],
      },
    })
  );
  const step = (stepId: string) =>
    f.t.run((ctx) =>
      ctx.db.insert("registrationJobs", {
        key: `step:${enrolled._id}:${stepId}:1`,
        kind: "email",
        recipient: enrolled.email,
        subject: "Thanks for training with us",
        body: "Your eCard is in your portal.",
        state: "pending",
        attempts: 0,
        due: Date.now(),
        seatId: enrolled._id,
        sessionId: f.session,
        stepId,
        scheduleRevision: 1,
      })
    );
  const afterClass = async (stepId: string) => {
    const id = await step(stepId);
    const message = await f.t.mutation(internal.registrationMail.claim, {
      id,
    });
    await f.t.run((ctx) => ctx.db.patch(id, { state: "canceled" }));
    return message?.afterClass;
  };
  expect(await afterClass("follow-up")).toBe(false);

  await f.t.run((ctx) =>
    ctx.db.patch(f.session, { lastEnd: Date.now() - 60_000 })
  );
  expect(await afterClass("reminder")).toBe(false);
  expect(await afterClass("follow-up")).toBe(true);
});

it("shows a waiver instead of claiming the quoted amount was paid", async () => {
  const f = await fixture();
  const order = await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    admin: { payment: "waived", overbook: false, reason: "Scholarship" },
  });
  const job = await f.t.run((ctx) =>
    ctx.db
      .query("registrationJobs")
      .withIndex("by_key", (q) => q.eq("key", `receipt:${order.orderId}`))
      .unique()
  );
  if (!job) {
    throw new Error("Missing receipt");
  }
  const message = await f.t.mutation(internal.registrationMail.claim, {
    id: job._id,
  });
  expect(message?.category).toBe("Payment waived");
  expect(message?.details.find((d) => d.label === "Total paid")?.value).toBe(
    "$0.00"
  );
});

const HALF_COUPON = /^HALF −\$/u;

const purchaserJobs = (
  f: Awaited<ReturnType<typeof fixture>>,
  orderId: string
) =>
  f.t.run(async (ctx) =>
    (await ctx.db.query("registrationJobs").collect())
      .filter(
        (job) =>
          job.key === `receipt:${orderId}` ||
          job.key === `order-confirmation:${orderId}`
      )
      .map((job) => job.key.split(":")[0])
  );

const insertCoupon = (
  f: Awaited<ReturnType<typeof fixture>>,
  code: string,
  amount: number
) =>
  f.t.run((ctx) =>
    ctx.db.insert("registrationCoupons", {
      code,
      type: "percent",
      amount,
      materialIds: [],
      allMaterials: true,
      courseIds: [],
      expires: Date.now() + 86_400_000,
      limit: 5,
      reserved: 0,
      consumed: 0,
      disabled: false,
    })
  );

it("sends a $0 order's purchaser an order confirmation instead of a receipt", async () => {
  const f = await fixture();
  await insertCoupon(f, "FREE", 100);
  const order = await f.t.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    coupon: "FREE",
  });
  expect(order).toMatchObject({ status: "settled", total: 0 });
  expect(await purchaserJobs(f, order.orderId)).toEqual(["order-confirmation"]);
  const job = await f.t.run((ctx) =>
    ctx.db
      .query("registrationJobs")
      .withIndex("by_key", (q) =>
        q.eq("key", `order-confirmation:${order.orderId}`)
      )
      .unique()
  );
  if (!job) {
    throw new Error("Missing order confirmation");
  }
  expect(job).toMatchObject({
    recipient: "buyer@example.test",
    subject: "Registration confirmed: Test class",
  });
  const message = await f.t.mutation(internal.registrationMail.claim, {
    id: job._id,
  });
  expect(message?.category).toBe("Registration confirmed");
  expect(message?.body).toContain("No payment was needed.");
  expect(message?.details.map((d) => d.label)).not.toContain("Total paid");
  expect(message?.policy).toBeDefined();
});

it("sends no purchaser email for a $0 order when the purchaser attends", async () => {
  const f = await fixture();
  await insertCoupon(f, "FREE", 100);
  const order = await f.t.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session, "Buyer@example.test"),
    coupon: "FREE",
  });
  expect(order).toMatchObject({ status: "settled", total: 0 });
  expect(await purchaserJobs(f, order.orderId)).toEqual([]);
  const confirmations = await f.t.run(async (ctx) =>
    (await ctx.db.query("registrationJobs").collect()).filter((job) =>
      job.key.startsWith("confirmation:")
    )
  );
  expect(confirmations.map((job) => job.recipient)).toEqual([
    "buyer@example.test",
  ]);
});

it("itemizes a paid receipt with the coupon, card, date, reference, seller and Stripe link", async () => {
  const f = await fixture();
  await insertCoupon(f, "HALF", 50);
  const order = await f.t.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    coupon: "HALF",
  });
  expect(order.total).toBeGreaterThan(0);
  await f.t.mutation(internal.registrationPayments.attachCheckout, {
    orderId: order.orderId,
    session: "cs_receipt",
    secret: "cs_local_secret",
  });
  await f.t.mutation(internal.registrationPayments.paymentEvent, {
    eventId: "evt_receipt",
    orderId: order.orderId,
    session: "cs_receipt",
    amount: order.total + 450,
    tax: 450,
    currency: "usd",
    paid: true,
    live: false,
    type: "checkout.session.completed",
    paymentIntent: "pi_receipt",
    paidAt: Date.parse("2026-12-14T20:00:00Z"),
    paymentReceipt: {
      method: "Visa •••• 4242",
      url: "https://pay.stripe.com/receipts/r1",
    },
  });
  expect(await purchaserJobs(f, order.orderId)).toEqual(["receipt"]);
  const job = await f.t.run((ctx) =>
    ctx.db
      .query("registrationJobs")
      .withIndex("by_key", (q) => q.eq("key", `receipt:${order.orderId}`))
      .unique()
  );
  if (!job) {
    throw new Error("Missing receipt");
  }
  const message = await f.t.mutation(internal.registrationMail.claim, {
    id: job._id,
  });
  const detail = (label: string) =>
    message?.details.find((d) => d.label === label)?.value;
  expect(message?.category).toBe("Payment receipt");
  expect(detail("Items")).toBeTruthy();
  expect(detail("Coupon")).toMatch(HALF_COUPON);
  expect(detail("Sales tax")).toBe("$4.50");
  expect(detail("Total paid")).toBe(formatMoney(order.total + 450));
  expect(detail("Payment method")).toBe("Visa •••• 4242");
  expect(detail("Paid on")).toBe("December 14, 2026");
  expect(detail("Order reference")).toBe(orderReference(order.orderId));
  expect(detail("Sold by")).toContain("Taylored Instruction LLC");
  expect(detail("Sold by")).toContain("Vancouver, WA");
  expect(message?.secondary).toEqual({
    lead: "Stripe also keeps a copy of this payment.",
    label: "View your Stripe receipt",
    url: "https://pay.stripe.com/receipts/r1",
  });
});

it("keeps material grants idempotent beyond the first fifty historical rows", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } })
  );
  await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
  await f.t.run(async (ctx) => {
    const enrolled = await ctx.db.query("registrationSeats").first();
    if (!enrolled) {
      throw new Error("Missing attendee");
    }
    const oldMaterial = await ctx.db.insert("registrationMaterials", {
      title: "Old",
      kind: "link",
      version: 1,
      archived: true,
    });
    await Promise.all(
      Array.from({ length: 51 }, (_, i) =>
        ctx.db.insert("registrationEntitlements", {
          seatId: enrolled._id,
          materialId: oldMaterial,
          attachmentId: `old-${i}`,
          title: "Old",
          version: 1,
          kind: "link",
          state: "ready",
          paidAt: Date.now(),
        })
      )
    );
    await ctx.db.insert("registrationEntitlements", {
      seatId: enrolled._id,
      materialId: f.material,
      attachmentId: "current",
      title: "Current",
      version: 1,
      kind: "keycode",
      state: "pending",
      paidAt: Date.now(),
    });
    const { grantMaterial } = await import("../../convex/registrationHelpers");
    await grantMaterial(ctx, enrolled, {
      id: "current",
      materialId: f.material,
      title: "Current",
      policy: "included",
      cents: 0,
    });
    expect(
      await ctx.db.query("registrationEntitlements").collect()
    ).toHaveLength(52);
  });
});

it("pages organizations without losing records after the first page", async () => {
  const f = await fixture();
  await f.t.run(async (ctx) => {
    await Promise.all(
      Array.from({ length: 55 }, (_, i) =>
        ctx.db.insert("registrationOrganizations", {
          name: `Org ${i}`,
          address: "",
          phone: "",
          notes: "",
          contactName: "Contact",
          contactEmail: "contact@example.test",
          archived: false,
        })
      )
    );
  });
  const first = await f.adminClient.query(
    api.registrationGroups.organizations,
    { paginationOpts: { numItems: 50, cursor: null } }
  );
  const second = await f.adminClient.query(
    api.registrationGroups.organizations,
    { paginationOpts: { numItems: 50, cursor: first.continueCursor } }
  );
  expect(first.page).toHaveLength(50);
  expect(second.page).toHaveLength(5);
});

it("completes only the billing fields an organization leaves blank", async () => {
  const f = await fixture();
  const id = await f.t.run((ctx) =>
    ctx.db.insert("registrationOrganizations", {
      name: "Harbor Pediatrics",
      address: "",
      phone: "",
      notes: "",
      contactName: "",
      contactEmail: "billing@harbor.test",
      city: "Seattle",
      archived: false,
    })
  );
  const billing = {
    id,
    contactEmail: "other@harbor.test",
    address: "1 Harbor Way",
    city: "Tacoma",
    state: "WA",
    postalCode: "98101",
  };
  await expect(
    f.outsiderClient.mutation(
      api.registrationGroups.completeOrganizationBilling,
      billing
    )
  ).rejects.toThrow();
  const saved = await f.adminClient.mutation(
    api.registrationGroups.completeOrganizationBilling,
    billing
  );
  expect(saved.toSorted()).toEqual(["address", "postalCode", "state"]);
  expect(await f.t.run((ctx) => ctx.db.get(id))).toMatchObject({
    contactEmail: "billing@harbor.test",
    address: "1 Harbor Way",
    city: "Seattle",
    state: "WA",
    postalCode: "98101",
  });
});

it("uses current grades after more than two hundred historical versions", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } })
  );
  await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
  const enrolled = await f.t.run((ctx) =>
    ctx.db.query("registrationSeats").first()
  );
  if (!enrolled) {
    throw new Error("Missing attendee");
  }
  await f.t.run(async (ctx) => {
    await ctx.db.patch(enrolled._id, {
      outcomeDefinitions: [
        {
          id: "exam",
          title: "Exam",
          type: "percentage",
          required: true,
          minimum: 80,
          options: [],
          version: 202,
        },
      ],
    });
    await Promise.all(
      Array.from({ length: 201 }, (_, i) =>
        ctx.db.insert("registrationOutcomes", {
          seatId: enrolled._id,
          fieldId: "exam",
          version: i + 1,
          value: 10,
          actor: f.admin,
          at: Date.now(),
        })
      )
    );
  });
  await f.adminClient.mutation(api.registrationOperations.recordOutcome, {
    seatId: enrolled._id,
    fieldId: "exam",
    value: 85,
  });
  await f.adminClient.mutation(api.registrationOperations.recordOutcome, {
    seatId: enrolled._id,
    fieldId: "exam",
    value: 90,
  });
  const state = await f.adminClient.query(
    api.registrationOperations.outcomeState,
    { seatId: enrolled._id }
  );
  expect(state.values).toHaveLength(1);
  expect(state.values[0]?.value).toBe(90);
  expect(state.completion).toBe("complete");
  expect(
    await f.t.run((ctx) => ctx.db.query("registrationOutcomes").collect())
  ).toHaveLength(202);
});

it("does not resend a step buried behind canceled reminder history", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, { settings: { ...config, tuition: 0 } })
  );
  await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
  await f.t.run(async (ctx) => {
    const enrolled = await ctx.db.query("registrationSeats").first();
    if (!enrolled) {
      throw new Error("Missing attendee");
    }
    await Promise.all(
      Array.from({ length: 210 }, (_, i) =>
        ctx.db.insert("registrationJobs", {
          key: `old:${i}`,
          kind: "email",
          recipient: enrolled.email,
          subject: "Old",
          body: "Old",
          due: Date.now(),
          state: "canceled",
          attempts: 0,
          seatId: enrolled._id,
          stepId: "reminder",
        })
      )
    );
    await ctx.db.insert("registrationJobs", {
      key: "sent-reminder",
      kind: "email",
      recipient: enrolled.email,
      subject: "Sent",
      body: "Sent",
      due: Date.now(),
      state: "sent",
      attempts: 1,
      seatId: enrolled._id,
      stepId: "reminder",
    });
    const { scheduleEmails } = await import("../../convex/registrationHelpers");
    await scheduleEmails(ctx, enrolled, await ctx.db.get(f.session), {
      ...config,
      emails: [
        {
          id: "reminder",
          anchor: "registration",
          offsetMinutes: 1,
          subject: "Do not resend",
          body: "Do not resend",
        },
      ],
    });
    expect(
      (await ctx.db.query("registrationJobs").collect()).some(
        (j) => j.subject === "Do not resend"
      )
    ).toBe(false);
  });
});

it("deducts refunded credit from transfer previews and collections", async () => {
  const f = await fixture();
  const order = await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    admin: { overbook: false, payment: "offline", reason: "Paid" },
  });
  const source = (
    await f.adminClient.query(api.registrationOperations.orderSeats, {
      orderId: order.orderId,
    })
  ).at(0);
  if (!source) {
    throw new Error("Missing seat");
  }
  const target = await f.t.run(async (ctx) => {
    await ctx.db.patch(order.orderId, { paymentIntent: "pi_partial" });
    const session = await ctx.db.get(f.session);
    if (!session) {
      throw new Error("Missing session");
    }
    const { _id, _creationTime, ...value } = session;
    return await ctx.db.insert("registrationSessions", {
      ...value,
      code: "partial-refund-target",
      reserved: 0,
      overrides: { tuition: 15_000 },
    });
  });
  const pendingRefund = await f.adminClient.mutation(
    api.registrationPayments.requestRefund,
    {
      orderId: order.orderId,
      cents: 4000,
      reason: "Partial refund",
      key: crypto.randomUUID(),
    }
  );
  expect(
    (
      await f.adminClient.query(api.registrationTransfers.preview, {
        seatId: source._id,
        sessionId: target,
      })
    ).blocked
  ).toContain("pending refunds");
  await f.t.mutation(internal.registrationPayments.refundFailure, {
    id: pendingRefund,
    error: "Rejected",
    terminal: true,
  });
  expect(
    (
      await f.adminClient.query(api.registrationTransfers.preview, {
        seatId: source._id,
        sessionId: target,
      })
    ).difference
  ).toBe(5000);
  const refund = await f.adminClient.mutation(
    api.registrationPayments.requestRefund,
    {
      orderId: order.orderId,
      cents: 4000,
      reason: "Partial refund",
      key: crypto.randomUUID(),
    }
  );
  await f.t.mutation(internal.registrationPayments.finishRefund, {
    id: refund,
    stripeId: "re_partial",
  });
  const preview = await f.adminClient.query(api.registrationTransfers.preview, {
    seatId: source._id,
    sessionId: target,
  });
  expect(preview.difference).toBe(9000);
  const result = await f.adminClient.mutation(
    api.registrationTransfers.transfer,
    {
      seatId: source._id,
      sessionId: target,
      choice: "collect",
      reason: "Transfer",
      requestKey: crypto.randomUUID(),
    }
  );
  expect(result.adjustment).toBe(9000);
  expect((await f.t.run((ctx) => ctx.db.get(source._id)))?.snapshot.total).toBe(
    10_000
  );
});

it("suppresses expired offer emails and skips already registered waitlist entries", async () => {
  const f = await fixture();
  await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    admin: { overbook: false, payment: "offline", reason: "Paid" },
  });
  const entry = await f.t.run((ctx) =>
    ctx.db.insert("registrationWaitlist", {
      sessionId: f.session,
      name: "Student",
      email: "student@example.test",
      state: "waiting",
    })
  );
  await f.t.mutation(internal.registrationWaitlist.advance, {
    sessionId: f.session,
  });
  expect((await f.t.run((ctx) => ctx.db.get(entry)))?.state).toBe("expired");
  expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(1);
  const job = await f.t.run((ctx) =>
    ctx.db.insert("registrationJobs", {
      key: `offer:${entry}`,
      kind: "email",
      recipient: "student@example.test",
      subject: "Opening",
      body: "Expired",
      due: Date.now(),
      state: "pending",
      attempts: 0,
      sessionId: f.session,
    })
  );
  expect(
    await f.t.mutation(internal.registrationMail.claim, { id: job })
  ).toBeNull();
});

it("queues cancellation notices for every unpaid attendee across page boundaries", async () => {
  const f = await fixture(60);
  await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    attendees: Array.from({ length: 60 }, (_, i) =>
      seat(`group-${i}@example.test`)
    ),
    admin: { overbook: false, payment: "unpaid", reason: "Invoice later" },
  });
  await f.t.run((ctx) => ctx.db.patch(f.session, { state: "canceled" }));
  await f.t.mutation(internal.registrationOperations.reschedule, {
    sessionId: f.session,
    notify: true,
    cursor: null,
  });
  const jobs = await f.t.run((ctx) =>
    ctx.db.query("registrationJobs").collect()
  );
  const notices = jobs.filter((job) => job.key.startsWith("schedule:"));
  expect(notices).toHaveLength(60);
  const notice = notices.at(-1);
  if (!notice) {
    throw new Error("Missing notice");
  }
  expect(
    await f.t.mutation(internal.registrationMail.claim, { id: notice._id })
  ).not.toBeNull();
});

it("honors payment completed before cutoff when its signed event arrives afterward", async () => {
  const f = await fixture();
  const order = await f.t.mutation(
    api.registration.reserve,
    attempt(f.course, f.session)
  );
  await f.t.mutation(internal.registrationPayments.attachCheckout, {
    orderId: order.orderId,
    session: "cs_delayed",
    secret: "cs_local_secret",
  });
  const cutoff = Date.now() - 1000;
  await f.t.run((ctx) => ctx.db.patch(f.session, { firstStart: cutoff }));
  await f.t.mutation(internal.registrationPayments.paymentEvent, {
    orderId: order.orderId,
    session: "cs_delayed",
    eventId: "evt_delayed",
    amount: 10_000,
    currency: "usd",
    paid: true,
    live: false,
    type: "checkout.session.completed",
    paymentIntent: "pi_delayed",
    paidAt: cutoff - 1000,
  });
  expect((await f.t.run((ctx) => ctx.db.get(order.orderId)))?.status).toBe(
    "settled"
  );
  expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(1);
});

it("does not send newly added overdue registration emails to historical customers", async () => {
  const f = await fixture();
  const order = await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    admin: { overbook: false, payment: "offline", reason: "Paid" },
  });
  await f.t.run(async (ctx) => {
    const attendee = await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", order.orderId))
      .first();
    if (!attendee) {
      throw new Error("Missing attendee");
    }
    const { scheduleEmails } = await import("../../convex/registrationHelpers");
    const settings = {
      ...config,
      emails: [
        {
          id: "new-step",
          anchor: "registration" as const,
          offsetMinutes: 0,
          subject: "New step",
          body: "Hello",
        },
      ],
    };
    const historical = { ...attendee, settledAt: Date.now() - 86_400_000 };
    await scheduleEmails(ctx, historical, null, settings);
    expect(
      (await ctx.db.query("registrationJobs").collect()).filter(
        (j) => j.stepId === "new-step"
      )
    ).toHaveLength(0);
    await scheduleEmails(ctx, historical, null, settings, true);
    expect(
      (await ctx.db.query("registrationJobs").collect()).filter(
        (j) => j.stepId === "new-step"
      )
    ).toHaveLength(1);
  });
});

it.each([false, true])(
  "preserves historical grading definitions (self-paced: %s)",
  async (selfPaced) => {
    const f = await fixture();
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { overbook: false, payment: "offline", reason: "Paid" },
    });
    await f.t.run(async (ctx) => {
      await ctx.db.patch(f.session, {
        firstStart: Date.now() - 86_400_000,
        lastEnd: Date.now() - 1000,
      });
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          outcomes: [
            {
              id: "new-exam",
              title: "New exam",
              type: "percentage",
              minimum: 80,
              required: true,
              options: [],
              version: 2,
            },
          ],
        },
      });
    });
    if (selfPaced) {
      await f.t.run(async (ctx) => {
        const enrolled = await ctx.db
          .query("registrationSeats")
          .withIndex("by_orderId", (q) => q.eq("orderId", order.orderId))
          .first();
        if (!enrolled) {
          throw new Error("Missing seat");
        }
        await ctx.db.patch(enrolled._id, { sessionId: undefined });
        await ctx.db.patch(f.course, { delivery: "self-paced" });
      });
    }
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    const attendee = (
      await f.adminClient.query(api.registrationOperations.orderSeats, {
        orderId: order.orderId,
      })
    ).at(0);
    expect(attendee?.outcomeDefinitions).toEqual([]);
  }
);

it("drains more than fifty invalid offers after enrollment closes", async () => {
  const f = await fixture(100);
  await f.t.run(async (ctx) => {
    await ctx.db.patch(f.course, { enrollmentOpen: false });
    await ctx.db.patch(f.session, { reserved: 100 });
    await Promise.all(
      Array.from({ length: 100 }, (_, i) =>
        ctx.db.insert("registrationWaitlist", {
          sessionId: f.session,
          name: "Waiting",
          email: `waiting-${i}@example.test`,
          state: "offered",
          expires: Date.now() + 86_400_000,
        })
      )
    );
  });
  await f.t.mutation(internal.registrationWaitlist.advance, {
    sessionId: f.session,
  });
  expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(50);
  expect(
    (
      await f.t.run((ctx) =>
        ctx.db.system.query("_scheduled_functions").collect()
      )
    ).some((job) => job.name.includes("registrationWaitlist"))
  ).toBe(true);
  await f.t.mutation(internal.registrationWaitlist.advance, {
    sessionId: f.session,
  });
  expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(0);
});

it.each(["registration", "first", "last"] as const)(
  "preserves overdue unsent %s steps during session edits",
  async (anchor) => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, {
        settings: {
          ...config,
          emails: [
            {
              id: "immediate",
              anchor,
              offsetMinutes: 0,
              subject: "Immediate",
              body: "Welcome",
            },
          ],
        },
      })
    );
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { overbook: false, payment: "offline", reason: "Paid" },
    });
    await f.t.run(async (ctx) => {
      const attendee = await ctx.db
        .query("registrationSeats")
        .withIndex("by_orderId", (q) => q.eq("orderId", order.orderId))
        .first();
      if (!attendee) {
        throw new Error("Missing attendee");
      }
      await ctx.db.patch(attendee._id, { settledAt: Date.now() - 60_000 });
      await ctx.db.patch(f.session, {
        revision: 2,
        firstStart: Date.now() - 120_000,
        lastEnd: Date.now() - 60_000,
      });
    });
    await f.t.mutation(internal.registrationOperations.reschedule, {
      sessionId: f.session,
      cursor: null,
      notify: false,
    });
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(
      jobs.filter(
        (job) => job.stepId === "immediate" && job.state === "pending"
      )
    ).toHaveLength(1);
    expect(
      jobs.find((job) => job.stepId === "immediate" && job.state === "pending")
        ?.scheduleRevision
    ).toBe(2);
  }
);

describe("Emailed payment requests", () => {
  it("queues one request without billing information or starting checkout, then starts once using the secure link", async () => {
    vi.stubEnv("SITE_URL", "https://training.example.test");
    const f = await fixture();
    const input = attempt(f.course, f.session);
    const result = await f.adminClient.mutation(api.registration.reserve, {
      ...input,
      admin: { overbook: false, reason: "Staff enrollment", payment: "unpaid" },
    });
    const args = { orderId: result.orderId, requestId: crypto.randomUUID() };
    await expect(
      f.t.mutation(api.registrationPayments.requestPayment, args)
    ).rejects.toThrow();
    const url = await f.adminClient.mutation(
      api.registrationPayments.requestPayment,
      args
    );
    expect(new URL(url).searchParams.get("key")).toBe(input.requestKey);
    await f.adminClient.mutation(api.registrationPayments.requestPayment, args);
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(
      jobs.filter((j) => j.key.startsWith("payment-request:"))
    ).toHaveLength(1);
    const job = jobs.find((j) => j.key.startsWith("payment-request:"));
    expect(job?.recipient).toBe(input.purchaser);
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(result.orderId))?.status)
    ).toBe("unpaid");
    if (!job) {
      throw new Error("Missing payment request");
    }
    const mail = await f.t.mutation(internal.registrationMail.claim, {
      id: job._id,
    });
    expect(mail?.category).toBe("Payment requested");
    expect(mail?.body).toContain("billing address");
    expect(mail?.body).not.toContain("Total paid");
    await expect(
      f.t.mutation(api.registrationPayments.beginRequestedPayment, {
        orderId: result.orderId,
        requestKey: "wrong",
      })
    ).rejects.toThrow("not found");
    const payment = {
      orderId: result.orderId,
      requestKey: input.requestKey,
      cancellationPolicy: agreement,
    };
    await f.t.mutation(api.registrationPayments.beginRequestedPayment, payment);
    const first = await f.t.run((ctx) => ctx.db.get(result.orderId));
    await f.t.mutation(api.registrationPayments.beginRequestedPayment, payment);
    const second = await f.t.run((ctx) => ctx.db.get(result.orderId));
    expect(second?.status).toBe("hold");
    expect(second?.expires).toBe(first?.expires);
    expect(
      await f.t.run(async (ctx) => (await ctx.db.get(f.session))?.reserved)
    ).toBe(1);
  });
  it("suppresses queued requests after payment and rejects paid links", async () => {
    vi.stubEnv("SITE_URL", "https://training.example.test");
    const f = await fixture();
    const input = attempt(f.course, f.session);
    const result = await f.adminClient.mutation(api.registration.reserve, {
      ...input,
      admin: { overbook: false, reason: "Staff enrollment", payment: "unpaid" },
    });
    await f.adminClient.mutation(api.registrationPayments.requestPayment, {
      orderId: result.orderId,
      requestId: crypto.randomUUID(),
    });
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: result.orderId,
      source: "offline",
      reason: "Paid by check",
    });
    const job = await f.t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").collect()).find((j) =>
        j.key.startsWith("payment-request:")
      )
    );
    if (!job) {
      throw new Error("Missing payment request");
    }
    expect(
      await f.t.mutation(internal.registrationMail.claim, { id: job._id })
    ).toBeNull();
    await expect(
      f.t.mutation(api.registrationPayments.beginRequestedPayment, {
        orderId: result.orderId,
        requestKey: input.requestKey,
      })
    ).rejects.toThrow("already paid");
  });
});

it("rejects a transfer when a newer waitlist entry has an active offer", async () => {
  const f = await fixture();
  const order = await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    admin: { overbook: false, payment: "offline", reason: "Paid" },
  });
  const source = (
    await f.adminClient.query(api.registrationOperations.orderSeats, {
      orderId: order.orderId,
    })
  ).at(0);
  if (!source) {
    throw new Error("Missing seat");
  }
  const target = await f.t.run(async (ctx) => {
    const session = await ctx.db.get(f.session);
    if (!session) {
      throw new Error("Missing session");
    }
    const { _id, _creationTime, ...value } = session;
    const id = await ctx.db.insert("registrationSessions", {
      ...value,
      code: "newer-offer",
      reserved: 1,
    });
    await ctx.db.insert("registrationWaitlist", {
      sessionId: id,
      name: source.name,
      email: source.email,
      state: "expired",
    });
    await ctx.db.insert("registrationWaitlist", {
      sessionId: id,
      name: source.name,
      email: source.email,
      state: "offered",
      expires: Date.now() + 60_000,
    });
    return id;
  });
  await expect(
    f.adminClient.mutation(api.registrationTransfers.transfer, {
      seatId: source._id,
      sessionId: target,
      choice: "keep",
      reason: "Move",
      requestKey: crypto.randomUUID(),
    })
  ).rejects.toThrow("waitlist offer");
  expect((await f.t.run((ctx) => ctx.db.get(target)))?.reserved).toBe(1);
});

describe("Session files", () => {
  it("stores staff uploads per session and removes them from storage", async () => {
    const f = await fixture();
    const storageId = await f.t.run((ctx) =>
      ctx.storage.store(new Blob(["sign-in sheet"], { type: "text/plain" }))
    );
    await expect(
      f.t.mutation(api.registrationOperations.attachFile, {
        sessionId: f.session,
        storageId,
        name: "sign-in.txt",
        type: "text/plain",
        size: 13,
      })
    ).rejects.toThrow("sign-in required");
    const id = await f.adminClient.mutation(
      api.registrationOperations.attachFile,
      {
        sessionId: f.session,
        storageId,
        name: "  sign-in.txt ",
        type: "text/plain",
        size: 13,
      }
    );
    const listed = (
      await f.adminClient.query(api.registrationOperations.sessionFiles, {
        sessionId: f.session,
        paginationOpts: { numItems: 10, cursor: null },
      })
    ).page;
    expect(listed).toHaveLength(1);
    expect(listed[0]?.name).toBe("sign-in.txt");
    expect(listed[0]?.uploadedBy).toBe(ADMIN_EMAILS[0]);
    expect(listed[0]?.url).toBeTruthy();
    await f.adminClient.mutation(api.registrationOperations.removeFile, { id });
    expect(
      (
        await f.adminClient.query(api.registrationOperations.sessionFiles, {
          sessionId: f.session,
          paginationOpts: { numItems: 10, cursor: null },
        })
      ).page
    ).toHaveLength(0);
    expect(await f.t.run((ctx) => ctx.storage.getUrl(storageId))).toBeNull();
  });

  it("rejects oversized uploads before issuing an upload URL", async () => {
    const f = await fixture();
    await expect(
      f.adminClient.mutation(api.registrationOperations.fileUploadUrl, {
        sessionId: f.session,
        name: "huge.bin",
        size: 26 * 1024 * 1024,
      })
    ).rejects.toThrow("25 MB");
    await expect(
      f.adminClient.mutation(api.registrationOperations.fileUploadUrl, {
        sessionId: f.session,
        name: "   ",
        size: 10,
      })
    ).rejects.toThrow("name");
  });
});

it("keeps physical materials pending until authorized handoff and snapshots instructions", async () => {
  const f = await fixture();
  const materialId = await f.adminClient.mutation(
    api.registrationOperations.saveMaterial,
    {
      title: "Pocket mask",
      kind: "physical",
      archived: false,
      instructions: "Collect at class.",
    }
  );
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, {
      settings: {
        ...config,
        tuition: 0,
        materials: [
          {
            id: "mask",
            materialId,
            title: "Pocket mask",
            policy: "included",
            cents: 0,
          },
        ],
      },
    })
  );
  await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
  const entitlement = await f.t.run((ctx) =>
    ctx.db.query("registrationEntitlements").first()
  );
  if (!entitlement) {
    throw new Error("Missing physical entitlement");
  }
  expect(entitlement.state).toBe("pending");
  expect(entitlement.url).toBeUndefined();
  expect(entitlement.instructions).toBe("Collect at class.");
  await expect(
    f.outsiderClient.mutation(api.registrationOperations.fulfillPhysical, {
      entitlementId: entitlement._id,
    })
  ).rejects.toThrow();
  await f.adminClient.mutation(api.registrationOperations.saveMaterial, {
    id: materialId,
    title: "Pocket mask",
    kind: "physical",
    archived: false,
    instructions: "New instructions.",
  });
  await f.adminClient.mutation(api.registrationOperations.fulfillPhysical, {
    entitlementId: entitlement._id,
  });
  await f.adminClient.mutation(api.registrationOperations.fulfillPhysical, {
    entitlementId: entitlement._id,
  });
  const after = await f.t.run((ctx) => ctx.db.get(entitlement._id));
  expect(after?.state).toBe("fulfilled");
  expect(after?.instructions).toBe("Collect at class.");
  await f.t.run((ctx) =>
    ctx.db.patch(entitlement.seatId, { state: "canceled" })
  );
  await expect(
    f.adminClient.mutation(api.registrationOperations.fulfillPhysical, {
      entitlementId: entitlement._id,
    })
  ).rejects.toThrow("active, paid");
});

describe("Per-session keycode banks", () => {
  async function perSessionFixture() {
    const f = await fixture(5);
    const other = await f.t.run(async (ctx) => {
      await ctx.db.patch(f.material, { perSession: true });
      await ctx.db.patch(f.course, {
        settings: {
          ...config,
          tuition: 0,
          materials: [
            {
              id: "agency",
              materialId: f.material,
              title: "Agency course link",
              policy: "included",
              cents: 0,
            },
          ],
        },
      });
      const original = await ctx.db.get(f.session);
      if (!original) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = original;
      return await ctx.db.insert("registrationSessions", {
        ...value,
        title: "Concurrent class",
        code: "concurrent-class",
      });
    });
    const load = (sessionId: typeof other, input: string) =>
      f.adminClient.mutation(api.registrationOperations.addStock, {
        materialId: f.material,
        sessionId,
        input,
        preview: false,
      });
    const urlFor = (address: string) =>
      f.t.run(async (ctx) => {
        const seats = await ctx.db
          .query("registrationSeats")
          .withIndex("by_email", (q) => q.eq("email", address))
          .collect();
        const active = seats.find((s) => s.state === "active");
        if (!active) {
          return null;
        }
        const entitlement = await ctx.db
          .query("registrationEntitlements")
          .withIndex("by_seatId", (q) => q.eq("seatId", active._id))
          .first();
        return entitlement?.url ?? null;
      });
    return { ...f, other, load, urlFor };
  }

  it("gives each student a link from their own session's bank only", async () => {
    const f = await perSessionFixture();
    await f.load(f.session, "https://agency.example.test/class-a/1");
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.other, "b@example.test")
    );
    expect(await f.urlFor("b@example.test")).toBeNull();
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session, "a@example.test")
    );
    expect(await f.urlFor("a@example.test")).toBe(
      "https://agency.example.test/class-a/1"
    );
    await f.load(f.other, "https://agency.example.test/class-b/1");
    await f.t.mutation(internal.registrationOperations.restock, {
      materialId: f.material,
      sessionId: f.other,
    });
    expect(await f.urlFor("b@example.test")).toBe(
      "https://agency.example.test/class-b/1"
    );
    const banks = await f.adminClient.query(
      api.registrationOperations.sessionCodeBanks,
      { sessionId: f.other }
    );
    expect(banks).toEqual([
      expect.objectContaining({
        materialId: f.material,
        attached: true,
        available: 0,
        assigned: 1,
        inUse: 1,
        waiting: 0,
      }),
    ]);
  });

  it("requires a session for per-session links and refuses one for a shared pool", async () => {
    const f = await perSessionFixture();
    await expect(
      f.adminClient.mutation(api.registrationOperations.addStock, {
        materialId: f.material,
        input: "https://agency.example.test/nowhere",
        preview: false,
      })
    ).rejects.toThrow("choose the session");
    const shared = await f.t.run((ctx) =>
      ctx.db.insert("registrationMaterials", {
        title: "Shared pool",
        kind: "keycode",
        version: 1,
        archived: false,
      })
    );
    await expect(
      f.adminClient.mutation(api.registrationOperations.addStock, {
        materialId: shared,
        sessionId: f.session,
        input: "https://codes.example.test/shared",
        preview: false,
      })
    ).rejects.toThrow("shared pool");
    await expect(
      f.adminClient.mutation(api.registrationOperations.saveMaterial, {
        id: f.material,
        title: "Online code",
        kind: "keycode",
        archived: false,
        perSession: false,
      })
    ).rejects.toThrow("can't be switched");
  });

  it("refuses to hand one session's link to a student in another session", async () => {
    const f = await perSessionFixture();
    await f.load(f.session, "https://agency.example.test/class-a/1");
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.other, "b@example.test")
    );
    const { code, entitlement } = await f.t.run(async (ctx) => ({
      code: await ctx.db.query("registrationCodes").first(),
      entitlement: await ctx.db.query("registrationEntitlements").first(),
    }));
    if (!(code && entitlement)) {
      throw new Error("Missing fixture rows");
    }
    await expect(
      f.adminClient.mutation(api.registrationOperations.manageCode, {
        codeId: code._id,
        entitlementId: entitlement._id,
        reason: "Manual",
      })
    ).rejects.toThrow("different session");
  });

  it("draws a new link from the target session when a student transfers", async () => {
    const f = await perSessionFixture();
    await f.load(f.session, "https://agency.example.test/class-a/1");
    await f.load(f.other, "https://agency.example.test/class-b/1");
    const order = await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session, "mover@example.test")
    );
    expect(await f.urlFor("mover@example.test")).toBe(
      "https://agency.example.test/class-a/1"
    );
    const source = (
      await f.adminClient.query(api.registrationOperations.orderSeats, {
        orderId: order.orderId,
      })
    ).at(0);
    if (!source) {
      throw new Error("Missing seat");
    }
    await f.adminClient.mutation(api.registrationTransfers.transfer, {
      seatId: source._id,
      sessionId: f.other,
      choice: "keep",
      reason: "Moved classes",
      requestKey: crypto.randomUUID(),
    });
    expect(await f.urlFor("mover@example.test")).toBe(
      "https://agency.example.test/class-b/1"
    );
    const [left] = await f.adminClient.query(
      api.registrationOperations.sessionCodeBanks,
      { sessionId: f.session }
    );
    // The mover keeps their old link, but it no longer fills a seat here.
    expect(left).toEqual(
      expect.objectContaining({ assigned: 1, inUse: 0, available: 0 })
    );
  });

  it("keeps a detached bank visible while its students are still owed links", async () => {
    const f = await perSessionFixture();
    await f.t.mutation(
      api.registration.reserve,
      attempt(f.course, f.session, "owed@example.test")
    );
    await f.t.run((ctx) =>
      ctx.db.patch(f.session, { overrides: { materials: [] } })
    );
    expect(
      await f.adminClient.query(api.registrationOperations.sessionCodeBanks, {
        sessionId: f.session,
      })
    ).toEqual([
      expect.objectContaining({
        materialId: f.material,
        attached: false,
        waiting: 1,
      }),
    ]);
    expect(
      await f.adminClient.query(api.registrationOperations.sessionCodeBanks, {
        sessionId: f.other,
      })
    ).toEqual([expect.objectContaining({ attached: true, waiting: 0 })]);
  });

  it("keeps per-session banks off self-paced templates", async () => {
    const f = await perSessionFixture();
    await expect(
      f.adminClient.mutation(api.registration.saveCourse, {
        slug: "self-paced-agency",
        title: "Self-paced",
        description: "",
        delivery: "self-paced",
        publication: "draft",
        enrollmentOpen: false,
        revision: 0,
        settings: {
          ...config,
          materials: [
            {
              id: "agency",
              materialId: f.material,
              title: "Agency course link",
              policy: "included",
              cents: 0,
            },
          ],
        },
      })
    ).rejects.toThrow("Self-paced");
  });
});

async function materialOrderFixture(payment: "unpaid" | "offline" = "offline") {
  const f = await fixture();
  const extra = await f.t.run(async (ctx) => {
    await ctx.db.patch(f.material, {
      kind: "link",
      url: "https://example.test/included",
    });
    await ctx.db.patch(f.course, {
      settings: {
        ...config,
        materials: [
          {
            id: "included",
            materialId: f.material,
            title: "Included guide",
            policy: "included",
            cents: 1500,
          },
        ],
      },
    });
    return await ctx.db.insert("registrationMaterials", {
      title: "Optional workbook",
      kind: "link",
      url: "https://example.test/extra",
      version: 1,
      archived: false,
      defaultPrice: 2500,
      taxCode: "txcd_99999999",
    });
  });
  const order = await f.adminClient.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    admin: { payment, overbook: false, reason: "Manual enrollment" },
  });
  const seats = await f.adminClient.query(
    api.registrationOperations.orderSeats,
    { orderId: order.orderId }
  );
  const enrolled = seats.at(0);
  if (!enrolled) {
    throw new Error("Expected enrolled attendee");
  }
  return { ...f, extra, order, enrolled };
}

describe("Staff material editing", () => {
  it("delivers $0 material balances without a receipt, whether auto-settled or waived", async () => {
    const f = await materialOrderFixture();
    await f.t.run((ctx) => ctx.db.patch(f.extra, { defaultPrice: 0 }));
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add included guide",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(saved.granted).toBe(true);
    const waivedFixture = await materialOrderFixture();
    const pending = await waivedFixture.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: waivedFixture.enrolled._id,
        materialIds: [waivedFixture.material, waivedFixture.extra],
        revision: 0,
        reason: "Balance created before auto-settle",
        requestKey: crypto.randomUUID(),
      }
    );
    const { balanceId } = pending;
    if (!balanceId) {
      throw new Error("Expected material balance");
    }
    await waivedFixture.t.run(async (ctx) => {
      const balance = await ctx.db.get(balanceId);
      if (!balance) {
        throw new Error("Expected material balance");
      }
      await ctx.db.patch(balanceId, {
        total: 0,
        seats: balance.seats.map((item) => ({
          ...item,
          total: 0,
          lines: item.lines.map((line) => ({ ...line, cents: 0 })),
        })),
      });
    });
    await waivedFixture.adminClient.mutation(
      api.registrationOperations.recordPayment,
      { orderId: balanceId, source: "waived", reason: "Included material" }
    );
    const delivered = await Promise.all(
      [
        { setup: f, settledId: saved.balanceId },
        { setup: waivedFixture, settledId: balanceId },
      ].map(async ({ setup, settledId }) => ({
        setup,
        settledId,
        jobs: await setup.t.run((ctx) =>
          ctx.db.query("registrationJobs").collect()
        ),
        materials: await setup.adminClient.query(
          api.registrationOperations.seatMaterials,
          { seatId: setup.enrolled._id }
        ),
      }))
    );
    for (const { setup, settledId, jobs, materials } of delivered) {
      expect(jobs.some((job) => job.key === `receipt:${settledId}`)).toBe(
        false
      );
      expect(
        jobs.some(
          (job) =>
            job.key.startsWith("material:") &&
            job.recipient === setup.enrolled.email
        )
      ).toBe(true);
      expect(
        materials.find((item) => item.materialId === setup.extra)
      ).toMatchObject({ state: "ready" });
    }
  });

  it("grants $0 additions on paid orders at once from the session keycode bank", async () => {
    const f = await materialOrderFixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.extra, {
        kind: "keycode",
        perSession: true,
        url: undefined,
        defaultPrice: 0,
      })
    );
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.extra,
      sessionId: f.session,
      input: "https://example.test/free-keycode",
      preview: false,
    });
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add included online content",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(saved.granted).toBe(true);
    if (!saved.balanceId) {
      throw new Error("Expected material balance");
    }
    const { balanceId } = saved;
    const balance = await f.t.run((ctx) => ctx.db.get(balanceId));
    expect(balance).toMatchObject({
      status: "settled",
      source: "staff-free",
      total: 0,
    });
    const materials = await f.adminClient.query(
      api.registrationOperations.seatMaterials,
      { seatId: f.enrolled._id }
    );
    expect(materials.find((item) => item.materialId === f.extra)).toMatchObject(
      {
        sessionId: f.session,
        url: "https://example.test/free-keycode",
        state: "ready",
      }
    );
    const stored = await f.t.run(async (ctx) => ({
      seat: await ctx.db.get(f.enrolled._id),
      unpaid: (await ctx.db.query("registrationOrders").collect()).filter(
        (order) => order.status === "unpaid"
      ),
      invoices: await ctx.db.query("registrationInvoices").collect(),
    }));
    expect(
      stored.seat?.snapshot.materials.some(
        (item) => item.materialId === f.extra
      )
    ).toBe(true);
    expect(stored.seat?.excludedMaterialIds ?? []).not.toContain(f.extra);
    expect(stored.unpaid).toHaveLength(0);
    expect(stored.invoices).toHaveLength(0);
    const selection = await f.adminClient.query(
      api.registrationMaterialOrders.selectionState,
      { seatId: f.enrolled._id }
    );
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      seatId: f.enrolled._id,
      materialIds: [f.extra],
      revision: selection.revision,
      reason: "Editable after auto-settle",
      requestKey: crypto.randomUUID(),
    });
  });

  it("routes $0 keycode additions to missing materials when the bank is empty", async () => {
    const f = await materialOrderFixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.extra, {
        kind: "keycode",
        perSession: true,
        url: undefined,
        defaultPrice: 0,
      })
    );
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add included online content",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(saved.granted).toBe(true);
    const missing = await f.adminClient.query(
      api.registrationOperations.missingMaterials,
      {
        materialId: f.extra,
        sessionId: f.session,
        paginationOpts: { numItems: 10, cursor: null },
      }
    );
    expect(missing.page).toHaveLength(1);
    expect(missing.page.at(0)).toMatchObject({
      seatId: f.enrolled._id,
      state: "pending",
    });
  });

  it("keeps priced additions on paid orders as an unpaid balance", async () => {
    const f = await materialOrderFixture();
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add workbook",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(saved.granted).toBe(false);
    if (!saved.balanceId) {
      throw new Error("Expected material balance");
    }
    const { balanceId } = saved;
    expect(await f.t.run((ctx) => ctx.db.get(balanceId))).toMatchObject({
      status: "unpaid",
      total: 2500,
    });
    expect(
      (
        await f.adminClient.query(api.registrationOperations.seatMaterials, {
          seatId: f.enrolled._id,
        })
      ).some((item) => item.materialId === f.extra)
    ).toBe(false);
  });

  it("fulfills paid additions from the attendee's session keycode bank", async () => {
    const f = await materialOrderFixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.extra, {
        kind: "keycode",
        perSession: true,
        url: undefined,
      })
    );
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.extra,
      sessionId: f.session,
      input: "https://example.test/session-keycode",
      preview: false,
    });
    const balance = (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add session prerequisite",
        requestKey: crypto.randomUUID(),
      })
    ).balanceId;
    if (!balance) {
      throw new Error("Expected material balance");
    }
    expect(
      (
        await f.adminClient.query(api.registrationOperations.seatMaterials, {
          seatId: f.enrolled._id,
        })
      ).some((item) => item.materialId === f.extra)
    ).toBe(false);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "offline",
      reason: "Paid for prerequisite",
    });
    const materials = await f.adminClient.query(
      api.registrationOperations.seatMaterials,
      { seatId: f.enrolled._id }
    );
    expect(materials.find((item) => item.materialId === f.extra)).toMatchObject(
      {
        sessionId: f.session,
        url: "https://example.test/session-keycode",
        state: "ready",
      }
    );
    const selfPaced = await f.t.run((ctx) =>
      ctx.db.insert("registrationCourses", {
        slug: "self-paced-material-test",
        title: "Self-paced course",
        description: "Test",
        delivery: "self-paced",
        publication: "published",
        settings: config,
        enrollmentOpen: true,
        revision: 1,
      })
    );
    await expect(
      f.adminClient.mutation(api.registration.reserve, {
        ...attempt(selfPaced, f.session, "self-paced@example.test"),
        sessionId: undefined,
        admin: {
          payment: "unpaid",
          reason: "No session bank",
          overbook: false,
          materialIds: [f.extra],
        },
      })
    ).rejects.toThrow("Session-specific keycodes require");
  });

  it("preserves staff exclusions and withholds pending additions through template propagation", async () => {
    const f = await materialOrderFixture();
    const balance = (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [f.extra],
        revision: 0,
        reason: "Replace guide",
        requestKey: crypto.randomUUID(),
      })
    ).balanceId;
    if (!balance) {
      throw new Error("Expected material balance");
    }
    await f.t.run(async (ctx) => {
      const course = await ctx.db.get(f.course);
      if (!course) {
        throw new Error("Expected course");
      }
      await ctx.db.patch(f.course, {
        settings: {
          ...course.settings,
          materials: [
            ...course.settings.materials,
            {
              id: "extra",
              materialId: f.extra,
              title: "New included workbook",
              policy: "included",
              cents: 2500,
            },
          ],
        },
      });
    });
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    expect(
      await f.adminClient.query(api.registrationOperations.seatMaterials, {
        seatId: f.enrolled._id,
      })
    ).toHaveLength(0);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "offline",
      reason: "Workbook paid",
    });
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    const materials = await f.adminClient.query(
      api.registrationOperations.seatMaterials,
      { seatId: f.enrolled._id }
    );
    expect(materials.map((item) => item.materialId)).toEqual([f.extra]);
    expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(1);
  });

  it("keeps a material omitted during manual enrollment excluded after course updates", async () => {
    const f = await materialOrderFixture("unpaid");
    const result = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session, "excluded@example.test"),
      admin: {
        payment: "offline",
        overbook: false,
        reason: "Owns guide",
        materialIds: [],
      },
    });
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    const enrolled = (
      await f.adminClient.query(api.registrationOperations.orderSeats, {
        orderId: result.orderId,
      })
    ).at(0);
    if (!enrolled) {
      throw new Error("Expected attendee");
    }
    expect(
      await f.adminClient.query(api.registrationOperations.seatMaterials, {
        seatId: enrolled._id,
      })
    ).toHaveLength(0);
    expect(enrolled.snapshot.materials).toHaveLength(0);
  });

  it("lets staff remove included materials and add catalog materials at authoritative prices during enrollment", async () => {
    const f = await materialOrderFixture("unpaid");
    const result = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session, "second@example.test"),
      admin: {
        payment: "unpaid",
        overbook: false,
        reason: "Already owns guide",
        materialIds: [f.extra],
      },
    });
    const order = await f.t.run((ctx) => ctx.db.get(result.orderId));
    expect(order?.total).toBe(12_500);
    expect(
      order?.seats.at(0)?.materials.map((item) => item.materialId)
    ).toEqual([f.extra]);
    expect(order?.seats.at(0)?.lines.at(1)?.taxCode).toBe("txcd_99999999");
    await expect(
      f.outsiderClient.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session, "outsider@example.test"),
        admin: {
          payment: "waived",
          overbook: true,
          reason: "Not authorized",
          materialIds: [],
        },
      })
    ).rejects.toThrow("Forbidden");
    await expect(
      f.t.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session, "public@example.test"),
        attendees: [{ ...seat("public@example.test"), waived: ["included"] }],
      })
    ).rejects.toThrow("Only required-waivable");
  });

  it("recalculates an unpaid order without sending mail, changing capacity, or granting materials", async () => {
    const f = await materialOrderFixture("unpaid");
    const result = (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [f.extra],
        revision: 0,
        reason: "Swap materials",
        requestKey: crypto.randomUUID(),
      })
    ).balanceId;
    expect(result).toBeNull();
    const saved = await f.t.run(async (ctx) => ({
      order: await ctx.db.get(f.order.orderId),
      seat: await ctx.db.get(f.enrolled._id),
      session: await ctx.db.get(f.session),
      entitlements: await ctx.db.query("registrationEntitlements").collect(),
      jobs: await ctx.db.query("registrationJobs").collect(),
    }));
    expect(saved.order?.total).toBe(12_500);
    expect(saved.seat?.snapshot.total).toBe(12_500);
    expect(saved.session?.reserved).toBe(1);
    expect(saved.entitlements).toHaveLength(0);
    expect(saved.jobs).toHaveLength(0);
    await expect(
      f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [],
        revision: 0,
        reason: "Stale edit",
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("order changed");
  });

  it("blocks edits covered by an invoice and permits them after voiding the draft", async () => {
    const f = await materialOrderFixture("unpaid");
    const invoice = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      {
        orderId: f.order.orderId,
        billToName: "Buyer",
        billToEmail: "buyer@example.test",
        billToAddress: "1 Main St",
        city: "Portland",
        state: "OR",
        postalCode: "97201",
        poNumber: "",
        notes: "",
        dueDays: 30,
      }
    );
    const args = {
      seatId: f.enrolled._id,
      materialIds: [],
      revision: 0,
      reason: "Owns materials",
      requestKey: crypto.randomUUID(),
    };
    await expect(
      f.adminClient.mutation(api.registrationMaterialOrders.edit, args)
    ).rejects.toThrow("Void the invoice");
    await f.adminClient.mutation(api.registrationGroups.voidInvoice, {
      id: invoice,
      reason: "Revise order",
    });
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, args);
    expect((await f.t.run((ctx) => ctx.db.get(f.order.orderId)))?.total).toBe(
      10_000
    );
  });

  it("saves paid additions as an unpaid balance and fulfills exactly once after invoice payment", async () => {
    vi.stubEnv("REGISTRATION_MODE", "test");
    const f = await materialOrderFixture();
    const args = {
      seatId: f.enrolled._id,
      materialIds: [f.material, f.extra],
      revision: 0,
      reason: "Add workbook",
      requestKey: crypto.randomUUID(),
    };
    const balance = (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, args)
    ).balanceId;
    if (!balance) {
      throw new Error("Expected material balance");
    }
    expect(
      (await f.adminClient.mutation(api.registrationMaterialOrders.edit, args))
        .balanceId
    ).toBe(balance);
    expect((await f.t.run((ctx) => ctx.db.get(balance)))?.total).toBe(2500);
    expect(
      await f.t.run((ctx) => ctx.db.query("registrationEntitlements").collect())
    ).toHaveLength(1);
    expect(
      await f.t.run((ctx) => ctx.db.query("registrationInvoices").collect())
    ).toHaveLength(0);
    await expect(
      f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        ...args,
        revision: 1,
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("pending material balance");
    const invoice = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      {
        orderId: balance,
        billToName: "Buyer",
        billToEmail: "buyer@example.test",
        billToAddress: "1 Main St",
        city: "Portland",
        state: "OR",
        postalCode: "97201",
        poNumber: "",
        notes: "Workbook",
        dueDays: 30,
      }
    );
    await f.t.mutation(internal.registrationGroups.attachStripeInvoice, {
      id: invoice,
      stripeInvoiceId: "in_materials",
      stripeCustomerId: "cus_test",
      hostedUrl: "https://invoice.stripe.com/test",
      tax: 200,
    });
    const event = {
      eventId: "evt_materials",
      stripeInvoiceId: "in_materials",
      amount: 2700,
      tax: 200,
      currency: "usd",
      paymentIntent: "pi_materials",
      live: false,
    };
    await f.t.mutation(internal.registrationGroups.invoicePaid, event);
    await f.t.mutation(internal.registrationGroups.invoicePaid, event);
    const saved = await f.t.run(async (ctx) => ({
      balance: await ctx.db.get(balance),
      order: await ctx.db.get(f.order.orderId),
      seat: await ctx.db.get(f.enrolled._id),
      session: await ctx.db.get(f.session),
      seats: await ctx.db.query("registrationSeats").collect(),
      entitlements: await ctx.db.query("registrationEntitlements").collect(),
    }));
    expect(saved.balance?.status).toBe("settled");
    expect(saved.balance?.paymentIntent).toBe("pi_materials");
    expect(saved.order?.total).toBe(11_500);
    expect(saved.seat?.snapshot.materials).toHaveLength(2);
    expect(saved.entitlements).toHaveLength(2);
    expect(saved.seats).toHaveLength(1);
    expect(saved.session?.reserved).toBe(1);
    const refund = await f.adminClient.mutation(
      api.registrationPayments.requestRefund,
      {
        orderId: balance,
        cents: 1000,
        reason: "Partial material refund",
        key: crypto.randomUUID(),
      }
    );
    await f.t.mutation(internal.registrationPayments.finishRefund, {
      id: refund,
      stripeId: "re_materials",
    });
    expect((await f.t.run((ctx) => ctx.db.get(balance)))?.refunded).toBe(1000);
    expect(
      (await f.t.run((ctx) => ctx.db.get(f.order.orderId)))?.refunded
    ).toBe(0);
  });

  it("removes access without issuing a refund or changing the original purchase and supports re-adding", async () => {
    const f = await materialOrderFixture();
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      seatId: f.enrolled._id,
      materialIds: [],
      revision: 0,
      reason: "Return guide",
      requestKey: crypto.randomUUID(),
    });
    const saved = await f.t.run(async (ctx) => ({
      order: await ctx.db.get(f.order.orderId),
      seat: await ctx.db.get(f.enrolled._id),
      entitlements: await ctx.db.query("registrationEntitlements").collect(),
      refunds: await ctx.db.query("registrationRefunds").collect(),
    }));
    expect(saved.order?.total).toBe(11_500);
    expect(saved.order?.seats.at(0)?.lines).toHaveLength(2);
    expect(saved.seat?.snapshot.materials).toHaveLength(0);
    expect(saved.entitlements.at(0)?.state).toBe("canceled");
    expect(saved.refunds).toHaveLength(0);
    const attendeeUser = await f.t.run((ctx) =>
      ctx.db.insert("users", {
        email: f.enrolled.email,
        emailVerificationTime: Date.now(),
      })
    );
    const entitlement = saved.entitlements.at(0);
    if (!entitlement) {
      throw new Error("Expected removed entitlement");
    }
    await expect(
      f.t
        .withIdentity({ subject: `${attendeeUser}|session` })
        .query(api.registrationPortal.materialUrl, { id: entitlement._id })
    ).rejects.toThrow("Material access denied");
    const canceledDelivery = await f.t.run((ctx) =>
      ctx.db
        .query("registrationJobs")
        .withIndex("by_key", (q) => q.eq("key", `material:${entitlement._id}`))
        .unique()
    );
    expect(canceledDelivery).toBeNull();
    const balance = (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [f.material],
        revision: 1,
        reason: "Restore guide",
        requestKey: crypto.randomUUID(),
      })
    ).balanceId;
    if (!balance) {
      throw new Error("Expected balance");
    }
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "waived",
      reason: "Replacement provided free",
    });
    const entitlements = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").collect()
    );
    expect(entitlements.filter((item) => item.state === "ready")).toHaveLength(
      1
    );
    expect(
      entitlements.filter((item) => item.state === "canceled")
    ).toHaveLength(1);
  });

  it("cancels a pending material balance without canceling the registration or freeing a seat", async () => {
    const f = await materialOrderFixture();
    const balance = (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add guide",
        requestKey: crypto.randomUUID(),
      })
    ).balanceId;
    if (!balance) {
      throw new Error("Expected balance");
    }
    await f.adminClient.mutation(
      api.registrationMaterialOrders.cancelAddition,
      { orderId: balance, reason: "No longer needed" }
    );
    expect((await f.t.run((ctx) => ctx.db.get(balance)))?.status).toBe(
      "expired"
    );
    expect((await f.t.run((ctx) => ctx.db.get(f.enrolled._id)))?.state).toBe(
      "active"
    );
    expect((await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved).toBe(1);
  });

  it("sends late material payments to reconciliation if the attendee was canceled", async () => {
    const f = await materialOrderFixture();
    const balance = (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add guide",
        requestKey: crypto.randomUUID(),
      })
    ).balanceId;
    if (!balance) {
      throw new Error("Expected balance");
    }
    await f.t.run((ctx) => ctx.db.patch(f.enrolled._id, { state: "canceled" }));
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "offline",
      reason: "Late payment",
    });
    expect((await f.t.run((ctx) => ctx.db.get(balance)))?.status).toBe(
      "exception"
    );
    expect(
      await f.t.run((ctx) => ctx.db.query("registrationEntitlements").collect())
    ).toHaveLength(1);
  });
});

describe("Silent staff material fixes and swap credit", () => {
  async function swapTo(
    f: Awaited<ReturnType<typeof materialOrderFixture>>,
    cents: number,
    notify?: boolean
  ) {
    await f.t.run((ctx) => ctx.db.patch(f.extra, { defaultPrice: cents }));
    return await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      seatId: f.enrolled._id,
      materialIds: [f.extra],
      revision: 0,
      reason: "Swap guide for workbook",
      requestKey: crypto.randomUUID(),
      ...(notify === undefined ? {} : { notify }),
    });
  }

  async function snapshot(f: Awaited<ReturnType<typeof materialOrderFixture>>) {
    return await f.t.run(async (ctx) => ({
      jobs: await ctx.db.query("registrationJobs").collect(),
      orders: await ctx.db.query("registrationOrders").collect(),
      entitlements: await ctx.db.query("registrationEntitlements").collect(),
      activity: await ctx.db.query("registrationActivity").collect(),
      refunds: await ctx.db.query("registrationRefunds").collect(),
    }));
  }

  it("settles an equal-price swap on a paid order without an unpaid balance", async () => {
    const f = await materialOrderFixture();
    const saved = await swapTo(f, 1500);
    expect(saved.granted).toBe(true);
    const state = await snapshot(f);
    const balance = state.orders.find((item) => item._id === saved.balanceId);
    expect(balance).toMatchObject({
      status: "settled",
      total: 0,
      source: "material-credit",
    });
    expect(balance?.seats.at(0)?.lines.at(0)).toMatchObject({
      cents: 1500,
      discount: 1500,
    });
    expect(
      state.orders.some(
        (item) => item.materialSeatId && item.status === "unpaid"
      )
    ).toBe(false);
    expect(
      state.jobs.some((job) => job.key === `receipt:${balance?._id}`)
    ).toBe(false);
    const ready = state.entitlements.filter((item) => item.state === "ready");
    expect(ready.map((item) => item.materialId)).toEqual([f.extra]);
    expect(
      state.jobs.some(
        (job) =>
          job.key.startsWith("material:") && job.recipient === f.enrolled.email
      )
    ).toBe(true);
  });

  it("bills only the positive difference and records unused credit without refunding", async () => {
    const higher = await materialOrderFixture();
    const owed = await swapTo(higher, 2500);
    expect(owed.granted).toBe(false);
    const balance = (await snapshot(higher)).orders.find(
      (item) => item._id === owed.balanceId
    );
    expect(balance).toMatchObject({ status: "unpaid", total: 1000 });

    const lower = await materialOrderFixture();
    const cheaper = await swapTo(lower, 500);
    expect(cheaper.granted).toBe(true);
    const state = await snapshot(lower);
    expect(
      state.orders.find((item) => item._id === cheaper.balanceId)
    ).toMatchObject({ status: "settled", total: 0 });
    expect(state.refunds).toHaveLength(0);
    const edited = state.activity.find(
      (item) => item.action === "materials-edited"
    );
    expect(JSON.parse(edited?.detail ?? "{}")).toMatchObject({
      credit: 500,
      unusedCredit: 1000,
    });
  });

  it("credits nothing for a material whose purchase was waived", async () => {
    const f = await materialOrderFixture("unpaid");
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: f.order.orderId,
      source: "waived",
      reason: "Comped seat",
    });
    const saved = await swapTo(f, 1500);
    expect(saved.granted).toBe(false);
    expect(
      (await snapshot(f)).orders.find((item) => item._id === saved.balanceId)
    ).toMatchObject({ status: "unpaid", total: 1500 });
  });

  it("carries swap credit through a second swap of the same attendee", async () => {
    const f = await materialOrderFixture();
    const first = await swapTo(f, 1500);
    expect(first.granted).toBe(true);
    const second = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: f.enrolled._id,
        materialIds: [f.material],
        revision: 2,
        reason: "Swap back",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(second.granted).toBe(true);
  });

  it("grants a silent swap without receipt, delivery, or portal emails", async () => {
    const f = await materialOrderFixture();
    const before = (await snapshot(f)).jobs.map((job) => job._id);
    const saved = await swapTo(f, 1500, false);
    expect(saved.granted).toBe(true);
    const state = await snapshot(f);
    expect(state.jobs.filter((job) => !before.includes(job._id))).toEqual([]);
    expect(
      state.entitlements.find((item) => item.materialId === f.extra)?.state
    ).toBe("ready");
    const materials = await f.adminClient.query(
      api.registrationOperations.seatMaterials,
      { seatId: f.enrolled._id }
    );
    expect(materials.some((item) => item.materialId === f.extra)).toBe(true);
    expect(
      JSON.parse(
        state.activity.find((item) => item.action === "materials-edited")
          ?.detail ?? "{}"
      )
    ).toMatchObject({ notify: false });
  });

  it("keeps silent keycode grants quiet for the student when stock is short", async () => {
    const f = await materialOrderFixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.extra, { kind: "keycode", url: undefined })
    );
    const before = (await snapshot(f)).jobs.map((job) => job._id);
    const saved = await swapTo(f, 1500, false);
    expect(saved.granted).toBe(true);
    const added = (await snapshot(f)).jobs.filter(
      (job) => !before.includes(job._id)
    );
    expect(added.map((job) => job.kind)).toEqual(["admin-shortage"]);
  });

  it("settles a priced balance silently with record payment notify=false", async () => {
    const f = await materialOrderFixture();
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: f.enrolled._id,
        materialIds: [f.material, f.extra],
        revision: 0,
        reason: "Add workbook",
        requestKey: crypto.randomUUID(),
        notify: false,
      }
    );
    if (!saved.balanceId) {
      throw new Error("Expected material balance");
    }
    const before = (await snapshot(f)).jobs.map((job) => job._id);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: saved.balanceId,
      source: "waived",
      reason: "Staff fix",
      notify: false,
    });
    const state = await snapshot(f);
    expect(state.jobs.filter((job) => !before.includes(job._id))).toEqual([]);
    expect(
      state.orders.find((item) => item._id === saved.balanceId)?.status
    ).toBe("settled");
    expect(
      state.entitlements.find((item) => item.materialId === f.extra)?.state
    ).toBe("ready");
    expect(
      state.activity.find((item) => item.action === "waived")?.detail
    ).toBe("Staff fix (emails suppressed)");
  });

  it("settles a registration silently, skipping receipt and confirmation but keeping access", async () => {
    const f = await materialOrderFixture("unpaid");
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: f.order.orderId,
      source: "offline",
      reason: "Paid by check",
      notify: false,
    });
    const state = await snapshot(f);
    expect(
      state.jobs.filter(
        (job) =>
          job.key === `receipt:${f.order.orderId}` ||
          job.key.startsWith("confirmation:") ||
          job.key.startsWith("material:") ||
          job.key.startsWith("shortage:")
      )
    ).toEqual([]);
    expect((await f.t.run((ctx) => ctx.db.get(f.enrolled._id)))?.state).toBe(
      "active"
    );
    expect(state.entitlements.map((item) => item.state)).toEqual(["ready"]);
  });

  it("still emails the receipt and confirmation by default", async () => {
    const f = await materialOrderFixture("unpaid");
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: f.order.orderId,
      source: "offline",
      reason: "Paid by check",
    });
    const keys = (await snapshot(f)).jobs.map((job) => job.key);
    expect(keys).toContain(`receipt:${f.order.orderId}`);
    expect(keys).toContain(`confirmation:${f.enrolled._id}`);
  });

  it("cancels a queued email with an activity record and refuses sent or in-flight mail", async () => {
    const f = await materialOrderFixture();
    const saved = await swapTo(f, 2500);
    if (!saved.balanceId) {
      throw new Error("Expected material balance");
    }
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: saved.balanceId,
      source: "waived",
      reason: "Staff fix",
    });
    const receipt = (await snapshot(f)).jobs.find(
      (job) => job.key === `receipt:${saved.balanceId}`
    );
    if (!receipt) {
      throw new Error("Expected queued receipt");
    }
    await expect(
      f.t.mutation(api.registrationOperations.cancelEmail, {
        id: receipt._id,
        reason: "Unauthenticated",
      })
    ).rejects.toThrow();
    await expect(
      f.adminClient.mutation(api.registrationOperations.cancelEmail, {
        id: receipt._id,
        reason: " ",
      })
    ).rejects.toThrow("Reason required");
    await f.adminClient.mutation(api.registrationOperations.cancelEmail, {
      id: receipt._id,
      reason: "Evan asked for no emails",
    });
    const state = await snapshot(f);
    expect(state.jobs.find((job) => job._id === receipt._id)?.state).toBe(
      "canceled"
    );
    const logged = state.activity.find(
      (item) => item.action === "email-canceled"
    );
    expect(logged?.entity).toBe(receipt._id);
    expect(JSON.parse(logged?.detail ?? "{}")).toMatchObject({
      key: `receipt:${saved.balanceId}`,
      reason: "Evan asked for no emails",
    });
    await (["sent", "sending", "canceled"] as const).reduce(
      async (previous, finished) => {
        await previous;
        await f.t.run((ctx) => ctx.db.patch(receipt._id, { state: finished }));
        await expect(
          f.adminClient.mutation(api.registrationOperations.cancelEmail, {
            id: receipt._id,
            reason: "Too late",
          })
        ).rejects.toThrow(`this email is ${finished}`);
      },
      Promise.resolve()
    );
  });

  it("keeps a staff-canceled reminder canceled through reschedules", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.course, {
        settings: {
          ...config,
          tuition: 0,
          emails: [
            {
              id: "reminder",
              anchor: "first",
              offsetMinutes: -60,
              subject: "Reminder",
              body: "Hello {{attendeeName}}",
            },
          ],
        },
      })
    );
    await f.t.mutation(api.registration.reserve, attempt(f.course, f.session));
    const reminder = await f.t.run((ctx) =>
      ctx.db
        .query("registrationJobs")
        .filter((q) => q.eq(q.field("stepId"), "reminder"))
        .first()
    );
    if (!reminder) {
      throw new Error("Expected scheduled reminder");
    }
    await f.adminClient.mutation(api.registrationOperations.cancelEmail, {
      id: reminder._id,
      reason: "Attendee asked for no reminders",
    });
    const reschedule = async (revision: number) => {
      await f.t.run(async (ctx) => {
        const session = await ctx.db.get(f.session);
        if (session) {
          await ctx.db.patch(f.session, {
            revision,
            firstStart: session.firstStart + 86_400_000,
          });
        }
      });
      await f.t.mutation(internal.registrationOperations.reschedule, {
        sessionId: f.session,
        notify: false,
        cursor: null,
      });
    };
    await reschedule(reminder.scheduleRevision ?? 0);
    await reschedule((reminder.scheduleRevision ?? 0) + 1);
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(
      jobs.filter((job) => job.stepId === "reminder" && job.state === "pending")
    ).toHaveLength(0);
  });

  it("credits a material carried through a same-price session transfer", async () => {
    const f = await materialOrderFixture();
    const target = await f.t.run(async (ctx) => {
      const source = await ctx.db.get(f.session);
      if (!source) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = source;
      return await ctx.db.insert("registrationSessions", {
        ...value,
        code: "same-price-target",
        reserved: 0,
      });
    });
    const moved = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: f.enrolled._id,
        sessionId: target,
        choice: "keep",
        reason: "Moved sessions",
        requestKey: crypto.randomUUID(),
      }
    );
    await f.t.run((ctx) => ctx.db.patch(f.extra, { defaultPrice: 1500 }));
    const order = await f.t.run((ctx) => ctx.db.get(moved.orderId));
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: moved.seatId,
        materialIds: [f.extra],
        revision: order?.materialRevision ?? 0,
        reason: "Swap after transfer",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(saved.granted).toBe(true);
  });

  it("credits nothing after a comped registration is transferred and its balance waived", async () => {
    const f = await materialOrderFixture("unpaid");
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: f.order.orderId,
      source: "waived",
      reason: "Comped seat",
    });
    const target = await f.t.run(async (ctx) => {
      const source = await ctx.db.get(f.session);
      if (!source) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = source;
      return await ctx.db.insert("registrationSessions", {
        ...value,
        code: "comped-target",
        reserved: 0,
      });
    });
    const moved = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: f.enrolled._id,
        sessionId: target,
        choice: "collect",
        reason: "Moved sessions",
        requestKey: crypto.randomUUID(),
      }
    );
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: moved.orderId,
      source: "waived",
      reason: "Still comped",
    });
    await f.t.run((ctx) => ctx.db.patch(f.extra, { defaultPrice: 1500 }));
    const order = await f.t.run((ctx) => ctx.db.get(moved.orderId));
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: moved.seatId,
        materialIds: [f.extra],
        revision: order?.materialRevision ?? 0,
        reason: "Swap after comped transfer",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(saved.granted).toBe(false);
    expect(
      (await f.t.run((ctx) => ctx.db.get(saved.balanceId ?? moved.orderId)))
        ?.total
    ).toBe(1500);
  });

  it("keeps material credit after a transfer when only tuition was refunded", async () => {
    const f = await materialOrderFixture();
    const target = await f.t.run(async (ctx) => {
      const source = await ctx.db.get(f.session);
      if (!source) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...value } = source;
      return await ctx.db.insert("registrationSessions", {
        ...value,
        code: "pricier-target",
        reserved: 0,
        overrides: { tuition: 20_000 },
      });
    });
    const moved = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: f.enrolled._id,
        sessionId: target,
        choice: "collect",
        reason: "Moved to a longer class",
        requestKey: crypto.randomUUID(),
      }
    );
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: moved.orderId,
      source: "offline",
      reason: "Paid the difference",
    });
    await f.t.run(async (ctx) => {
      const actor = await ctx.db.query("users").first();
      if (!actor) {
        throw new Error("Missing admin user");
      }
      await ctx.db.insert("registrationRefunds", {
        orderId: moved.orderId,
        key: crypto.randomUUID(),
        cents: 5000,
        reason: "Partial tuition refund",
        actor: actor._id,
        state: "succeeded",
        allocations: [
          { email: f.enrolled.email, lineId: "tuition", cents: 5000 },
        ],
      });
    });
    await f.t.run((ctx) => ctx.db.patch(f.extra, { defaultPrice: 1500 }));
    const order = await f.t.run((ctx) => ctx.db.get(moved.orderId));
    const saved = await f.adminClient.mutation(
      api.registrationMaterialOrders.edit,
      {
        seatId: moved.seatId,
        materialIds: [f.extra],
        revision: order?.materialRevision ?? 0,
        reason: "Swap after tuition refund",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(saved.granted).toBe(true);
  });
});

async function materialTarget(
  f: Awaited<ReturnType<typeof materialOrderFixture>>,
  tuition = 10_000
) {
  return await f.t.run(async (ctx) => {
    const session = await ctx.db.get(f.session);
    if (!session) {
      throw new Error("Missing session");
    }
    const { _id, _creationTime, ...value } = session;
    return await ctx.db.insert("registrationSessions", {
      ...value,
      code: crypto.randomUUID(),
      reserved: 0,
      overrides: { tuition },
    });
  });
}

async function materialAddition(
  f: Awaited<ReturnType<typeof materialOrderFixture>>
) {
  const balance = (
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      seatId: f.enrolled._id,
      materialIds: [f.material, f.extra],
      revision: 0,
      reason: "Add workbook",
      requestKey: crypto.randomUUID(),
    })
  ).balanceId;
  if (!balance) {
    throw new Error("Expected material balance");
  }
  return balance;
}

describe("Material review regressions", () => {
  it("rejects unpaid transfer edits without changing the remaining payment", async () => {
    const f = await materialOrderFixture();
    const target = await materialTarget(f, 15_000);
    const transferred = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: f.enrolled._id,
        sessionId: target,
        choice: "collect",
        reason: "Move class",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(transferred.adjustment).toBe(5000);
    await expect(
      f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: transferred.seatId,
        materialIds: [],
        revision: 0,
        reason: "Remove workbook",
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("Settle the transfer balance");
    expect(
      (await f.t.run((ctx) => ctx.db.get(transferred.orderId)))?.total
    ).toBe(5000);
  });

  it("counts paid additions in transfer credit, carries catalog additions, and deducts their refunds", async () => {
    const f = await materialOrderFixture();
    const balance = await materialAddition(f);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "offline",
      reason: "Paid workbook",
    });
    await f.t.run((ctx) =>
      ctx.db.patch(balance, { paymentIntent: "pi_workbook" })
    );
    const target = await materialTarget(f);
    const args = { seatId: f.enrolled._id, sessionId: target };
    expect(
      await f.adminClient.query(api.registrationTransfers.preview, args)
    ).toMatchObject({
      original: 14_000,
      destination: 14_000,
      difference: 0,
    });
    const refund = await f.adminClient.mutation(
      api.registrationPayments.requestRefund,
      {
        orderId: balance,
        cents: 1000,
        reason: "Partial refund",
        key: crypto.randomUUID(),
      }
    );
    expect(
      (await f.adminClient.query(api.registrationTransfers.preview, args))
        .blocked
    ).toContain("pending refunds");
    await f.t.mutation(internal.registrationPayments.finishRefund, {
      id: refund,
      stripeId: "re_workbook",
    });
    expect(
      await f.adminClient.query(api.registrationTransfers.preview, args)
    ).toMatchObject({ original: 13_000, difference: 1000 });
    const result = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        ...args,
        choice: "collect",
        reason: "Move",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(result.adjustment).toBe(1000);
    expect(
      (
        await f.t.run((ctx) => ctx.db.get(result.seatId))
      )?.snapshot.materials.map((item) => item.materialId)
    ).toContain(f.extra);
    expect((await f.t.run((ctx) => ctx.db.get(f.order.orderId)))?.total).toBe(
      11_500
    );
  });

  it("does not count waived additions as paid transfer credit", async () => {
    const f = await materialOrderFixture();
    const balance = await materialAddition(f);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "waived",
      reason: "Free workbook",
    });
    const target = await materialTarget(f);
    expect(
      await f.adminClient.query(api.registrationTransfers.preview, {
        seatId: f.enrolled._id,
        sessionId: target,
      })
    ).toMatchObject({
      original: 11_500,
      destination: 14_000,
      difference: 2500,
    });
  });

  it("can refund a paid material balance through a transfer chain", async () => {
    const f = await materialOrderFixture();
    const balance = await materialAddition(f);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "offline",
      reason: "Paid workbook",
    });
    await f.t.run((ctx) =>
      ctx.db.patch(balance, { paymentIntent: "pi_workbook" })
    );
    const first = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: f.enrolled._id,
        sessionId: await materialTarget(f),
        choice: "collect",
        reason: "Move",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(first.adjustment).toBe(0);
    const second = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: first.seatId,
        sessionId: await materialTarget(f, 7500),
        choice: "refund",
        reason: "Cheaper class",
        requestKey: crypto.randomUUID(),
      }
    );
    expect(second.adjustment).toBe(-2500);
    const refunds = await f.t.run((ctx) =>
      ctx.db.query("registrationRefunds").collect()
    );
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      orderId: balance,
      cents: 2500,
      state: "pending",
    });
  });

  it("preserves removed optional and included materials across transfers and propagation", async () => {
    const f = await materialOrderFixture();
    const balance = await materialAddition(f);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "offline",
      reason: "Paid workbook",
    });
    await f.t.run(async (ctx) => {
      const course = await ctx.db.get(f.course);
      const current = await ctx.db.get(f.enrolled._id);
      if (!(course && current)) {
        throw new Error("Missing fixture");
      }
      await ctx.db.patch(f.course, {
        settings: {
          ...course.settings,
          materials: [
            ...course.settings.materials,
            {
              id: "optional",
              materialId: f.extra,
              title: "Workbook",
              policy: "optional",
              cents: 2500,
            },
          ],
        },
      });
      await ctx.db.patch(current._id, {
        snapshot: {
          ...current.snapshot,
          attendee: { ...current.snapshot.attendee, selected: ["optional"] },
        },
      });
    });
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      seatId: f.enrolled._id,
      materialIds: [],
      revision: 2,
      reason: "Owns both",
      requestKey: crypto.randomUUID(),
    });
    const target = await materialTarget(f);
    expect(
      (
        await f.adminClient.query(api.registrationTransfers.preview, {
          seatId: f.enrolled._id,
          sessionId: target,
        })
      ).destination
    ).toBe(10_000);
    const moved = await f.adminClient.mutation(
      api.registrationTransfers.transfer,
      {
        seatId: f.enrolled._id,
        sessionId: target,
        choice: "keep",
        reason: "Move",
        requestKey: crypto.randomUUID(),
      }
    );
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    expect(
      (await f.t.run((ctx) => ctx.db.get(moved.seatId)))?.snapshot.materials
    ).toEqual([]);
    expect(
      await f.adminClient.query(api.registrationOperations.seatMaterials, {
        seatId: moved.seatId,
      })
    ).toEqual([]);
  });

  it("records invoice payment as an exception after session cancellation without assigning stock", async () => {
    vi.stubEnv("REGISTRATION_MODE", "test");
    const f = await materialOrderFixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.extra, {
        kind: "keycode",
        perSession: true,
        url: undefined,
      })
    );
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.extra,
      sessionId: f.session,
      input: "https://example.test/keycode",
      preview: false,
    });
    const balance = await materialAddition(f);
    const invoice = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      {
        orderId: balance,
        billToName: "Buyer",
        billToEmail: "buyer@example.test",
        billToAddress: "1 Main",
        city: "Portland",
        state: "OR",
        postalCode: "97201",
        poNumber: "",
        notes: "",
        dueDays: 30,
      }
    );
    await f.t.mutation(internal.registrationGroups.attachStripeInvoice, {
      id: invoice,
      stripeInvoiceId: "in_canceled_material",
      stripeCustomerId: "cus_test",
      tax: 0,
      hostedUrl: "https://invoice.stripe.com/test",
    });
    await f.adminClient.mutation(api.registrationOperations.cancelSession, {
      sessionId: f.session,
      reason: "Canceled class",
      notify: false,
    });
    const event = {
      eventId: "evt_canceled_material",
      stripeInvoiceId: "in_canceled_material",
      amount: 2500,
      tax: 0,
      currency: "usd",
      paymentIntent: "pi_canceled_material",
      live: false,
    };
    await f.t.mutation(internal.registrationGroups.invoicePaid, event);
    await f.t.mutation(internal.registrationGroups.invoicePaid, event);
    expect(await f.t.run((ctx) => ctx.db.get(balance))).toMatchObject({
      status: "exception",
      paymentIntent: "pi_canceled_material",
    });
    expect((await f.t.run((ctx) => ctx.db.get(invoice)))?.status).toBe("paid");
    expect(
      (await f.t.run((ctx) => ctx.db.query("registrationCodes").collect()))[0]
        ?.state
    ).toBe("available");
  });

  it("rejects stale edits after propagation adds a material", async () => {
    const f = await materialOrderFixture();
    const before = await f.adminClient.query(
      api.registrationMaterialOrders.selectionState,
      { seatId: f.enrolled._id }
    );
    await f.t.run(async (ctx) => {
      const course = await ctx.db.get(f.course);
      if (!course) {
        throw new Error("Missing course");
      }
      await ctx.db.patch(f.course, {
        settings: {
          ...course.settings,
          materials: [
            ...course.settings.materials,
            {
              id: "new",
              materialId: f.extra,
              title: "New workbook",
              policy: "included",
              cents: 2500,
            },
          ],
        },
      });
    });
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    const after = await f.adminClient.query(
      api.registrationMaterialOrders.selectionState,
      { seatId: f.enrolled._id }
    );
    expect(after.revision).toBe(before.revision + 1);
    await expect(
      f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        seatId: f.enrolled._id,
        materialIds: [],
        revision: before.revision,
        reason: "Outdated selection",
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("order changed");
    expect(after.materials.map((item) => item.materialId)).toContain(f.extra);
    await f.t.mutation(internal.registrationOperations.propagate, {
      courseId: f.course,
      cursor: null,
    });
    expect(
      (
        await f.adminClient.query(
          api.registrationMaterialOrders.selectionState,
          { seatId: f.enrolled._id }
        )
      ).revision
    ).toBe(after.revision);
  });

  it("links keycode emails and cancels old assignment jobs without entitlement IDs", async () => {
    const f = await materialOrderFixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.extra, { kind: "keycode", url: undefined })
    );
    await f.adminClient.mutation(api.registrationOperations.addStock, {
      materialId: f.extra,
      input: "https://example.test/ready-code",
      preview: false,
    });
    const balance = await materialAddition(f);
    await f.adminClient.mutation(api.registrationOperations.recordPayment, {
      orderId: balance,
      source: "offline",
      reason: "Paid",
    });
    const job = await f.t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").collect()).find((item) =>
        item.key.startsWith("assigned:")
      )
    );
    if (!job) {
      throw new Error("Missing assignment email");
    }
    expect(job.entitlementId).toBeDefined();
    await f.t.run((ctx) => ctx.db.patch(job._id, { entitlementId: undefined }));
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      seatId: f.enrolled._id,
      materialIds: [f.material],
      revision: 2,
      reason: "Remove keycode",
      requestKey: crypto.randomUUID(),
    });
    expect((await f.t.run((ctx) => ctx.db.get(job._id)))?.state).toBe(
      "canceled"
    );
    // Retry an older job that was queued before cancellation support existed.
    await f.t.run((ctx) => ctx.db.patch(job._id, { state: "pending" }));
    expect(
      await f.t.mutation(internal.registrationMail.claim, { id: job._id })
    ).toBeNull();
    expect((await f.t.run((ctx) => ctx.db.get(job._id)))?.state).toBe(
      "canceled"
    );
  });
});

it("shows linked material balances in MCP order details and rejects unauthorized material operations", async () => {
  const f = await materialOrderFixture();
  const balance = await materialAddition(f);
  const detail = await f.adminClient.query(api.mcp.orderDetail, {
    orderId: f.order.orderId,
  });
  expect(detail.materialBalances).toHaveLength(1);
  expect(detail.materialBalances[0]).toMatchObject({
    _id: balance,
    parentOrderId: f.order.orderId,
    materialSeatId: f.enrolled._id,
  });
  const child = await f.adminClient.query(api.mcp.orderDetail, {
    orderId: balance,
  });
  expect(child.order.parentOrderId).toBe(f.order.orderId);
  expect(child.seats).toEqual([]);
  await expect(
    f.outsiderClient.query(api.registrationMaterialOrders.selectionState, {
      seatId: f.enrolled._id,
    })
  ).rejects.toThrow("Forbidden");
  await expect(
    f.outsiderClient.query(api.registrationMaterialOrders.additions, {
      orderId: f.order.orderId,
    })
  ).rejects.toThrow("Forbidden");
  await expect(
    f.outsiderClient.mutation(api.registrationMaterialOrders.edit, {
      seatId: f.enrolled._id,
      materialIds: [],
      revision: 1,
      reason: "Unauthorized",
      requestKey: crypto.randomUUID(),
    })
  ).rejects.toThrow("Forbidden");
  await expect(
    f.outsiderClient.mutation(api.registrationMaterialOrders.cancelAddition, {
      orderId: balance,
      reason: "Unauthorized",
    })
  ).rejects.toThrow("Forbidden");
});

it("uses the destination's replacement when a same-course transfer reuses an attachment ID", async () => {
  const f = await materialOrderFixture();
  const target = await materialTarget(f);
  await f.t.run((ctx) =>
    ctx.db.patch(target, {
      overrides: {
        materials: [
          {
            id: "included",
            materialId: f.extra,
            title: "Replacement workbook",
            policy: "included",
            cents: 2500,
          },
        ],
      },
    })
  );
  expect(
    await f.adminClient.query(api.registrationTransfers.preview, {
      seatId: f.enrolled._id,
      sessionId: target,
    })
  ).toMatchObject({ original: 11_500, destination: 12_500, difference: 1000 });
  const moved = await f.adminClient.mutation(
    api.registrationTransfers.transfer,
    {
      seatId: f.enrolled._id,
      sessionId: target,
      choice: "collect",
      reason: "Use destination workbook",
      requestKey: crypto.randomUUID(),
    }
  );
  expect(moved.adjustment).toBe(1000);
  expect(
    (await f.t.run((ctx) => ctx.db.get(moved.seatId)))?.snapshot.materials
  ).toEqual([
    {
      id: "included",
      materialId: f.extra,
      title: "Replacement workbook",
      policy: "included",
      cents: 2500,
    },
  ]);
  await f.adminClient.mutation(api.registrationOperations.recordPayment, {
    orderId: moved.orderId,
    source: "offline",
    reason: "Paid difference",
  });
  const delivered = await f.adminClient.query(
    api.registrationOperations.seatMaterials,
    { seatId: moved.seatId }
  );
  expect(delivered.map((item) => item.materialId)).toEqual([f.extra]);
});

it.each(["unpaid", "offline"] as const)(
  "replays %s material edits without undoing later edits or duplicating side effects",
  async (payment) => {
    const f = await materialOrderFixture(payment);
    const args = {
      seatId: f.enrolled._id,
      materialIds: [],
      revision: 0,
      reason: "Remove included guide",
      requestKey: crypto.randomUUID(),
    };
    expect(
      (await f.adminClient.mutation(api.registrationMaterialOrders.edit, args))
        .balanceId
    ).toBeNull();
    expect(
      (await f.adminClient.mutation(api.registrationMaterialOrders.edit, args))
        .balanceId
    ).toBeNull();
    expect(
      (await f.t.run((ctx) => ctx.db.get(f.order.orderId)))?.materialRevision
    ).toBe(1);
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      ...args,
      materialIds: [f.extra],
      revision: 1,
      reason: "Add workbook",
      requestKey: crypto.randomUUID(),
    });
    const state = () =>
      f.t.run(async (ctx) => ({
        order: await ctx.db.get(f.order.orderId),
        seat: await ctx.db.get(f.enrolled._id),
        balances: await ctx.db.query("registrationOrders").collect(),
        jobs: await ctx.db.query("registrationJobs").collect(),
        activity: await ctx.db.query("registrationActivity").collect(),
        edits: await ctx.db.query("registrationMaterialEdits").collect(),
      }));
    const before = await state();
    expect(
      (await f.adminClient.mutation(api.registrationMaterialOrders.edit, args))
        .balanceId
    ).toBeNull();
    expect(await state()).toEqual(before);
    await expect(
      f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        ...args,
        materialIds: [f.material],
      })
    ).rejects.toThrow("Operation key already used for a different edit");
    await expect(
      f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        ...args,
        requestKey: crypto.randomUUID(),
      })
    ).rejects.toThrow("order changed");
    expect(await state()).toEqual(before);
  }
);

it("replays a paid addition after settlement and rejects changing its operation input", async () => {
  const f = await materialOrderFixture();
  const args = {
    seatId: f.enrolled._id,
    materialIds: [f.material, f.extra],
    revision: 0,
    reason: "Add workbook",
    requestKey: crypto.randomUUID(),
  };
  const balance = (
    await f.adminClient.mutation(api.registrationMaterialOrders.edit, args)
  ).balanceId;
  if (!balance) {
    throw new Error("Missing balance");
  }
  await f.adminClient.mutation(api.registrationOperations.recordPayment, {
    orderId: balance,
    source: "offline",
    reason: "Paid",
  });
  expect(
    (
      await f.adminClient.mutation(api.registrationMaterialOrders.edit, {
        ...args,
        materialIds: [f.extra, f.material],
      })
    ).balanceId
  ).toBe(balance);
  await expect(
    f.adminClient.mutation(api.registrationMaterialOrders.edit, {
      ...args,
      reason: "Different purpose",
    })
  ).rejects.toThrow("Operation key already used for a different edit");
  const edits = await f.t.run((ctx) =>
    ctx.db.query("registrationMaterialEdits").collect()
  );
  expect(edits).toHaveLength(1);
  expect(edits[0]?.balanceId).toBe(balance);
  expect(
    await f.adminClient.query(api.registrationMaterialOrders.additions, {
      orderId: f.order.orderId,
    })
  ).toHaveLength(1);
});

it("applies MCP complete-selection overrides despite stale choices and replays saved edits through the real backend", async () => {
  const f = await materialOrderFixture("unpaid");
  await f.t.run(async (ctx) => {
    const course = await ctx.db.get(f.course);
    if (!course) {
      throw new Error("Missing course");
    }
    await ctx.db.patch(f.course, {
      settings: {
        ...course.settings,
        materials: [
          {
            id: "waivable-row",
            materialId: f.material,
            title: "Guide",
            policy: "waivable",
            cents: 1500,
          },
          {
            id: "optional-row",
            materialId: f.extra,
            title: "Workbook",
            policy: "optional",
            cents: 2500,
          },
        ],
      },
    });
  });
  const server = createMcpServer({
    convex: f.adminClient as unknown as ConvexHttpClient,
    actor: { userId: f.admin, email: ADMIN_EMAILS[0], label: "MCP test" },
    siteUrl: "https://example.test",
  });
  const client = new Client({ name: "material-review-test", version: "1" });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  try {
    const base = {
      courseId: f.course,
      sessionId: f.session,
      purchaser: "buyer@example.test",
      purchaserName: "Buyer",
      purchaserPhone: "503-555-0123",
      payment: "unpaid",
      reason: "Complete selection",
    };
    const enroll = async (address: string, materialIds?: string[]) => {
      const result = await client.callTool({
        name: "enroll",
        arguments: {
          ...base,
          materialIds,
          attendees: [
            {
              name: "MCP student",
              email: address,
              selected: ["optional-row"],
              waived: ["waivable-row"],
            },
          ],
        },
      });
      expect(result.isError).toBeFalsy();
      return result.structuredContent;
    };
    expect(await enroll("empty@example.test", [])).toMatchObject({
      total: 10_000,
    });
    expect(await enroll("included@example.test", [f.material])).toMatchObject({
      total: 11_500,
    });
    // No override keeps the customer's optional selection and waiver intact.
    await f.t.run((ctx) => ctx.db.patch(f.session, { capacity: 4 }));
    expect(await enroll("default@example.test")).toMatchObject({
      total: 12_500,
    });
    const edit = {
      name: "edit_order_materials",
      arguments: {
        seatId: f.enrolled._id,
        materialIds: [],
        revision: 0,
        reason: "Own guide",
        operationKey: crypto.randomUUID(),
      },
    };
    const first = await client.callTool(edit);
    const retry = await client.callTool(edit);
    expect(first.isError).toBeFalsy();
    expect(retry.isError).toBeFalsy();
    expect(first.structuredContent).toEqual({
      balanceId: null,
      granted: false,
    });
    expect(retry.structuredContent).toEqual(first.structuredContent);
    expect(
      (await f.t.run((ctx) => ctx.db.get(f.order.orderId)))?.materialRevision
    ).toBe(1);
  } finally {
    await client.close();
    await server.close();
  }
});

it.each([false, true])(
  "notifies attendees only for schedule changes alongside instructor edits (schedule=%s)",
  async (changeSchedule) => {
    const f = await fixture();
    const original = await f.t.run((ctx) => ctx.db.get(f.session));
    if (!original) {
      throw new Error("Missing session");
    }
    await f.adminClient.mutation(api.registration.saveSession, {
      id: f.session,
      courseId: f.course,
      title: original.title,
      publication: original.publication,
      visibility: original.visibility,
      capacity: original.capacity,
      timeZone: original.timeZone,
      meetings: original.meetings.map((meetingValue) => ({
        ...meetingValue,
        location: changeSchedule
          ? "New training center"
          : meetingValue.location,
      })),
      overrides: original.overrides,
      instructors: [f.outsider],
      offerMinutes: original.offerMinutes,
      notify: true,
    });
    const scheduled = await f.t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect()
    );
    const reschedule = scheduled.find((job) => job.name.includes("reschedule"));
    expect(reschedule?.args.at(0)).toMatchObject({ notify: changeSchedule });
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(
      jobs.filter((job) => job.key.startsWith("instructor:"))
    ).toHaveLength(2);
  }
);

it.each(["scheduled", "self-paced"] as const)(
  "includes all ready signup materials in the %s confirmation without individual emails",
  async (delivery) => {
    const f = await fixture();
    await f.t.run(async (ctx) => {
      const guide = await ctx.db.insert("registrationMaterials", {
        title: "Preparation guide",
        kind: "link",
        url: "https://example.test/guide",
        version: 1,
        archived: false,
      });
      await ctx.db.insert("registrationCodes", {
        materialId: f.material,
        url: "https://example.test/code",
        fingerprint: "signup-code",
        state: "available",
      });
      await ctx.db.patch(f.course, {
        delivery,
        settings: {
          ...config,
          materials: [
            {
              id: "guide",
              materialId: guide,
              title: "Guide",
              policy: "included",
              cents: 0,
            },
            {
              id: "code",
              materialId: f.material,
              title: "Code",
              policy: "included",
              cents: 0,
            },
          ],
        },
      });
    });
    await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      sessionId: delivery === "scheduled" ? f.session : undefined,
      admin: {
        payment: "offline",
        overbook: false,
        reason: "Email consolidation",
      },
    });
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(jobs.map((job) => job.key.split(":").at(0)).sort()).toEqual([
      "confirmation",
      "receipt",
    ]);
    const confirmation = jobs.find((job) =>
      job.key.startsWith("confirmation:")
    );
    if (!confirmation) {
      throw new Error("Missing confirmation");
    }
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: confirmation._id,
    });
    expect(claimed?.materials.map((material) => material.title).sort()).toEqual(
      ["Online code", "Preparation guide"]
    );
  }
);

describe("short session share links", () => {
  it("shortens existing links once, retaining old URLs and publication checks", async () => {
    const f = await fixture();
    const first = await f.t.mutation(
      internal.registrationMigration.shortenSessionLinks,
      { cursor: null }
    );
    expect(first.updated).toBe(1);
    expect(first.isDone).toBe(true);
    const session = await f.t.run((ctx) => ctx.db.get(f.session));
    expect(session?.code).toHaveLength(10);
    expect(session?.legacyCode).toBe("test-stable-code");
    const current = await f.t.query(api.registration.detail, {
      code: session?.code,
    });
    const legacy = await f.t.query(api.registration.detail, {
      code: "test-stable-code",
    });
    expect(current).not.toBeNull();
    expect(legacy).toEqual(current);
    expect(current?.code).toBe(session?.code);
    expect(
      (
        await f.t.mutation(internal.registrationMigration.shortenSessionLinks, {
          cursor: null,
        })
      ).updated
    ).toBe(0);
    await f.t.run((ctx) => ctx.db.patch(f.session, { publication: "draft" }));
    expect(
      await f.t.query(api.registration.detail, { code: "test-stable-code" })
    ).toBeNull();
    expect(
      await f.t.query(api.registration.detail, { code: session?.code })
    ).toBeNull();
  });

  it("creates short links for new sessions and preserves them on edits", async () => {
    const f = await fixture();
    const values = {
      courseId: f.course,
      title: "Short link class",
      publication: "published" as const,
      visibility: "private" as const,
      capacity: 3,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "first",
          start: Date.now() + 86_400_000,
          end: Date.now() + 90_000_000,
          location: "Pool",
          instructions: "",
          sequence: 0,
        },
      ],
      overrides: {},
      instructors: [],
      offerMinutes: 60,
      notify: false,
    };
    const id = await f.adminClient.mutation(
      api.registration.saveSession,
      values
    );
    const original = await f.t.run((ctx) => ctx.db.get(id));
    expect(original?.code).toHaveLength(10);
    expect(
      (await f.t.query(api.registration.detail, { code: original?.code }))
        ?.unlisted
    ).toBe(true);
    await f.adminClient.mutation(api.registration.saveSession, {
      ...values,
      id,
      title: "Updated",
    });
    expect((await f.t.run((ctx) => ctx.db.get(id)))?.code).toBe(original?.code);
  });
});

describe("admin session chronology", () => {
  it.each([false, true])(
    "orders by start time across pages and rescheduling (course filter: %s)",
    async (filterByCourse) => {
      const f = await fixture();
      const now = Date.now();
      const earlyId = await f.t.run(async (ctx) => {
        const original = await ctx.db.get(f.session);
        if (!original) {
          throw new Error("Missing session");
        }
        const { _id, _creationTime, ...value } = original;
        await ctx.db.patch(_id, { firstStart: now + 2 * 86_400_000 });
        await ctx.db.insert("registrationSessions", {
          ...value,
          code: "later-created-first",
          firstStart: now + 3 * 86_400_000,
        });
        return await ctx.db.insert("registrationSessions", {
          ...value,
          code: "earlier-created-last",
          firstStart: now + 86_400_000,
        });
      });
      const scope = filterByCourse ? { courseId: f.course } : {};
      const first = await f.adminClient.query(api.registration.sessions, {
        ...scope,
        paginationOpts: { cursor: null, numItems: 2 },
      });
      expect(first.page.map((session) => session.code)).toEqual([
        "earlier-created-last",
        "test-stable-code",
      ]);
      expect(first.isDone).toBe(false);
      const second = await f.adminClient.query(api.registration.sessions, {
        ...scope,
        paginationOpts: { cursor: first.continueCursor, numItems: 2 },
      });
      expect(second.page.map((session) => session.code)).toEqual([
        "later-created-first",
      ]);
      await f.t.run((ctx) =>
        ctx.db.patch(earlyId, { firstStart: now + 4 * 86_400_000 })
      );
      const rescheduled = await f.adminClient.query(api.registration.sessions, {
        ...scope,
        paginationOpts: { cursor: null, numItems: 10 },
      });
      expect(rescheduled.page.map((session) => session.code)).toEqual([
        "test-stable-code",
        "later-created-first",
        "earlier-created-last",
      ]);
    }
  );
});

describe("Registration engagement", () => {
  it("deduplicates provider events and preserves first/latest activity when events arrive out of order", async () => {
    const f = await fixture();
    const event = {
      eventId: "open-1",
      providerId: "mail-1",
      type: "email.opened",
      at: 2000,
    };
    await f.t.mutation(internal.registrationEngagement.recordEmailEvent, event);
    await f.t.mutation(internal.registrationEngagement.recordEmailEvent, event);
    await f.t.mutation(internal.registrationEngagement.recordEmailEvent, {
      ...event,
      eventId: "open-2",
      at: 1000,
    });
    await f.t.mutation(internal.registrationEngagement.recordEmailEvent, {
      ...event,
      eventId: "bounce",
      type: "email.bounced",
      at: 3000,
    });
    await f.t.mutation(internal.registrationEngagement.recordEmailEvent, {
      ...event,
      eventId: "delivery",
      type: "email.delivered",
      at: 500,
    });
    const tracking = await f.t.run((ctx) =>
      ctx.db.query("registrationEmailTracking").unique()
    );
    expect(tracking).toMatchObject({
      opens: 2,
      clicks: 0,
      openedAt: 1000,
      lastOpenedAt: 2000,
      deliveredAt: 500,
      status: "email.bounced",
    });
  });

  it("records explicit material access only for its verified attendee and exposes history only to admins", async () => {
    const f = await materialOrderFixture();
    const material = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").first()
    );
    if (!material) {
      throw new Error("Expected entitlement");
    }
    const user = await f.t.run((ctx) =>
      ctx.db.insert("users", {
        email: f.enrolled.email,
        emailVerificationTime: Date.now(),
      })
    );
    const attendee = f.t.withIdentity({ subject: `${user}|session` });
    await expect(
      f.outsiderClient.mutation(api.registrationPortal.accessMaterial, {
        id: material._id,
      })
    ).rejects.toThrow();
    await attendee.query(api.registrationPortal.materialUrl, {
      id: material._id,
    });
    expect(
      (await f.t.run((ctx) => ctx.db.get(material._id)))?.accessCount
    ).toBeUndefined();
    expect(
      await attendee.mutation(api.registrationPortal.accessMaterial, {
        id: material._id,
      })
    ).toBeTruthy();
    await attendee.mutation(api.registrationPortal.accessMaterial, {
      id: material._id,
    });
    const activity = await f.adminClient.query(
      api.registrationEngagement.history,
      { seatId: f.enrolled._id }
    );
    expect(activity.materials.at(0)).toMatchObject({ accessCount: 2 });
    expect(activity.materials.at(0)?.firstAccessedAt).toBeDefined();
    expect(
      activity.emails.some(
        ({ job }) => job.key === `receipt:${f.order.orderId}`
      )
    ).toBe(true);
    expect(
      activity.emails.some(({ job }) => job.seatId === f.enrolled._id)
    ).toBe(true);
    await expect(
      attendee.query(api.registrationEngagement.history, {
        seatId: f.enrolled._id,
      })
    ).rejects.toThrow();
    await expect(
      f.instructorClient.query(api.registrationEngagement.history, {
        seatId: f.enrolled._id,
      })
    ).rejects.toThrow();
    await f.t.run((ctx) => ctx.db.patch(material._id, { state: "canceled" }));
    await expect(
      attendee.mutation(api.registrationPortal.accessMaterial, {
        id: material._id,
      })
    ).rejects.toThrow();
    expect(
      (await f.t.run((ctx) => ctx.db.get(material._id)))?.accessCount
    ).toBe(2);
  });

  it("rejects unsigned and invalid Resend webhook payloads", async () => {
    vi.stubEnv("RESEND_WEBHOOK_SECRET", "whsec_dGVzdA==");
    vi.stubEnv("RESEND_API_KEY", "re_test");
    const f = await fixture();
    const response = await f.t.fetch("/registration/resend", {
      method: "POST",
      body: "{}",
    });
    expect(response.status).toBe(400);
    const invalid = await f.t.fetch("/registration/resend", {
      method: "POST",
      body: "{}",
      headers: {
        "svix-id": "bad",
        "svix-timestamp": "123",
        "svix-signature": "bad",
      },
    });
    expect(invalid.status).toBe(400);
    expect(
      await f.t.run((ctx) => ctx.db.query("registrationEmailEvents").collect())
    ).toHaveLength(0);
  });
});

it("accepts a signed Resend event before the send result is recorded and ignores replay", async () => {
  vi.stubEnv("RESEND_WEBHOOK_SECRET", "whsec_dGVzdA==");
  vi.stubEnv("RESEND_API_KEY", "re_test");
  const t = convexTest(schema, modules);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const payload = JSON.stringify({
    type: "email.clicked",
    created_at: new Date().toISOString(),
    data: {
      email_id: "provider-early",
      from: "sender@example.test",
      to: ["student@example.test"],
      subject: "Materials",
      click: {
        link: "https://example.test/private-code",
        timestamp: new Date().toISOString(),
        ipAddress: "127.0.0.1",
        userAgent: "test",
      },
    },
  });
  const signature = createHmac("sha256", Buffer.from("test"))
    .update(`message-1.${timestamp}.${payload}`)
    .digest("base64");
  const request = {
    method: "POST",
    body: payload,
    headers: {
      "svix-id": "message-1",
      "svix-timestamp": timestamp,
      "svix-signature": `v1,${signature}`,
    },
  };
  expect((await t.fetch("/registration/resend", request)).status).toBe(200);
  expect((await t.fetch("/registration/resend", request)).status).toBe(200);
  const tracked = await t.run((ctx) =>
    ctx.db.query("registrationEmailTracking").unique()
  );
  expect(tracked).toMatchObject({ providerId: "provider-early", clicks: 1 });
  expect(JSON.stringify(tracked)).not.toContain("private-code");
});

it.each(["canceled", "transferred"] as const)(
  "preserves access to retained ready materials on %s seats",
  async (state) => {
    const f = await materialOrderFixture();
    const material = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").first()
    );
    if (!material) {
      throw new Error("Expected entitlement");
    }
    const user = await f.t.run((ctx) =>
      ctx.db.insert("users", {
        email: f.enrolled.email,
        emailVerificationTime: Date.now(),
      })
    );
    await f.t.run((ctx) => ctx.db.patch(f.enrolled._id, { state }));
    const attendee = f.t.withIdentity({ subject: `${user}|session` });
    const previousUrl = await attendee.query(
      api.registrationPortal.materialUrl,
      { id: material._id }
    );
    expect(
      await attendee.mutation(api.registrationPortal.accessMaterial, {
        id: material._id,
      })
    ).toBe(previousUrl);
    expect(
      (await f.t.run((ctx) => ctx.db.get(material._id)))?.accessCount
    ).toBe(1);
  }
);

it("includes retained cancellation emails and distinguishes removed material history", async () => {
  const f = await materialOrderFixture();
  await f.adminClient.mutation(api.registrationOperations.cancelSeat, {
    seatId: f.enrolled._id,
    reason: "Requested",
    notify: true,
  });
  const cancellation = await f.t.run((ctx) =>
    ctx.db
      .query("registrationJobs")
      .withIndex("by_key", (q) => q.eq("key", `cancel:${f.enrolled._id}`))
      .unique()
  );
  if (!cancellation) {
    throw new Error("Expected cancellation");
  }
  expect(
    await f.t.mutation(internal.registrationMail.claim, {
      id: cancellation._id,
    })
  ).not.toBeNull();
  await f.t.run(async (ctx) => {
    await ctx.db.patch(cancellation._id, { providerId: "cancellation-mail" });
    const material = await ctx.db.query("registrationEntitlements").first();
    if (!material) {
      throw new Error("Expected entitlement");
    }
    await ctx.db.patch(material._id, { state: "canceled" });
    await ctx.db.insert("registrationJobs", {
      key: `cancel-order:${f.enrolled.orderId}:${f.enrolled.email}`,
      recipient: f.enrolled.email,
      subject: "Group canceled",
      body: "Canceled",
      kind: "email",
      due: Date.now(),
      state: "sent",
      attempts: 1,
    });
    await ctx.db.insert("registrationJobs", {
      key: `cancel-order:${f.enrolled.orderId}:another@example.test`,
      recipient: "another@example.test",
      subject: "Another attendee",
      body: "Canceled",
      kind: "email",
      due: Date.now(),
      state: "sent",
      attempts: 1,
    });
  });
  await f.t.mutation(internal.registrationEngagement.recordEmailEvent, {
    eventId: "cancel-opened",
    providerId: "cancellation-mail",
    type: "email.opened",
    at: Date.now(),
  });
  const history = await f.adminClient.query(
    api.registrationEngagement.history,
    { seatId: f.enrolled._id }
  );
  expect(
    history.emails.find(({ job }) => job._id === cancellation._id)?.tracking
      ?.opens
  ).toBe(1);
  expect(
    history.emails.some(({ job }) => job.subject === "Group canceled")
  ).toBe(true);
  expect(
    history.emails.some(({ job }) => job.subject === "Another attendee")
  ).toBe(false);
  expect(history.materials.at(0)?.state).toBe("canceled");
});

it("records an attendee's certificate and skips only their pending upload reminder", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, {
      settings: {
        ...config,
        tuition: 0,
        materials: [
          {
            id: "online-access",
            materialId: f.material,
            title: "HeartCode BLS Online",
            cents: 0,
            policy: "waivable",
          },
        ],
        outcomes: [
          {
            id: "online",
            title: "HeartCode BLS",
            type: "category",
            options: ["Complete"],
            passingValue: "Complete",
            required: true,
            certificateRequired: true,
            version: 1,
          },
        ],
        emails: [
          {
            id: "certificate",
            anchor: "first",
            offsetMinutes: -60,
            subject: "Upload your certificate",
            body: "Bring proof of online completion.",
            onlyMissingCertificate: true,
          },
        ],
      },
    })
  );
  const address = "student@example.test";
  const otherAddress = "second@example.test";
  const order = await f.t.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    attendees: [
      { ...seat(address), waived: ["online-access"] },
      { ...seat(otherAddress), name: "Other student" },
    ],
  });
  const seats = await f.adminClient.query(
    api.registrationOperations.orderSeats,
    {
      orderId: order.orderId,
    }
  );
  const student = seats.find((entry) => entry.email === address);
  const other = seats.find((entry) => entry.email === otherAddress);
  if (!(student && other)) {
    throw new Error("Expected both attendees");
  }
  const [user, otherUser] = await f.t.run((ctx) =>
    Promise.all(
      [address, otherAddress].map((email) =>
        ctx.db.insert("users", { email, emailVerificationTime: Date.now() })
      )
    )
  );
  const attendee = f.t.withIdentity({ subject: `${user}|session` });
  const paginationOpts = { numItems: 10, cursor: null };
  const portal = () =>
    attendee.query(api.registrationPortal.registrations, { paginationOpts });
  const liveCertificate = () =>
    attendee.query(api.registrationPortal.certificate, { seatId: student._id });
  const files = () =>
    f.instructorClient.query(api.registrationOperations.sessionFiles, {
      sessionId: f.session,
      paginationOpts,
    });

  // This template change is read even when the saved seat rules are frozen.
  expect((await liveCertificate())?.materialId).toBeUndefined();
  await f.t.run(async (ctx) => {
    const course = await ctx.db.get(f.course);
    if (!course) {
      throw new Error("Expected course");
    }
    await ctx.db.patch(f.course, {
      settings: {
        ...course.settings,
        outcomes: course.settings.outcomes.map((rule) => ({
          ...rule,
          certificateMaterialId: f.material,
        })),
      },
    });
  });
  expect((await liveCertificate())?.materialId).toBe(f.material);

  expect((await portal()).page.at(0)).toMatchObject({
    materials: [],
    certificate: {
      title: "HeartCode BLS",
      uploaded: false,
      materialId: f.material,
    },
  });
  const otherAttendee = f.t.withIdentity({ subject: `${otherUser}|session` });
  const otherPortal = await otherAttendee.query(
    api.registrationPortal.registrations,
    { paginationOpts }
  );
  expect(otherPortal.page.at(0)).toMatchObject({
    certificate: { materialId: f.material, uploaded: false },
    materials: [{ materialId: f.material }],
  });
  const materialHistory = await otherAttendee.query(
    api.registrationPortal.materials,
    {
      seatId: other._id,
      paginationOpts,
    }
  );
  expect(materialHistory.page.at(0)?.materialId).toBe(f.material);
  const bytes = new TextEncoder().encode("%PDF-1.7\n%%EOF").buffer;
  const upload = { seatId: student._id, name: "heartcode.pdf", bytes };
  await expect(
    f.outsiderClient.action(api.registrationCertificates.upload, upload)
  ).rejects.toThrow("Registration unavailable");
  await expect(
    attendee.action(api.registrationCertificates.upload, {
      ...upload,
      bytes: new TextEncoder().encode("<html>not a certificate</html>").buffer,
    })
  ).rejects.toThrow("Choose a PDF, JPEG, or PNG certificate");
  await Promise.all([
    attendee.action(api.registrationCertificates.upload, upload),
    attendee.action(api.registrationCertificates.upload, upload),
  ]);
  expect((await portal()).page.at(0)?.certificate?.uploaded).toBe(true);
  expect(await liveCertificate()).toMatchObject({ uploaded: true });
  expect(
    await f.outsiderClient.query(api.registrationPortal.certificate, {
      seatId: student._id,
    })
  ).toBeNull();
  const listed = (await files()).page;
  expect(listed).toHaveLength(1);
  const file = listed.at(0);
  if (!file) {
    throw new Error("Expected the uploaded certificate");
  }
  expect(file).toMatchObject({
    name: "heartcode.pdf",
    type: "application/pdf",
    attendeeName: student.name,
  });
  const roster = await f.instructorClient.query(
    api.registrationOperations.roster,
    { sessionId: f.session, paginationOpts }
  );
  // The upload counts toward completion only once it is verified.
  expect(roster.page.find((entry) => entry._id === student._id)).toMatchObject({
    completion: "incomplete",
    certificate: { uploaded: true, review: "verifying" },
  });
  expect(roster.page.find((entry) => entry._id === other._id)).toMatchObject({
    completion: "incomplete",
    certificate: { uploaded: false },
  });

  const reminders = await f.t.run((ctx) =>
    ctx.db.query("registrationJobs").collect()
  );
  const uploaded = reminders.find(
    (job) => job.stepId === "certificate" && job.seatId === student._id
  );
  const missing = reminders.find(
    (job) => job.stepId === "certificate" && job.seatId === other._id
  );
  if (!(uploaded && missing)) {
    throw new Error("Expected scheduled certificate reminders");
  }
  expect(
    await f.t.mutation(internal.registrationMail.claim, { id: uploaded._id })
  ).toBeNull();
  expect(
    await f.t.mutation(internal.registrationMail.claim, { id: missing._id })
  ).toMatchObject({ recipient: otherAddress });

  await f.instructorClient.mutation(api.registrationOperations.removeFile, {
    id: file._id,
  });
  expect((await files()).page).toHaveLength(0);
  expect((await portal()).page.at(0)?.certificate?.uploaded).toBe(false);
  expect(await liveCertificate()).toMatchObject({ uploaded: false });
  expect(
    await f.instructorClient.query(api.registrationOperations.outcomeState, {
      seatId: student._id,
    })
  ).toMatchObject({ completion: "incomplete", values: [] });
});

it("lets staff upload, replace, and remove an attendee's pre-class certificate", async () => {
  const f = await fixture();
  await f.t.run((ctx) =>
    ctx.db.patch(f.course, {
      settings: {
        ...config,
        tuition: 0,
        outcomes: [
          {
            id: "online",
            title: "HeartCode BLS",
            type: "category",
            options: ["Complete"],
            passingValue: "Complete",
            required: true,
            certificateRequired: true,
            version: 1,
          },
        ],
        emails: [
          {
            id: "certificate",
            anchor: "first",
            offsetMinutes: -60,
            subject: "Upload your certificate",
            body: "Bring proof of online completion.",
            onlyMissingCertificate: true,
          },
        ],
      },
    })
  );
  const address = "forgot@example.test";
  const order = await f.t.mutation(api.registration.reserve, {
    ...attempt(f.course, f.session),
    attendees: [seat(address)],
  });
  const [student] = await f.adminClient.query(
    api.registrationOperations.orderSeats,
    { orderId: order.orderId }
  );
  if (!student) {
    throw new Error("Expected the attendee");
  }
  const user = await f.t.run((ctx) =>
    ctx.db.insert("users", {
      email: address,
      emailVerificationTime: Date.now(),
    })
  );
  const attendee = f.t.withIdentity({ subject: `${user}|session` });
  const paginationOpts = { numItems: 10, cursor: null };
  const portal = async () =>
    (
      await attendee.query(api.registrationPortal.registrations, {
        paginationOpts,
      })
    ).page.at(0)?.certificate;
  const rosterRow = async () =>
    (
      await f.adminClient.query(api.registrationOperations.roster, {
        sessionId: f.session,
        paginationOpts,
      })
    ).page.find((entry) => entry._id === student._id);
  const pdf = new TextEncoder().encode("%PDF-1.7\n%%EOF").buffer;
  const upload = { seatId: student._id, name: "heartcode.pdf", bytes: pdf };

  await expect(
    attendee.action(api.registrationCertificates.uploadForAttendee, upload)
  ).rejects.toThrow("Forbidden");
  await expect(
    f.outsiderClient.action(
      api.registrationCertificates.uploadForAttendee,
      upload
    )
  ).rejects.toThrow("Forbidden");
  await expect(
    f.adminClient.action(api.registrationCertificates.uploadForAttendee, {
      ...upload,
      bytes: new TextEncoder().encode("<html>nope</html>").buffer,
    })
  ).rejects.toThrow("Choose a PDF, JPEG, or PNG certificate");
  await expect(
    f.adminClient.action(api.registrationCertificates.uploadForAttendee, {
      ...upload,
      bytes: new Uint8Array(3 * 1024 * 1024 + 1).buffer,
    })
  ).rejects.toThrow("3 MB or smaller");
  expect(
    await f.t.run((ctx) => ctx.db.system.query("_storage").collect())
  ).toHaveLength(0);

  await f.adminClient.action(
    api.registrationCertificates.uploadForAttendee,
    upload
  );
  expect(await portal()).toMatchObject({ uploaded: true });
  expect(await rosterRow()).toMatchObject({
    completion: "complete",
    certificate: {
      uploaded: true,
      file: { name: "heartcode.pdf", staffUpload: true },
    },
  });
  const [file] = await f.t.run((ctx) =>
    ctx.db.query("registrationSessionFiles").collect()
  );
  expect(file).toMatchObject({
    uploadedBy: f.admin,
    staffUpload: true,
    certificateSeatId: student._id,
  });
  expect(typeof file?.uploadedAt).toBe("number");
  const activity = await f.t.run((ctx) =>
    ctx.db
      .query("registrationActivity")
      .withIndex("by_entity", (q) => q.eq("entity", student._id))
      .collect()
  );
  expect(activity.map((row) => [row.actor, row.action])).toContainEqual([
    f.admin,
    "completion-certificate-uploaded-by-staff",
  ]);
  const scheduled = await f.t.run((ctx) =>
    ctx.db.system.query("_scheduled_functions").collect()
  );
  const events = scheduled
    .filter((job) => job.name.includes("captureAnalytics"))
    .map((job) => job.args[0])
    .filter((args) => args.event === "preclass_certificate_uploaded_by_staff");
  expect(events).toEqual([
    {
      event: "preclass_certificate_uploaded_by_staff",
      analytics: { distinctId: f.admin },
      properties: {
        course_id: f.course,
        class_session_id: f.session,
        status: "uploaded",
      },
    },
  ]);

  const reminder = await f.t.run(async (ctx) =>
    (await ctx.db.query("registrationJobs").collect()).find(
      (job) => job.stepId === "certificate" && job.seatId === student._id
    )
  );
  if (!reminder) {
    throw new Error("Expected a certificate reminder");
  }
  expect(
    await f.t.mutation(internal.registrationMail.claim, { id: reminder._id })
  ).toBeNull();

  // The attendee's own upload is a no-op once staff uploaded one.
  await attendee.action(api.registrationCertificates.upload, upload);
  await f.instructorClient.action(
    api.registrationCertificates.uploadForAttendee,
    {
      ...upload,
      name: "heartcode-fixed.png",
      bytes: new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0]).buffer,
    }
  );
  const files = await f.t.run((ctx) =>
    ctx.db.query("registrationSessionFiles").collect()
  );
  expect(files).toHaveLength(1);
  expect(files.at(0)).toMatchObject({
    name: "heartcode-fixed.png",
    type: "image/png",
    uploadedBy: f.instructor,
  });
  expect(
    await f.t.run((ctx) => ctx.db.system.query("_storage").collect())
  ).toHaveLength(1);
  const replaced = await rosterRow();
  expect(replaced?.certificate?.file?.name).toBe("heartcode-fixed.png");

  const replacedId = replaced?.certificate?.file?._id;
  if (!replacedId) {
    throw new Error("Expected the replacement file");
  }
  await f.adminClient.mutation(api.registrationOperations.removeFile, {
    id: replacedId,
  });
  expect(await portal()).toMatchObject({ uploaded: false });
  expect(await rosterRow()).toMatchObject({
    completion: "incomplete",
    certificate: { uploaded: false },
  });
  expect((await rosterRow())?.certificate?.file).toBeUndefined();
});

describe("Order references", () => {
  it("derives a short, stable reference that doesn't repeat across similar ids", () => {
    const ids = Array.from(
      { length: 20_000 },
      (_, i) =>
        `q17${i.toString(32).padStart(6, "0")}vb0k3fqeak29zva88t9h8m20fa`
    );
    const references = ids.map(orderReference);
    expect(references.every((r) => ORDER_REFERENCE.test(r))).toBe(true);
    expect(new Set(references).size).toBe(ids.length);
    expect(orderReference(ids[0] ?? "")).toBe(references[0]);
    expect(orderReference("mh71cfscjfgp3m8kky191paz2d8m3eqd")).not.toBe(
      orderReference("mh71cfscjfgp3m8kky191paz2d8m3eqe")
    );
  });
});

describe("Stripe invoice PDFs on receipts", () => {
  const INVOICE_PDF = "https://pay.stripe.com/invoice/acct_1/test/pdf";
  const bill = {
    billToName: "Acme Safety",
    billToEmail: "ap@example.test",
    billToAddress: "1 Main St",
    city: "Vancouver",
    state: "WA",
    postalCode: "98660",
    country: "US",
    poNumber: "PO-7",
    notes: "Net 30",
    dueDays: 30,
  };
  type Sent = {
    subject: string;
    text: string;
    attachments?: { filename: string; content: string; contentType: string }[];
  };

  async function invoicePdfBytes() {
    const doc = await PDFDocument.create();
    doc.addPage().drawText("Invoice TI-PAID-0001 Paid");
    return Buffer.from(await doc.save());
  }

  function mailEnv() {
    vi.stubEnv("SITE_URL", "https://training.example.test");
    vi.stubEnv("STRIPE_SECRET_KEY", "sk_test_receipts");
    vi.stubEnv("RESEND_API_KEY", "re_test_receipts");
    vi.stubEnv("AUTH_EMAIL_FROM", "Taylored Instruction <hello@example.test>");
    vi.stubEnv("REGISTRATION_TEST_RECIPIENT", "safe@example.test");
  }

  function spies(pdf: () => Promise<Response>) {
    const sent: Sent[] = [];
    const send = vi
      .spyOn(Object.getPrototypeOf(new Resend("re_prototype").emails), "send")
      .mockImplementation((message: unknown) => {
        sent.push(message as Sent);
        return Promise.resolve({
          data: { id: `re_${sent.length}` },
          error: null,
        });
      });
    const retrieve = vi
      .spyOn(
        Object.getPrototypeOf(new Stripe("sk_test_prototype").invoices),
        "retrieve"
      )
      .mockResolvedValue({
        id: "in_paid_1",
        livemode: false,
        status: "paid",
        number: "TI-PAID-0001",
        invoice_pdf: INVOICE_PDF,
      });
    const fetched = vi.fn(pdf);
    vi.stubGlobal("fetch", fetched);
    return {
      sent,
      retrieve,
      fetched,
      restore: () => {
        send.mockRestore();
        retrieve.mockRestore();
        vi.unstubAllGlobals();
      },
    };
  }

  async function paidByInvoice() {
    const f = await fixture(10);
    const order = await f.adminClient.mutation(api.registration.reserve, {
      ...attempt(f.course, f.session),
      admin: { payment: "unpaid", overbook: false, reason: "Group booking" },
    });
    const invoice = await f.adminClient.mutation(
      api.registrationGroups.createInvoice,
      { orderId: order.orderId, ...bill }
    );
    await f.t.mutation(internal.registrationGroups.attachStripeInvoice, {
      id: invoice,
      stripeInvoiceId: "in_paid_1",
      stripeCustomerId: "cus_1",
      hostedUrl: "https://invoice.stripe.com/i/paid",
      pdfUrl: INVOICE_PDF,
      tax: 900,
    });
    await f.t.mutation(internal.registrationGroups.invoicePaid, {
      eventId: "evt_invoice_paid",
      stripeInvoiceId: "in_paid_1",
      amount: order.total + 900,
      tax: 900,
      currency: "usd",
      paymentIntent: "pi_invoice_paid",
      live: false,
    });
    return { f, order };
  }

  const receiptJob = (
    f: Awaited<ReturnType<typeof fixture>>,
    orderId: string
  ) =>
    f.t.run((ctx) =>
      ctx.db
        .query("registrationJobs")
        .withIndex("by_key", (q) => q.eq("key", `receipt:${orderId}`))
        .unique()
    );

  const pdfAttachments = (sent: Sent[]) =>
    sent.flatMap((message) =>
      (message.attachments ?? []).filter(
        (a) => a.contentType === "application/pdf"
      )
    );

  it("attaches Stripe's paid invoice PDF to the receipt of an invoice-paid order", async () => {
    mailEnv();
    const pdf = await invoicePdfBytes();
    const mocks = spies(() =>
      Promise.resolve(
        new Response(pdf, { headers: { "content-type": "application/pdf" } })
      )
    );
    try {
      const { f, order } = await paidByInvoice();
      await f.t.action(internal.registrationExternal.deliver, {});
      expect(mocks.retrieve).toHaveBeenCalledWith("in_paid_1", undefined, {
        timeout: 15_000,
      });
      expect(mocks.fetched).toHaveBeenCalledWith(
        INVOICE_PDF,
        expect.anything()
      );
      const receipt = mocks.sent.find((m) => m.subject.startsWith("Receipt:"));
      expect(receipt?.text).toContain(orderReference(order.orderId));
      expect(receipt?.text).not.toContain(order.orderId);
      expect(receipt?.attachments).toHaveLength(1);
      const [attachment] = receipt?.attachments ?? [];
      expect(attachment).toMatchObject({
        filename: "Taylored-Instruction-invoice-TI-PAID-0001.pdf",
        contentType: "application/pdf",
      });
      const bytes = Buffer.from(attachment?.content ?? "", "base64");
      expect(bytes.equals(pdf)).toBe(true);
      expect(bytes.length).toBeGreaterThan(100);
      expect(bytes.length).toBeLessThan(5_000_000);
      expect(pdfAttachments(mocks.sent)).toHaveLength(1);
      const job = await receiptJob(f, order.orderId);
      expect(job).toMatchObject({ state: "sent" });
      expect(job?.error).toBeUndefined();
      expect(job?.sentCopy?.attachments).toEqual([
        "Taylored-Instruction-invoice-TI-PAID-0001.pdf",
      ]);
    } finally {
      mocks.restore();
    }
  });

  it("still sends the receipt, noting the missing PDF, when Stripe's PDF can't be fetched", async () => {
    mailEnv();
    const mocks = spies(() =>
      Promise.resolve(new Response("Unavailable", { status: 503 }))
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => null);
    try {
      const { f, order } = await paidByInvoice();
      await f.t.action(internal.registrationExternal.deliver, {});
      const receipt = mocks.sent.find((m) => m.subject.startsWith("Receipt:"));
      expect(receipt).toBeDefined();
      expect(receipt?.attachments).toBeUndefined();
      const job = await receiptJob(f, order.orderId);
      expect(job).toMatchObject({ state: "sent" });
      expect(job?.error).toBe(
        "Sent without Stripe's invoice PDF: Stripe invoice PDF returned 503"
      );
      expect(job?.sentCopy?.attachments).toBeUndefined();
      expect(logged).toHaveBeenCalledWith(
        expect.stringContaining("without Stripe invoice in_paid_1 PDF")
      );
    } finally {
      logged.mockRestore();
      mocks.restore();
    }
  });

  it("refuses a response that isn't a PDF and sends without it", async () => {
    mailEnv();
    const mocks = spies(() =>
      Promise.resolve(new Response("<html>Sign in</html>"))
    );
    const logged = vi.spyOn(console, "error").mockImplementation(() => null);
    try {
      const { f, order } = await paidByInvoice();
      await f.t.action(internal.registrationExternal.deliver, {});
      expect(pdfAttachments(mocks.sent)).toHaveLength(0);
      expect((await receiptJob(f, order.orderId))?.error).toBe(
        "Sent without Stripe's invoice PDF: Stripe invoice PDF was not a PDF"
      );
    } finally {
      logged.mockRestore();
      mocks.restore();
    }
  });

  it("keeps the Stripe receipt link and attaches nothing for a card checkout", async () => {
    mailEnv();
    const mocks = spies(() => Promise.reject(new Error("unexpected fetch")));
    try {
      const f = await fixture();
      const order = await f.t.mutation(
        api.registration.reserve,
        attempt(f.course, f.session)
      );
      await f.t.mutation(internal.registrationPayments.attachCheckout, {
        orderId: order.orderId,
        session: "cs_card",
        secret: "cs_card_secret",
      });
      await f.t.mutation(internal.registrationPayments.paymentEvent, {
        eventId: "evt_card",
        orderId: order.orderId,
        session: "cs_card",
        amount: order.total,
        tax: 0,
        currency: "usd",
        paid: true,
        live: false,
        type: "checkout.session.completed",
        paymentIntent: "pi_card",
        paymentReceipt: {
          method: "Visa •••• 4242",
          url: "https://pay.stripe.com/receipts/card",
        },
      });
      await f.t.action(internal.registrationExternal.deliver, {});
      const receipt = mocks.sent.find((m) => m.subject.startsWith("Receipt:"));
      expect(receipt?.text).toContain("https://pay.stripe.com/receipts/card");
      expect(receipt?.text).toContain(orderReference(order.orderId));
      expect(receipt?.attachments).toBeUndefined();
      expect(mocks.retrieve).not.toHaveBeenCalled();
      expect(mocks.fetched).not.toHaveBeenCalled();
    } finally {
      mocks.restore();
    }
  });

  it("sends no receipt and no PDF for a $0 order", async () => {
    mailEnv();
    const mocks = spies(() => Promise.reject(new Error("unexpected fetch")));
    try {
      const f = await fixture();
      await f.t.run((ctx) =>
        ctx.db.insert("registrationCoupons", {
          code: "FREE",
          type: "percent",
          amount: 100,
          materialIds: [],
          allMaterials: true,
          courseIds: [],
          expires: Date.now() + 86_400_000,
          limit: 5,
          reserved: 0,
          consumed: 0,
          disabled: false,
        })
      );
      const order = await f.t.mutation(api.registration.reserve, {
        ...attempt(f.course, f.session),
        coupon: "FREE",
      });
      expect(order).toMatchObject({ status: "settled", total: 0 });
      await f.t.action(internal.registrationExternal.deliver, {});
      expect(mocks.sent.length).toBeGreaterThan(0);
      expect(mocks.sent.some((m) => m.subject.startsWith("Receipt:"))).toBe(
        false
      );
      expect(pdfAttachments(mocks.sent)).toHaveLength(0);
      expect(mocks.retrieve).not.toHaveBeenCalled();
    } finally {
      mocks.restore();
    }
  });
});
