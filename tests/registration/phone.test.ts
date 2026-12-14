import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { arcRosterCsv } from "../../shared/registration/agency-roster";
import { normalizePhone } from "../../shared/registration/domain";
import {
  formatPhone,
  PHONE_INVALID,
  PHONE_REQUIRED,
  parseUsPhone,
  phoneHref,
  phoneProblem,
  requireUsPhone,
} from "../../shared/registration/phone";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const START = Date.now() + 3 * 86_400_000;
const PAGE = { cursor: null, numItems: 50 };

describe("US phone numbers", () => {
  it("accepts ten digits in common formats, with or without +1", () => {
    for (const value of [
      "5035550123",
      "503-555-0123",
      "(503) 555-0123",
      "503.555.0123",
      " 503 555 0123 ",
      "1 503 555 0123",
      "+1 (503) 555-0123",
      "+15035550123",
    ]) {
      expect(parseUsPhone(value)).toBe("+15035550123");
    }
  });

  it("rejects numbers that can't be a US line", () => {
    for (const value of [
      "555-0123",
      "503-555-01234",
      "+44 20 7946 0958",
      "2 503 555 0123",
      "(103) 555-0123",
      "(503) 155-0123",
      "503-555-0123 ext 4",
      "call me",
      "",
      undefined,
    ]) {
      expect(parseUsPhone(value)).toBeUndefined();
    }
  });

  it("says whether a required phone is missing or malformed", () => {
    expect(phoneProblem("")).toBe(PHONE_REQUIRED);
    expect(phoneProblem("   ")).toBe(PHONE_REQUIRED);
    expect(phoneProblem("503-555")).toBe(PHONE_INVALID);
    expect(phoneProblem("503-555-0123")).toBeUndefined();
    expect(requireUsPhone("(503) 555-0123")).toBe("+15035550123");
    expect(() => requireUsPhone(undefined, "Ana")).toThrow(
      "Enter a phone number for Ana"
    );
  });

  it("formats stored numbers for display and dialing, leaving older free-form values readable", () => {
    expect(formatPhone("+15035550123")).toBe("(503) 555-0123");
    expect(phoneHref("+15035550123")).toBe("tel:+15035550123");
    expect(formatPhone(" +44 20 7946 0958 ")).toBe("+44 20 7946 0958");
    expect(phoneHref("+44 20 7946 0958")).toBe("tel:+442079460958");
  });

  it("normalizes optional staff-entered phones when they're US numbers", () => {
    expect(normalizePhone("503.555.0123")).toBe("+15035550123");
    expect(normalizePhone("+44 20 7946 0958")).toBe("+44 20 7946 0958");
    expect(normalizePhone(" ")).toBeUndefined();
    expect(() => normalizePhone("call me")).toThrow(
      "Enter a valid phone number"
    );
  });

  it("formats phones on agency roster exports", () => {
    expect(
      arcRosterCsv([
        {
          id: "a",
          firstName: "Ana",
          lastName: "Lee",
          email: "ana@example.test",
          phone: formatPhone("+15035550123"),
        },
      ])
    ).toContain("ana@example.test,(503) 555-0123,");
  });
});

