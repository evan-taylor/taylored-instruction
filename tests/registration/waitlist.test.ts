import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { waitlistEmail } from "../../shared/registration/email";
import { agreement } from "./fixtures/policy";

const ORIGIN = "https://tayloredinstruction.com";
const INVITATION = /#invitation=([A-Za-z0-9-]+)/u;
const CLOSES =
  /Waitlist offers end when registration closes on \w+day, \w+ \d+ at \d+:\d{2} [AP]M P[SD]T\./u;
const ON_DAY = /for BLS Provider, Vancouver on \w+day, \w+ \d+\./u;
const OPENED =
  /a seat opened up in BLS Provider, Vancouver on \w+day, \w+ \d+\./u;
const HELD_UNTIL =
  /Seat held until: \w+day, \w+ \d+ at \d+:\d{2} [AP]M P[SD]T/u;

const modules = import.meta.glob("../../convex/**/*.ts");
const START = Date.now() + 3 * 86_400_000;

async function fixture(capacity = 2) {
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
    await ctx.db.insert("profiles", { userId: instructor, isInstructor: true });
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
      reserved: capacity,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "first",
          start: START,
          end: START + 4 * 3_600_000,
          location: "2101 E 4th Plain Blvd, Vancouver, WA",
          instructions: "Door code 4417",
          sequence: 0,
        },
      ],
      firstStart: START,
      lastEnd: START + 4 * 3_600_000,
      overrides: {},
      revision: 1,
      instructors: [instructor],
      offerMinutes: 1440,
    });
    return { admin, instructor, course, session };
  });
  return {
    t,
    ...ids,
    admin: t.withIdentity({ subject: `${ids.admin}|session` }),
    teacher: t.withIdentity({ subject: `${ids.instructor}|session` }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

async function join(f: Fixture, name: string) {
  await f.t.mutation(api.registrationWaitlist.join, {
    sessionId: f.session,
    name,
    email: `${name.toLowerCase()}@example.test`,
    phone: "503-555-0123",
  });
}

async function entries(f: Fixture) {
  return (
    await f.admin.query(api.registrationWaitlist.list, { sessionId: f.session })
  ).entries;
}

async function idOf(f: Fixture, name: string) {
  const entry = (await entries(f)).find((e) => e.name === name);
  if (!entry) {
    throw new Error(`No entry for ${name}`);
  }
  return entry._id;
}

async function openSeats(f: Fixture, count: number) {
  await f.t.run(async (ctx) => {
    const session = await ctx.db.get(f.session);
    await ctx.db.patch(f.session, {
      reserved: (session?.reserved ?? 0) - count,
    });
  });
}

async function advance(f: Fixture) {
  await f.t.mutation(internal.registrationWaitlist.advance, {
    sessionId: f.session,
  });
}

async function claimed(f: Fixture, prefix: string) {
  const jobs = await f.t.run((ctx) =>
    ctx.db.query("registrationJobs").collect()
  );
  const matching = jobs.filter((job) => job.key.startsWith(prefix));
  return Promise.all(
    matching.map((job) =>
      f.t.mutation(internal.registrationMail.claim, { id: job._id })
    )
  );
}

async function stateOf(f: Fixture, id: Id<"registrationWaitlist">) {
  return (await f.t.run((ctx) => ctx.db.get(id)))?.state;
}

async function reserved(f: Fixture) {
  return (await f.t.run((ctx) => ctx.db.get(f.session)))?.reserved;
}

describe("staff waitlist management", () => {
  it("offers seats in the order staff set", async () => {
    const f = await fixture();
    for (const name of ["Ana", "Ben", "Cam"]) {
      // biome-ignore lint/performance/noAwaitInLoops: joins happen in order
      await join(f, name);
    }
    expect((await entries(f)).map((e) => [e.name, e.rank])).toEqual([
      ["Ana", 1],
      ["Ben", 2],
      ["Cam", 3],
    ]);
    const cam = await idOf(f, "Cam");
    await f.admin.mutation(api.registrationWaitlist.move, {
      entryId: cam,
      to: "top",
    });
    const ana = await idOf(f, "Ana");
    expect(
      await f.admin.mutation(api.registrationWaitlist.move, {
        entryId: ana,
        to: "down",
      })
    ).toEqual({ rank: 3 });
    expect((await entries(f)).map((e) => e.name)).toEqual([
      "Cam",
      "Ben",
      "Ana",
    ]);
    await openSeats(f, 1);
    await advance(f);
    expect(await stateOf(f, cam)).toBe("offered");
    expect(await stateOf(f, ana)).toBe("waiting");
    expect(await stateOf(f, await idOf(f, "Ben"))).toBe("waiting");
    expect(await reserved(f)).toBe(2);
  });

  it("keeps legacy rows without a position in creation order ahead of new joins", async () => {
    const f = await fixture();
    const [first, second] = await f.t.run(async (ctx) => [
      await ctx.db.insert("registrationWaitlist", {
        sessionId: f.session,
        name: "Legacy One",
        email: "one@example.test",
        state: "waiting",
      }),
      await ctx.db.insert("registrationWaitlist", {
        sessionId: f.session,
        name: "Legacy Two",
        email: "two@example.test",
        state: "waiting",
      }),
    ]);
    await join(f, "Newer");
    expect((await entries(f)).map((e) => e.name)).toEqual([
      "Legacy One",
      "Legacy Two",
      "Newer",
    ]);
    await openSeats(f, 1);
    await advance(f);
    expect(await stateOf(f, first)).toBe("offered");
    const newer = await idOf(f, "Newer");
    await f.admin.mutation(api.registrationWaitlist.move, {
      entryId: newer,
      to: "top",
    });
    const positions = await f.t.run(async (ctx) =>
      Promise.all(
        [second, newer].map(async (id) => (await ctx.db.get(id))?.position)
      )
    );
    expect(positions).toEqual([2, 1]);
    await openSeats(f, 1);
    await advance(f);
    expect(await stateOf(f, newer)).toBe("offered");
    expect(await stateOf(f, second)).toBe("waiting");
  });

  it("removes an open offer and passes its seat to the next person", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await join(f, "Ben");
    await openSeats(f, 1);
    await advance(f);
    const ana = await idOf(f, "Ana");
    expect(await stateOf(f, ana)).toBe("offered");
    await f.admin.mutation(api.registrationWaitlist.remove, { entryId: ana });
    expect(await stateOf(f, ana)).toBeUndefined();
    expect(await reserved(f)).toBe(1);
    await advance(f);
    expect(await stateOf(f, await idOf(f, "Ben"))).toBe("offered");
    expect(await reserved(f)).toBe(2);
  });

  it("offers seats manually only while a seat is unreserved", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await join(f, "Ben");
    const ben = await idOf(f, "Ben");
    await expect(
      f.admin.mutation(api.registrationWaitlist.offer, { entryId: ben })
    ).rejects.toThrow("No open seat");
    await openSeats(f, 1);
    const { expires } = await f.admin.mutation(api.registrationWaitlist.offer, {
      entryId: ben,
    });
    expect(expires).toBeGreaterThan(Date.now() + 1430 * 60_000);
    expect(expires).toBeLessThanOrEqual(Date.now() + 1440 * 60_000);
    expect(await stateOf(f, ben)).toBe("offered");
    expect(await reserved(f)).toBe(2);
    await expect(
      f.admin.mutation(api.registrationWaitlist.offer, {
        entryId: await idOf(f, "Ana"),
      })
    ).rejects.toThrow("No open seat");
    await expect(
      f.admin.mutation(api.registrationWaitlist.offer, { entryId: ben })
    ).rejects.toThrow("Only waiting or expired");
  });

  it("re-offers an expired entry when a seat opens", async () => {
    const f = await fixture();
    await join(f, "Ana");
    const ana = await idOf(f, "Ana");
    await f.t.run((ctx) =>
      ctx.db.patch(ana, { state: "expired", expires: Date.now() - 1 })
    );
    await openSeats(f, 1);
    await f.admin.mutation(api.registrationWaitlist.offer, { entryId: ana });
    expect(await stateOf(f, ana)).toBe("offered");
    expect(await reserved(f)).toBe(2);
  });

  it("lets assigned instructors read the waitlist but not change it", async () => {
    const f = await fixture();
    await join(f, "Ana");
    const view = await f.teacher.query(api.registrationWaitlist.list, {
      sessionId: f.session,
    });
    expect(view.canManage).toBe(false);
    expect(view.entries).toHaveLength(1);
    expect(JSON.stringify(view)).not.toContain("tokenHash");
    const ana = await idOf(f, "Ana");
    for (const attempt of [
      () =>
        f.teacher.mutation(api.registrationWaitlist.move, {
          entryId: ana,
          to: "top",
        }),
      () =>
        f.teacher.mutation(api.registrationWaitlist.remove, { entryId: ana }),
      () =>
        f.teacher.mutation(api.registrationWaitlist.offer, { entryId: ana }),
    ]) {
      // biome-ignore lint/performance/noAwaitInLoops: each attempt is checked alone
      await expect(attempt()).rejects.toThrow("Forbidden");
    }
    await expect(
      f.t.query(api.registrationWaitlist.list, { sessionId: f.session })
    ).rejects.toThrow("staff sign-in");
  });
});

