import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { classRequestEmail } from "../../shared/registration/class-request-email";
import { registrationEmail } from "../../shared/registration/email";

afterEach(() => vi.unstubAllEnvs());

const modules = import.meta.glob("../../convex/**/*.ts");
const settings = {
  tuition: 9000,
  materials: [],
  questions: [],
  outcomes: [],
  emails: [],
  cutoffMinutes: 0,
};
const DAY = 86_400_000;

async function fixture() {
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
    const course = (slug: string, title: string) =>
      ctx.db.insert("registrationCourses", {
        slug,
        title,
        description: "",
        delivery: "scheduled",
        publication: "published",
        settings,
        enrollmentOpen: true,
        revision: 1,
      });
    return {
      admin,
      instructor,
      bls: await course("bls-provider", "BLS Provider"),
      lifeguarding: await course("lifeguarding", "Lifeguarding"),
    };
  });
  return {
    t,
    ...ids,
    adminClient: t.withIdentity({ subject: `${ids.admin}|session` }),
    instructorClient: t.withIdentity({ subject: `${ids.instructor}|session` }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function request(
  courseId: Id<"registrationCourses">,
  overrides: Partial<{
    name: string;
    email: string;
    phone: string;
    website: string;
  }> = {}
) {
  return {
    courseId,
    name: "Ana Diaz",
    email: "ana@example.test",
    phone: "",
    timeframe: "1-3-months" as const,
    location: "Vancouver",
    headcount: 2,
    notes: "Weekends work best",
    website: "",
    ...overrides,
  };
}

async function rows(f: Fixture) {
  return await f.t.run((ctx) =>
    ctx.db.query("registrationClassInterest").collect()
  );
}
async function jobs(f: Fixture, prefix: string) {
  const all = await f.t.run((ctx) =>
    ctx.db.query("registrationJobs").collect()
  );
  return all.filter((job) => job.key.startsWith(`${prefix}:`));
}

/** Publishes a public session of the course through the staff editor. */
async function publish(
  f: Fixture,
  courseId: Id<"registrationCourses">,
  visibility: "public" | "private" = "public"
) {
  const start = Date.now() + 7 * DAY;
  return await f.adminClient.mutation(api.registration.saveSession, {
    courseId,
    title: "BLS Provider, Saturday",
    publication: "published",
    visibility,
    capacity: 10,
    timeZone: "America/Los_Angeles",
    meetings: [
      {
        id: "m1",
        start,
        end: start + 4 * 3_600_000,
        location: "Training center",
        instructions: "",
        sequence: 0,
      },
    ],
    overrides: {},
    instructors: [],
    offerMinutes: 1440,
    notify: false,
  });
}

describe("class requests", () => {
  it("stores a request and queues the staff notice and a confirmation", async () => {
    const f = await fixture();
    const result = await f.t.mutation(
      api.registrationClassInterest.submit,
      request(f.bls, { email: " Ana@Example.test " })
    );
    expect(result).toBe("received");
    const [row] = await rows(f);
    expect(row).toMatchObject({
      subject: f.bls,
      courseId: f.bls,
      courseTitle: "BLS Provider",
      email: "ana@example.test",
      headcount: 2,
      timeframe: "1-3-months",
      status: "new",
      internalNotes: "",
      notifiedSessions: [],
    });
    const [staffNotice] = await jobs(f, "class-interest");
    expect(staffNotice).toMatchObject({
      kind: "email",
      state: "pending",
      recipient: ADMIN_EMAILS[0],
      subject: "Class request: BLS Provider",
      link: { label: "Open class requests", url: "/admin/groups?tab=interest" },
    });
    expect(staffNotice?.body).toContain(
      "Ana Diaz (ana@example.test) wants BLS Provider."
    );
    expect(staffNotice?.body).toContain("Timeframe: In 1–3 months");
    if (!staffNotice) {
      throw new Error("Missing staff notice");
    }
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: staffNotice._id,
    });
    expect(claimed?.classRequest).toEqual({
      name: "Ana Diaz",
      email: "ana@example.test",
      course: "BLS Provider",
      headcount: 2,
      timeframe: "In 1–3 months",
      location: "Vancouver",
      notes: "Weekends work best",
      unmatched: false,
    });
    if (!(claimed?.classRequest && claimed.link)) {
      throw new Error("Not claimed as a class request");
    }
    const email = classRequestEmail(
      claimed.classRequest,
      claimed.subject,
      claimed.link,
      "https://example.test"
    );
    expect(email.subject).toBe("Class request: BLS Provider");
    expect(email.html).toContain("/email/logo.png");
    expect(email.html).toContain(">New class request</h1>");
    expect(email.html).toContain('href="mailto:ana@example.test"');
    expect(email.html).toContain("Weekends work best");
    expect(email.html).toContain(
      'href="https://example.test/admin/groups?tab=interest"'
    );
    expect(email.html).not.toContain("Questions? Reply to this email or call");
    expect(email.text).toContain("Ana Diaz wants BLS Provider.");
    expect(email.text).toContain("Timeframe: In 1–3 months");
    expect(email.text).toContain(
      "Open class requests: https://example.test/admin/groups?tab=interest"
    );
    const [confirmation] = await jobs(f, "class-interest-received");
    expect(confirmation).toMatchObject({
      recipient: "ana@example.test",
      subject: "We got your request for BLS Provider",
    });
  });

  it("sends the staff notice to the configured registration inbox", async () => {
    vi.stubEnv("REGISTRATION_ADMIN_EMAIL", "office@example.test");
    const f = await fixture();
    await f.t.mutation(api.registrationClassInterest.submit, request(f.bls));
    expect((await jobs(f, "class-interest"))[0]?.recipient).toBe(
      "office@example.test"
    );
  });

  it("dedupes by course and email without changing the stored request or sending mail", async () => {
    const f = await fixture();
    await f.t.mutation(api.registrationClassInterest.submit, request(f.bls));
    const again = await f.t.mutation(
      api.registrationClassInterest.submit,
      request(f.bls, { email: "ANA@example.test", phone: "360-555-0100" })
    );
    expect(again).toBe("repeated");
    let stored = await rows(f);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.phone).toBe("");
    expect(await jobs(f, "class-interest")).toHaveLength(1);
    expect(await jobs(f, "class-interest-received")).toHaveLength(1);

    await f.t.mutation(
      api.registrationClassInterest.submit,
      request(f.lifeguarding)
    );
    stored = await rows(f);
    expect(stored).toHaveLength(2);
    expect(await jobs(f, "class-interest")).toHaveLength(2);
  });

  it("reopens a closed request when the person asks again", async () => {
    const f = await fixture();
    await f.t.mutation(api.registrationClassInterest.submit, request(f.bls));
    const [row] = await rows(f);
    if (!row) {
      throw new Error("missing request");
    }
    await f.adminClient.mutation(api.registrationClassInterest.update, {
      id: row._id,
      status: "closed",
      internalNotes: "Took it elsewhere",
    });
    expect(
      await f.t.mutation(api.registrationClassInterest.submit, request(f.bls))
    ).toBe("received");
    const [reopened] = await rows(f);
    expect(reopened).toMatchObject({
      status: "new",
      internalNotes: "Took it elsewhere",
    });
    expect(await jobs(f, "class-interest")).toHaveLength(2);
  });

  it("quietly drops submissions that fill the honeypot", async () => {
    const f = await fixture();
    expect(
      await f.t.mutation(
        api.registrationClassInterest.submit,
        request(f.bls, { website: "https://spam.example" })
      )
    ).toBe("received");
    expect(await rows(f)).toHaveLength(0);
    expect(await jobs(f, "class-interest")).toHaveLength(0);
  });

  it("rate limits repeated submissions from one address", async () => {
    const f = await fixture();
    for (const attempt of [1, 2, 3, 4, 5]) {
      // biome-ignore lint/performance/noAwaitInLoops: each attempt counts toward the limit in order
      await f.t.mutation(
        api.registrationClassInterest.submit,
        request(f.bls, { phone: String(attempt) })
      );
    }
    await expect(
      f.t.mutation(api.registrationClassInterest.submit, request(f.bls))
    ).rejects.toThrow("Too many attempts");
    expect(await rows(f)).toHaveLength(1);
  });

  it("rate limits the whole form against address-rotating bots", async () => {
    const f = await fixture();
    for (let i = 0; i < 60; i += 1) {
      // biome-ignore lint/performance/noAwaitInLoops: each attempt counts toward the limit in order
      await f.t.mutation(
        api.registrationClassInterest.submit,
        request(f.bls, { email: `person${i}@example.test` })
      );
    }
    await expect(
      f.t.mutation(
        api.registrationClassInterest.submit,
        request(f.bls, { email: "late@example.test" })
      )
    ).rejects.toThrow("Too many attempts");
  });

  it("validates contact details and course", async () => {
    const f = await fixture();
    await expect(
      f.t.mutation(
        api.registrationClassInterest.submit,
        request(f.bls, { email: "not-an-email" })
      )
    ).rejects.toThrow("Enter a valid email address");
    await expect(
      f.t.mutation(
        api.registrationClassInterest.submit,
        request(f.bls, { name: "  " })
      )
    ).rejects.toThrow("Name is required");
    await expect(
      f.t.mutation(api.registrationClassInterest.submit, {
        ...request(f.bls),
        headcount: 0,
      })
    ).rejects.toThrow("Enter between 1 and 100 people");
    await f.t.run((ctx) => ctx.db.patch(f.bls, { publication: "draft" }));
    await expect(
      f.t.mutation(api.registrationClassInterest.submit, request(f.bls))
    ).rejects.toThrow("This course isn’t available");
  });

  it("links a marketing page request to its only course, and keeps the match otherwise", async () => {
    const f = await fixture();
    const { courseId: _unused, ...details } = request(f.bls);
    await f.t.mutation(api.registrationClassInterest.submit, {
      ...details,
      page: {
        name: "BLS",
        match: { slugs: ["bls-provider"], keywords: ["bls provider"] },
      },
    });
    await f.t.mutation(api.registrationClassInterest.submit, {
      ...details,
      page: {
        name: "Heartsaver",
        match: { slugs: [], keywords: ["heartsaver"] },
      },
    });
    const stored = await rows(f);
    expect(stored.find((r) => r.courseTitle === "BLS Provider")).toMatchObject({
      subject: f.bls,
      courseId: f.bls,
    });
    const page = stored.find((r) => r.courseTitle === "Heartsaver");
    expect(page?.subject).toBe("page:heartsaver");
    expect(page?.courseId).toBeUndefined();
    expect(page?.match?.keywords).toEqual(["heartsaver"]);
  });

  it("keeps request lists and edits staff-only", async () => {
    const f = await fixture();
    await f.t.mutation(api.registrationClassInterest.submit, request(f.bls));
    await expect(
      f.instructorClient.query(api.registrationClassInterest.summary, {})
    ).rejects.toThrow("Forbidden");
    await expect(
      f.t.query(api.registrationClassInterest.list, {
        paginationOpts: { numItems: 10, cursor: null },
      })
    ).rejects.toThrow("Verified staff sign-in required");
    const summary = await f.adminClient.query(
      api.registrationClassInterest.summary,
      {}
    );
    expect(summary).toEqual([
      expect.objectContaining({
        courseTitle: "BLS Provider",
        new: 1,
        contacted: 0,
        people: 2,
      }),
    ]);
  });
});