async function fixture({ capacity = 5, reserved = 0 } = {}) {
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
    const session = await ctx.db.insert("registrationSessions", {
      courseId: course,
      title: "BLS Provider, Vancouver",
      code: "bls-vancouver",
      publication: "published",
      visibility: "public",
      state: "open",
      capacity,
      reserved,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "first",
          start: START,
          end: START + 4 * 3_600_000,
          location: "Vancouver, WA",
          instructions: "",
          sequence: 0,
        },
      ],
      firstStart: START,
      lastEnd: START + 4 * 3_600_000,
      overrides: {},
      revision: 1,
      instructors: [],
      offerMinutes: 1440,
    });
    return { admin, course, session };
  });
  return {
    t,
    ...ids,
    adminClient: t.withIdentity({ subject: `${ids.admin}|session` }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function person(name: string, phone?: string) {
  return {
    name,
    email: `${name.toLowerCase()}@example.test`,
    phone,
    selected: [],
    waived: [],
    answers: [],
  };
}

function checkout(f: Fixture, attendees: ReturnType<typeof person>[]) {
  return {
    courseId: f.course,
    sessionId: f.session,
    requestKey: crypto.randomUUID(),
    purchaser: "buyer@example.test",
    purchaserName: "Buyer",
    purchaserPhone: "503-555-0100" as string | undefined,
    attendees,
    cancellationPolicy: agreement,
  };
}

async function seats(f: Fixture) {
  return await f.t.run((ctx) => ctx.db.query("registrationSeats").collect());
}

describe("Public registration phone requirement", () => {
  it("rejects a missing or invalid attendee phone without reserving seats", async () => {
    const f = await fixture();
    await expect(
      f.t.mutation(
        api.registration.reserve,
        checkout(f, [person("Ana", "503-555-0123"), person("Ben")])
      )
    ).rejects.toThrow("Enter a phone number for Ben");
    await expect(
      f.t.mutation(
        api.registration.reserve,
        checkout(f, [person("Ana", "555-0123")])
      )
    ).rejects.toThrow("Enter a 10-digit US phone number for Ana");
    expect(await seats(f)).toHaveLength(0);
  });

  it("rejects a missing or invalid purchaser phone", async () => {
    const f = await fixture();
    await Promise.all(
      [undefined, "", "12345"].map((purchaserPhone) =>
        expect(
          f.t.mutation(api.registration.reserve, {
            ...checkout(f, [person("Ana", "503-555-0123")]),
            purchaserPhone,
          })
        ).rejects.toThrow("for the purchaser")
      )
    );
  });

  it("stores phones as E.164 and exports them formatted", async () => {
    const f = await fixture();
    const { orderId } = await f.t.mutation(api.registration.reserve, {
      ...checkout(f, [person("Ana", "+1 (503) 555-0123")]),
      purchaserPhone: "503.555.0100",
    });
    const order = await f.t.run((ctx) => ctx.db.get(orderId));
    expect(order?.purchaserPhone).toBe("+15035550100");
    expect(order?.seats[0]?.attendee.phone).toBe("+15035550123");
    const [seat] = await seats(f);
    expect(seat?.snapshot.attendee.phone).toBe("+15035550123");

    const exported = await f.adminClient.query(
      api.registrationOperations.exportRoster,
      { sessionId: f.session, paginationOpts: PAGE }
    );
    expect(exported.csv.split("\r\n")).toEqual([
      '"Name","Email","Phone","State"',
      '"Ana","ana@example.test","(503) 555-0123","held"',
    ]);
  });

  it("lets staff enroll someone whose phone they don't have", async () => {
    const f = await fixture();
    await f.adminClient.mutation(api.registration.reserve, {
      ...checkout(f, [person("Ana")]),
      purchaserPhone: undefined,
      admin: { overbook: false, reason: "Phone order", payment: "unpaid" },
    });
    const [seat] = await seats(f);
    expect(seat?.snapshot.attendee.phone).toBeUndefined();
    const exported = await f.adminClient.query(
      api.registrationOperations.exportRoster,
      { sessionId: f.session, paginationOpts: PAGE }
    );
    expect(exported.csv).toContain('"Ana","ana@example.test","",');
  });
});

describe("Waitlist phone requirement", () => {
  const join = (f: Fixture, phone?: string) =>
    f.t.mutation(api.registrationWaitlist.join, {
      sessionId: f.session,
      name: "Ana",
      email: "ana@example.test",
      phone,
    });

  it("rejects a public join without a valid phone and stores it normalized", async () => {
    const f = await fixture({ capacity: 1, reserved: 1 });
    await expect(join(f)).rejects.toThrow("Enter a phone number");
    await expect(join(f, "503-555")).rejects.toThrow(
      "Enter a 10-digit US phone number"
    );
    await join(f, "(503) 555-0123");
    const list = await f.adminClient.query(api.registrationWaitlist.list, {
      sessionId: f.session,
    });
    expect(list.entries).toHaveLength(1);
    expect(list.entries[0]?.phone).toBe("+15035550123");
  });

  it("lets staff waitlist someone without a phone", async () => {
    const f = await fixture({ capacity: 1, reserved: 1 });
    await f.adminClient.mutation(api.registrationWaitlist.join, {
      sessionId: f.session,
      name: "Ana",
      email: "ana@example.test",
    });
    const list = await f.adminClient.query(api.registrationWaitlist.list, {
      sessionId: f.session,
    });
    expect(list.entries[0]?.phone).toBeUndefined();
  });
});