describe("waitlist offer email", () => {
  it("renders the branded offer with an absolute register link and a working decline link", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await openSeats(f, 1);
    await advance(f);
    const [mail] = await claimed(f, "offer:");
    if (!mail?.waitlist) {
      throw new Error("Offer mail was not claimed with waitlist content");
    }
    const email = waitlistEmail(mail.waitlist, mail.subject, ORIGIN);
    const token = email.text.match(INVITATION)?.[1] ?? "";
    expect(token).toHaveLength(72);
    const register = `${ORIGIN}/s/bls-vancouver#invitation=${token}`;
    expect(email.subject).toBe("A seat is available: BLS Provider, Vancouver");
    expect(email.html).toContain(`href="${register}"`);
    expect(email.html).toContain(`href="${register}&amp;decline=1"`);
    expect(email.html).toContain("Decline this seat");
    expect(email.text).toContain(`Register: ${register}`);
    expect(email.text).toContain(`Decline this seat: ${register}&decline=1`);
    expect(email.text).toContain("2101 E 4th Plain Blvd, Vancouver, WA");
    expect(email.text).toMatch(HELD_UNTIL);
    expect(email.text).toMatch(OPENED);
    expect(email.html).not.toContain("registration portal");
    expect(email.text).not.toContain("Door code");

    const open = (value: string) =>
      f.t.query(api.registrationWaitlist.invitationOpen, {
        token: value,
        sessionId: f.session,
      });
    expect(await open(token)).toBe(true);
    expect(await open("not-a-real-invitation")).toBe(false);

    const ana = await idOf(f, "Ana");
    await f.t.mutation(api.registrationWaitlist.decline, { token });
    expect(await stateOf(f, ana)).toBe("declined");
    expect(await open(token)).toBe(false);
    expect(await reserved(f)).toBe(1);
  });

  it("cancels an older offer email after the entry is offered again", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await openSeats(f, 1);
    await advance(f);
    const ana = await idOf(f, "Ana");
    await f.t.run(async (ctx) => {
      await ctx.db.patch(ana, { state: "expired" });
      await ctx.db.patch(f.session, { reserved: 1 });
    });
    await f.admin.mutation(api.registrationWaitlist.offer, { entryId: ana });
    const mails = await claimed(f, "offer:");
    expect(mails).toHaveLength(2);
    const [stale, current] = mails;
    expect(stale).toBeNull();
    const offer = current?.waitlist;
    const token =
      offer?.kind === "offer"
        ? (offer.registerPath.match(INVITATION)?.[1] ?? "")
        : "";
    await f.t.mutation(api.registrationWaitlist.decline, { token });
    expect(await stateOf(f, ana)).toBe("declined");
  });

  it("checks offers queued before keys carried a token against the current invitation", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await openSeats(f, 1);
    await advance(f);
    const ana = await idOf(f, "Ana");
    const [current] = await claimed(f, "offer:");
    const offer = current?.waitlist;
    const token =
      offer?.kind === "offer"
        ? (offer.registerPath.match(INVITATION)?.[1] ?? "")
        : "";
    const [live, stale] = await f.t.run(async (ctx) => {
      const legacy = async (invitation: string) =>
        await ctx.db.insert("registrationJobs", {
          key: `offer:${ana}`,
          kind: "email",
          recipient: "ana@example.test",
          subject: "A seat is available: BLS Provider, Vancouver",
          body: `Register at /s/bls-vancouver#invitation=${invitation}`,
          due: Date.now(),
          sessionId: f.session,
          state: "pending",
          attempts: 0,
        });
      return [await legacy(token), await legacy("expired-invitation")];
    });
    expect(
      await f.t.mutation(internal.registrationMail.claim, { id: live })
    ).not.toBeNull();
    expect(
      await f.t.mutation(internal.registrationMail.claim, { id: stale })
    ).toBeNull();
  });
});