describe("publishing a class people asked for", () => {
  async function waitingList(f: Fixture) {
    const submit = (
      course: Id<"registrationCourses">,
      email: string,
      name = "Sam Lee"
    ) =>
      f.t.mutation(
        api.registrationClassInterest.submit,
        request(course, { email, name })
      );
    await submit(f.bls, "ana@example.test", "Ana Diaz");
    await submit(f.bls, "ben@example.test", "Ben Ortiz");
    await submit(f.bls, "cy@example.test");
    await submit(f.bls, "done@example.test");
    await submit(f.lifeguarding, "other@example.test");
    const { courseId: _unused, ...details } = request(f.bls);
    await f.t.mutation(api.registrationClassInterest.submit, {
      ...details,
      email: "page@example.test",
      page: {
        name: "Basic Life Support",
        match: { slugs: [], keywords: ["bls"] },
      },
    });
    const statuses: Record<string, "contacted" | "closed"> = {
      "cy@example.test": "contacted",
      "done@example.test": "closed",
    };
    await f.t.run(async (ctx) => {
      const all = await ctx.db.query("registrationClassInterest").collect();
      await Promise.all(
        all.flatMap((row) => {
          const status = statuses[row.email];
          return status ? [ctx.db.patch(row._id, { status })] : [];
        })
      );
    });
  }

  it("counts who is waiting once a public session is published, and sends nothing on its own", async () => {
    const f = await fixture();
    await waitingList(f);
    const before = (await jobs(f, "class-interest")).length;
    const privateSession = await publish(f, f.bls, "private");
    expect(
      await f.adminClient.query(api.registrationClassInterest.sessionPrompt, {
        sessionId: privateSession,
      })
    ).toBeNull();
    const sessionId = await publish(f, f.bls);
    expect(
      await f.adminClient.query(api.registrationClassInterest.sessionPrompt, {
        sessionId,
      })
    ).toEqual({ count: 4, people: 8, courseTitle: "BLS Provider" });
    expect(await jobs(f, "class-open")).toHaveLength(0);
    expect((await jobs(f, "class-interest")).length).toBe(before);
    expect(
      (await rows(f))
        .filter((r) => r.status === "contacted")
        .map((r) => r.email)
    ).toEqual(["cy@example.test"]);
  });

  it("offers nothing once registration has closed for the session", async () => {
    const f = await fixture();
    await waitingList(f);
    const sessionId = await publish(f, f.bls);
    await f.t.run((ctx) =>
      ctx.db.patch(f.bls, {
        settings: { ...settings, cutoffMinutes: 30 * 24 * 60 },
      })
    );
    expect(
      await f.adminClient.query(api.registrationClassInterest.sessionPrompt, {
        sessionId,
      })
    ).toBeNull();
    await expect(
      f.adminClient.mutation(api.registrationClassInterest.notifyInterested, {
        sessionId,
      })
    ).rejects.toThrow("Publish this session publicly");
    await f.t.run((ctx) =>
      ctx.db.patch(f.bls, { settings, enrollmentOpen: false })
    );
    expect(
      await f.adminClient.query(api.registrationClassInterest.sessionPrompt, {
        sessionId,
      })
    ).toBeNull();
  });

  it("emails an address once per session even across separate requests", async () => {
    const f = await fixture();
    await f.t.mutation(api.registrationClassInterest.submit, request(f.bls));
    const sessionId = await publish(f, f.bls);
    expect(
      await f.adminClient.mutation(
        api.registrationClassInterest.notifyInterested,
        { sessionId }
      )
    ).toBe(1);
    const { courseId: _unused, ...details } = request(f.bls);
    await f.t.mutation(api.registrationClassInterest.submit, {
      ...details,
      page: {
        name: "CPR classes",
        match: { slugs: [], keywords: ["bls", "lifeguarding"] },
      },
    });
    expect(await rows(f)).toHaveLength(2);
    await f.adminClient.mutation(
      api.registrationClassInterest.notifyInterested,
      { sessionId }
    );
    expect(await jobs(f, "class-open")).toHaveLength(1);
  });

  it("emails everyone new or contacted on click, then marks them contacted", async () => {
    const f = await fixture();
    await waitingList(f);
    const sessionId = await publish(f, f.bls);
    await expect(
      f.instructorClient.mutation(
        api.registrationClassInterest.notifyInterested,
        { sessionId }
      )
    ).rejects.toThrow("Forbidden");
    expect(
      await f.adminClient.mutation(
        api.registrationClassInterest.notifyInterested,
        { sessionId }
      )
    ).toBe(4);
    const sent = await jobs(f, "class-open");
    const session = await f.t.run((ctx) => ctx.db.get(sessionId));
    expect(sent.map((job) => job.recipient).sort()).toEqual([
      "ana@example.test",
      "ben@example.test",
      "cy@example.test",
      "page@example.test",
    ]);
    expect(sent[0]).toMatchObject({
      kind: "email",
      sessionId,
      subject: "A BLS Provider class is now open",
      link: { label: "View class and register", url: `/s/${session?.code}` },
    });
    const byEmail = new Map((await rows(f)).map((r) => [r.email, r]));
    for (const address of [
      "ana@example.test",
      "ben@example.test",
      "cy@example.test",
      "page@example.test",
    ]) {
      expect(byEmail.get(address)).toMatchObject({
        status: "contacted",
        notifiedSessions: [sessionId],
      });
    }
    expect(byEmail.get("done@example.test")?.status).toBe("closed");
    expect(byEmail.get("other@example.test")?.status).toBe("new");
    expect(
      await f.adminClient.query(api.registrationClassInterest.sessionPrompt, {
        sessionId,
      })
    ).toMatchObject({ count: 0 });
    expect(
      await f.adminClient.mutation(
        api.registrationClassInterest.notifyInterested,
        { sessionId }
      )
    ).toBe(0);
    expect(await jobs(f, "class-open")).toHaveLength(4);
    const next = await publish(f, f.bls);
    expect(
      await f.adminClient.query(api.registrationClassInterest.sessionPrompt, {
        sessionId: next,
      })
    ).toMatchObject({ count: 4 });
  });

  it("renders prospect mail without portal sign-in copy", () => {
    const { html, text } = registrationEmail(
      {
        body: "Hi Ana,\nA class is open for registration now.",
        subject: "A BLS Provider class is now open",
        name: "",
        title: "BLS Provider, Saturday",
        schedule: "Saturday, January 9 · 9:00 AM–1:00 PM PST",
        materials: [],
        link: { label: "View class and register", url: "/s/abc123" },
        details: [{ label: "Course", value: "BLS Provider, Saturday" }],
        category: "Class now open",
      },
      "https://example.test"
    );
    expect(text).toContain("Schedule: Saturday, January 9");
    expect(text).toContain(
      "View class and register: https://example.test/s/abc123"
    );
    expect(text).not.toContain("Your schedule");
    expect(text).not.toContain("open your portal");
    expect(html).toContain("https://example.test/s/abc123");
  });
});
