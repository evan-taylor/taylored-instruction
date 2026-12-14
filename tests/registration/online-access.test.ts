import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { ConvexHttpClient } from "convex/browser";
import { type FunctionReference, getFunctionName } from "convex/server";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { createMcpServer } from "../../lib/mcp/server";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { onlineAccessEmail } from "../../shared/registration/email";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const LINK = "https://otis.hsi.com/student/abc123";

async function fixture({ second = false } = {}) {
  const t = convexTest(schema, modules);
  const start = Date.now() + 3 * 86_400_000;
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const material = await ctx.db.insert("registrationMaterials", {
      title: "HSI online course",
      kind: "keycode",
      manualProvider: "HSI",
      version: 1,
      archived: false,
    });
    const extra = second
      ? await ctx.db.insert("registrationMaterials", {
          title: "HSI bloodborne pathogens",
          kind: "keycode",
          manualProvider: "HSI",
          version: 1,
          archived: false,
        })
      : null;
    const course = await ctx.db.insert("registrationCourses", {
      slug: "hsi-first-aid-cpr-aed-blended",
      title: "HSI First Aid, CPR and AED (All Ages) - Blended",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings: {
        tuition: 0,
        materials: [
          {
            id: "hsi-online",
            materialId: material,
            title: "HSI online course access",
            policy: "included",
            cents: 0,
          },
          ...(extra
            ? [
                {
                  id: "hsi-bbp",
                  materialId: extra,
                  title: "HSI bloodborne pathogens",
                  policy: "included" as const,
                  cents: 0,
                },
              ]
            : []),
        ],
        questions: [],
        outcomes: [],
        emails: [],
        cutoffMinutes: 0,
      },
      enrollmentOpen: true,
      revision: 1,
    });
    const session = await ctx.db.insert("registrationSessions", {
      courseId: course,
      title: "HSI First Aid, CPR and AED (All Ages) - Blended",
      code: "hsi-skills",
      publication: "published",
      visibility: "public",
      state: "open",
      capacity: 6,
      reserved: 0,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "skills",
          start,
          end: start + 3 * 3_600_000,
          location: "Taylored Instruction: 100 Main St, Vancouver, WA",
          instructions: "Private",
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
    return { admin, material, course, session };
  });
  const staff = t.withIdentity({ subject: `${ids.admin}|session` });
  await t.mutation(api.registration.reserve, {
    courseId: ids.course,
    sessionId: ids.session,
    requestKey: crypto.randomUUID(),
    purchaser: "buyer@example.test",
    purchaserName: "Buyer",
    purchaserPhone: "503-555-0123",
    attendees: [
      {
        name: "Ada Lovelace",
        email: "ada@example.test",
        selected: [],
        waived: [],
        phone: "503-555-0123",
        answers: [],
      },
    ],
    cancellationPolicy: agreement,
  });
  const entitlement = await t.run((ctx) =>
    ctx.db.query("registrationEntitlements").first()
  );
  if (!entitlement) {
    throw new Error("Fixture did not grant the online course");
  }
  return { t, ...ids, staff, entitlement };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

function accessJobs(f: Fixture) {
  return f.t.run(async (ctx) =>
    (await ctx.db.query("registrationJobs").collect()).filter((job) =>
      job.key.startsWith("online-access:")
    )
  );
}

describe("online access pasted by hand", () => {
  it("leaves a paid student pending, without shortage emails", async () => {
    const f = await fixture();
    expect(f.entitlement).toMatchObject({
      state: "pending",
      manualProvider: "HSI",
      sessionId: f.session,
    });
    const jobs = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(jobs.filter((job) => job.kind !== "email")).toEqual([]);
    const summary = await f.staff.query(
      api.registrationOnlineAccess.sessionOnlineAccess,
      { session: "hsi-skills" }
    );
    expect(summary).toMatchObject({ pending: 1, ready: 0 });
    expect(summary.attendees[0]).toMatchObject({
      name: "Ada Lovelace",
      state: "pending",
      provider: "HSI",
    });
    const roster = await f.staff.query(api.registrationOperations.roster, {
      sessionId: f.session,
      paginationOpts: { numItems: 10, cursor: null },
    });
    expect(roster.page[0]?.onlineAccess).toMatchObject([{ state: "pending" }]);
  });

  it("keeps a second hand-pasted link pending after the first is saved", async () => {
    const f = await fixture({ second: true });
    const roster = () =>
      f.staff.query(api.registrationOperations.roster, {
        sessionId: f.session,
        paginationOpts: { numItems: 10, cursor: null },
      });
    const before = await roster();
    expect(before.page[0]?.onlineAccess).toHaveLength(2);
    await f.staff.mutation(api.registrationOnlineAccess.setOnlineAccess, {
      entitlementId: f.entitlement._id,
      url: LINK,
      notify: false,
    });
    const after = await roster();
    const states = after.page[0]?.onlineAccess.map((access) => access.state);
    expect(states?.sort()).toEqual(["pending", "ready"]);
    const summary = await f.staff.query(
      api.registrationOnlineAccess.sessionOnlineAccess,
      { session: "hsi-skills" }
    );
    expect(summary).toMatchObject({ pending: 1, ready: 1 });
    await expect(
      f.staff.query(api.registrationOnlineAccess.findOnlineAccess, {
        session: "hsi-skills",
        email: "ada@example.test",
      })
    ).rejects.toThrow("more than one hand-pasted link");
  });

  it("rejects links that aren't https", async () => {
    const f = await fixture();
    await Promise.all(
      ["http://otis.hsi.com/x", "otis.hsi.com/x", "", " "].map((url) =>
        expect(
          f.staff.mutation(api.registrationOnlineAccess.setOnlineAccess, {
            entitlementId: f.entitlement._id,
            url,
          })
        ).rejects.toThrow("starting with https://")
      )
    );
    expect(await accessJobs(f)).toEqual([]);
  });

  it("saves the link, shows it as ready, and emails the student once", async () => {
    const f = await fixture();
    const saved = await f.staff.mutation(
      api.registrationOnlineAccess.setOnlineAccess,
      { entitlementId: f.entitlement._id, url: `  ${LINK}  ` }
    );
    expect(saved).toEqual({ result: "sent", url: LINK });
    const entitlement = await f.t.run((ctx) => ctx.db.get(f.entitlement._id));
    expect(entitlement).toMatchObject({ state: "ready", url: LINK });
    expect(entitlement?.accessNotifiedAt).toBeTypeOf("number");
    const [job] = await accessJobs(f);
    expect(job).toMatchObject({
      key: `online-access:${f.entitlement._id}:1`,
      recipient: "ada@example.test",
      subject: "Your HSI online course is ready",
      state: "pending",
    });
    if (!job) {
      throw new Error("No email queued");
    }
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: job._id,
    });
    expect(claimed?.onlineAccess).toMatchObject({
      name: "Ada Lovelace",
      provider: "HSI",
      course: "HSI First Aid, CPR and AED (All Ages) - Blended",
      url: LINK,
    });
    if (!claimed?.onlineAccess) {
      throw new Error("Not an online access email");
    }
    const email = onlineAccessEmail(claimed.onlineAccess, claimed.subject);
    expect(email.subject).toBe("Your HSI online course is ready");
    expect(email.text).toContain(`Start the online course: ${LINK}`);
    expect(email.text).toContain(
      "Please finish it before your skills session on"
    );
    expect(email.text).toContain("Skills session:");
    expect(email.html).toContain(LINK);
    const summary = await f.staff.query(
      api.registrationOnlineAccess.sessionOnlineAccess,
      { session: f.session }
    );
    expect(summary).toMatchObject({ pending: 0, ready: 1 });
  });

  it("lets staff change a link quietly, or re-send it", async () => {
    const f = await fixture();
    await f.staff.mutation(api.registrationOnlineAccess.setOnlineAccess, {
      entitlementId: f.entitlement._id,
      url: LINK,
    });
    const quiet = await f.staff.mutation(
      api.registrationOnlineAccess.setOnlineAccess,
      {
        entitlementId: f.entitlement._id,
        url: `${LINK}-fixed`,
        notify: false,
      }
    );
    expect(quiet.result).toBe("saved");
    expect(await accessJobs(f)).toHaveLength(1);
    const unchanged = await f.staff.mutation(
      api.registrationOnlineAccess.setOnlineAccess,
      {
        entitlementId: f.entitlement._id,
        url: `${LINK}-fixed`,
        notify: false,
      }
    );
    expect(unchanged.result).toBe("unchanged");
    const resent = await f.staff.mutation(
      api.registrationOnlineAccess.setOnlineAccess,
      { entitlementId: f.entitlement._id, url: `${LINK}-fixed` }
    );
    expect(resent.result).toBe("sent");
    const jobs = await accessJobs(f);
    expect(jobs.map((job) => [job.key.split(":").at(-1), job.state])).toEqual([
      ["1", "canceled"],
      ["2", "pending"],
    ]);
    const second = jobs.at(1);
    if (!second) {
      throw new Error("No re-send queued");
    }
    const claimed = await f.t.mutation(internal.registrationMail.claim, {
      id: second._id,
    });
    expect(claimed?.onlineAccess?.url).toBe(`${LINK}-fixed`);
  });

  it("finds a student by session code and email", async () => {
    const f = await fixture();
    const found = await f.staff.query(
      api.registrationOnlineAccess.findOnlineAccess,
      { session: "hsi-skills", email: " ADA@example.test " }
    );
    expect(found).toMatchObject({
      entitlementId: f.entitlement._id,
      state: "pending",
    });
    expect(
      await f.staff.query(api.registrationOnlineAccess.findOnlineAccess, {
        session: "hsi-skills",
        email: "nobody@example.test",
      })
    ).toBeNull();
  });

  it("keeps manual materials out of link banks and code replacement", async () => {
    const f = await fixture();
    await expect(
      f.staff.mutation(api.registrationOperations.addStock, {
        materialId: f.material,
        sessionId: f.session,
        input: LINK,
        preview: false,
      })
    ).rejects.toThrow("Paste each student's link");
    await expect(
      f.staff.mutation(api.registrationOperations.replaceCode, {
        entitlementId: f.entitlement._id,
        reason: "Broken",
      })
    ).rejects.toThrow("pasted by hand");
    await expect(
      f.staff.mutation(api.registrationOperations.saveMaterial, {
        id: f.material,
        title: "HSI online course",
        kind: "keycode",
        archived: false,
      })
    ).rejects.toThrow("can't be switched on or off");
    await expect(
      f.staff.mutation(api.registrationOperations.saveMaterial, {
        title: "Per-session HSI",
        kind: "keycode",
        archived: false,
        perSession: true,
        manualProvider: "HSI",
      })
    ).rejects.toThrow("without per-session banks");
  });

  it("refuses links for canceled registrations", async () => {
    const f = await fixture();
    await f.t.run((ctx) =>
      ctx.db.patch(f.entitlement.seatId, { state: "canceled" })
    );
    await expect(
      f.staff.mutation(api.registrationOnlineAccess.setOnlineAccess, {
        entitlementId: f.entitlement._id,
        url: LINK,
      })
    ).rejects.toThrow("active, paid registration");
  });
});