describe("waitlist join confirmation", () => {
  async function joinJobs(f: Fixture) {
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    return jobs.filter((job) => job.key.startsWith("waitlist:"));
  }

  it("emails how offers work once, and not again on a duplicate join", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await join(f, "Ana");
    const jobs = await joinJobs(f);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]?.recipient).toBe("ana@example.test");
    const [mail] = await claimed(f, "waitlist:");
    if (mail?.waitlist?.kind !== "joined") {
      throw new Error("Join confirmation was not claimed");
    }
    const email = waitlistEmail(mail.waitlist, mail.subject, ORIGIN);
    expect(email.subject).toBe(
      "You’re on the waitlist for BLS Provider, Vancouver"
    );
    expect(email.html).toContain(`href="${ORIGIN}/s/bls-vancouver"`);
    expect(email.text).toMatch(ON_DAY);
    expect(email.text).toContain(
      "If a seat opens, we’ll email you and hold it for 24 hours."
    );
    expect(email.text).toMatch(CLOSES);
    expect(email.text).not.toContain("waitlist order");
    expect(email.text).toContain("2101 E 4th Plain Blvd, Vancouver, WA");
    expect(email.text).not.toContain("Door code");
  });

  it("sends nothing when the person already holds an offer or a seat", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await openSeats(f, 1);
    await advance(f);
    await join(f, "Ana");
    await openSeats(f, 1);
    await f.t.mutation(api.registration.reserve, {
      courseId: f.course,
      sessionId: f.session,
      requestKey: crypto.randomUUID(),
      purchaser: "dee@example.test",
      purchaserName: "Dee",
      purchaserPhone: "503-555-0123",
      attendees: [
        {
          name: "Dee",
          email: "dee@example.test",
          selected: [],
          waived: [],
          phone: "503-555-0123",
          answers: [],
        },
      ],
      cancellationPolicy: agreement,
    });
    await join(f, "Dee");
    expect((await joinJobs(f)).map((job) => job.recipient)).toEqual([
      "ana@example.test",
    ]);
    expect(await claimed(f, "waitlist:")).toEqual([null]);
  });

  it("drops the confirmation when staff register the person before it sends", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await openSeats(f, 1);
    await f.t.mutation(api.registration.reserve, {
      courseId: f.course,
      sessionId: f.session,
      requestKey: crypto.randomUUID(),
      purchaser: "ana@example.test",
      purchaserName: "Ana",
      purchaserPhone: "503-555-0123",
      attendees: [
        {
          name: "Ana",
          email: "ana@example.test",
          selected: [],
          waived: [],
          phone: "503-555-0123",
          answers: [],
        },
      ],
      cancellationPolicy: agreement,
    });
    expect(await stateOf(f, await idOf(f, "Ana"))).toBe("waiting");
    expect(await claimed(f, "waitlist:")).toEqual([null]);
  });
});