describe("online access MCP tools", () => {
  async function connect(answers: Record<string, unknown>) {
    const calls: { name: string; args: unknown }[] = [];
    const respond = (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as FunctionReference<"query">);
      calls.push({ name, args });
      const answer = answers[name];
      return Promise.resolve(
        typeof answer === "function" ? answer(args) : (answer ?? null)
      );
    };
    const convex = {
      query: respond,
      mutation: respond,
      action: respond,
    } as unknown as ConvexHttpClient;
    const server = createMcpServer({
      convex,
      actor: { userId: "user1", email: "admin@example.test", label: "Test" },
      siteUrl: "https://example.test",
    });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await server.connect(serverSide);
    const client = new Client({ name: "test", version: "0" });
    await client.connect(clientSide);
    return { client, calls };
  }

  it("sets a link by session code and email, emailing by default", async () => {
    const { client, calls } = await connect({
      "registrationOnlineAccess:findOnlineAccess": { entitlementId: "ent1" },
      "registrationOnlineAccess:setOnlineAccess": { result: "sent", url: LINK },
    });
    const result = await client.callTool({
      name: "set_online_access",
      arguments: {
        session: "hsi-skills",
        email: "Ada@Example.test",
        url: LINK,
      },
    });
    expect(result.isError).toBeFalsy();
    expect(calls).toEqual([
      {
        name: "registrationOnlineAccess:findOnlineAccess",
        args: {
          seatId: undefined,
          session: "hsi-skills",
          email: "ada@example.test",
        },
      },
      {
        name: "registrationOnlineAccess:setOnlineAccess",
        args: { entitlementId: "ent1", url: LINK, notify: true },
      },
    ]);
  });

  it("lists only pending students when asked", async () => {
    const { client } = await connect({
      "registrationOnlineAccess:sessionOnlineAccess": {
        sessionId: "s1",
        title: "HSI class",
        pending: 1,
        ready: 1,
        attendees: [
          { name: "Ada", state: "pending" },
          { name: "Bo", state: "ready" },
        ],
      },
    });
    const result = await client.callTool({
      name: "list_online_access",
      arguments: { session: "hsi-skills", pendingOnly: true },
    });
    expect(result.structuredContent).toMatchObject({
      pending: 1,
      attendees: [{ name: "Ada", state: "pending" }],
    });
  });
});