describe("waitlist funnel analytics", () => {
  it("marks a reservation that redeems an invitation as a waitlist offer, whatever the browser claims", async () => {
    const f = await fixture();
    await join(f, "Ana");
    await openSeats(f, 1);
    await advance(f);
    const [mail] = await claimed(f, "offer:");
    const offer = mail?.waitlist;
    const invitation =
      offer?.kind === "offer"
        ? (offer.registerPath.match(INVITATION)?.[1] ?? "")
        : "";
    const reserve = (email: string, extra: object) =>
      f.t.mutation(api.registration.reserve, {
        courseId: f.course,
        sessionId: f.session,
        requestKey: crypto.randomUUID(),
        purchaser: email,
        purchaserName: "Buyer",
        purchaserPhone: "503-555-0123",
        attendees: [
          {
            name: "Buyer",
            email,
            selected: [],
            waived: [],
            answers: [],
            phone: "503-555-0123",
          },
        ],
        cancellationPolicy: agreement,
        ...extra,
      });
    await reserve("ana@example.test", {
      invitation,
      analytics: { distinctId: "invited-browser" },
    });
    await openSeats(f, 1);
    await reserve("bo@example.test", {
      analytics: { distinctId: "direct-browser", waitlistOffer: true },
    });
    const jobs = await f.t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect()
    );
    const reservations = jobs
      .filter(
        (job) =>
          job.name.includes("captureAnalytics") &&
          job.args[0].event === "registration_reserved"
      )
      .map((job) => job.args[0]);
    expect(
      reservations.map((args) => [
        args.analytics.distinctId,
        args.properties.registration_path,
      ])
    ).toEqual([
      ["invited-browser", "waitlist_offer"],
      ["direct-browser", "paid"],
    ]);
    for (const args of reservations) {
      expect(args.properties).toMatchObject({
        course_slug: "bls",
        session_code: "bls-vancouver",
        offering_type: "scheduled",
        price_cents: 10_000,
        attendee_count: 1,
        has_coupon: false,
      });
      expect(JSON.stringify(args)).not.toContain("@example.test");
    }
  });
});
