import type { FunctionReference } from "convex/server";
import { convexTest } from "convex-test";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import { hash } from "../../convex/registrationHelpers";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { HANDOFF_COOKIE } from "../../shared/registration/handoff";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const LINK = "https://otis.hsi.com/student/abc123";
const SITE = "https://site.test";
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/u;

const backend = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/lib/registration-handoff", async (original) => ({
  ...(await original<typeof import("@/lib/registration-handoff")>()),
  backend: () => backend.current,
}));

afterEach(() => {
  vi.useRealTimers();
});

function token(seed: string) {
  return seed.padEnd(43, "x").slice(0, 43);
}

async function fixture() {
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
    const course = await ctx.db.insert("registrationCourses", {
      slug: "hsi-first-aid",
      title: "HSI First Aid, CPR and AED",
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
      title: "HSI First Aid, CPR and AED",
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
          location: "100 Main St, Vancouver, WA",
          instructions: "Park in the back lot",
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
    return { admin, course, session };
  });
  const staff = t.withIdentity({ subject: `${ids.admin}|session` });
  const checkout = async (
    purchaser: string,
    attendee: string,
    caller: typeof t | typeof staff = t
  ) => {
    const requestKey = crypto.randomUUID();
    const order = await caller.mutation(api.registration.reserve, {
      courseId: ids.course,
      sessionId: ids.session,
      requestKey,
      purchaser,
      purchaserName: "Buyer",
      purchaserPhone: "503-555-0123",
      attendees: [
        {
          name: attendee,
          email: `${attendee.toLowerCase()}@example.test`,
          selected: [],
          waived: [],
          phone: "503-555-0123",
          answers: [],
        },
      ],
      cancellationPolicy: agreement,
      ...(caller === t
        ? {}
        : {
            admin: {
              overbook: false,
              reason: "Phone booking",
              payment: "unpaid" as const,
            },
          }),
    });
    expect(order.status).toBe("settled");
    return { orderId: order.orderId, requestKey };
  };
  return { t, staff, checkout };
}

type Fixture = Awaited<ReturnType<typeof fixture>>;

async function readyLink(f: Fixture, orderId: Id<"registrationOrders">) {
  const entitlement = await f.t.run(async (ctx) => {
    const seat = await ctx.db
      .query("registrationSeats")
      .withIndex("by_orderId", (q) => q.eq("orderId", orderId))
      .first();
    return seat
      ? await ctx.db
          .query("registrationEntitlements")
          .withIndex("by_seatId", (q) => q.eq("seatId", seat._id))
          .first()
      : null;
  });
  if (!entitlement) {
    throw new Error("Fixture did not grant the online course");
  }
  await f.staff.mutation(api.registrationOnlineAccess.setOnlineAccess, {
    entitlementId: entitlement._id,
    url: LINK,
    notify: false,
  });
  return entitlement._id;
}

describe("order hand-off tokens", () => {
  it("issues a hashed, expiring token for a guest's $0 order", async () => {
    const f = await fixture();
    const order = await f.checkout("buyer@example.test", "Ada");
    const issued = await f.t.mutation(api.registrationHandoff.issue, {
      ...order,
      token: token("a"),
    });
    expect(issued?.expiresAt).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect(issued?.expiresAt).toBeLessThanOrEqual(Date.now() + 60 * 60_000);
    const rows = await f.t.run((ctx) =>
      ctx.db.query("registrationHandoffs").collect()
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.tokenHash).toBe(await hash(token("a")));
    expect(JSON.stringify(rows)).not.toContain(token("a"));
  });

  it("opens only that order, with class details, materials and links", async () => {
    const f = await fixture();
    const order = await f.checkout("buyer@example.test", "Ada");
    const entitlement = await readyLink(f, order.orderId);
    await f.t.mutation(api.registrationHandoff.issue, {
      ...order,
      token: token("a"),
    });
    const view = await f.t.mutation(api.registrationHandoff.open, {
      orderId: order.orderId,
      token: token("a"),
    });
    expect(view).toMatchObject({
      id: order.orderId,
      status: "settled",
      seats: [
        {
          name: "Ada",
          email: "ada@example.test",
          state: "active",
          meetings: [{ instructions: "Park in the back lot" }],
          materials: [
            { id: entitlement, state: "ready", manualProvider: "HSI" },
          ],
        },
      ],
    });
    const url = await f.t.mutation(api.registrationHandoff.accessMaterial, {
      orderId: order.orderId,
      token: token("a"),
      id: entitlement,
    });
    expect(url).toBe(LINK);
    const opened = await f.t.run((ctx) => ctx.db.get(entitlement));
    expect(opened?.accessCount).toBe(1);
    const [row] = await f.t.run((ctx) =>
      ctx.db.query("registrationHandoffs").collect()
    );
    expect(row?.uses).toBe(1);
    expect(row?.firstUsedAt).toBeTypeOf("number");
  });

  it("can't read or open materials of another order", async () => {
    const f = await fixture();
    const mine = await f.checkout("buyer@example.test", "Ada");
    const theirs = await f.checkout("other@example.test", "Grace");
    const theirMaterial = await readyLink(f, theirs.orderId);
    await f.t.mutation(api.registrationHandoff.issue, {
      ...mine,
      token: token("a"),
    });
    expect(
      await f.t.mutation(api.registrationHandoff.open, {
        orderId: theirs.orderId,
        token: token("a"),
      })
    ).toBeNull();
    expect(
      await f.t.mutation(api.registrationHandoff.accessMaterial, {
        orderId: mine.orderId,
        token: token("a"),
        id: theirMaterial,
      })
    ).toBeNull();
  });

  it("refuses unknown, expired and revoked tokens", async () => {
    const f = await fixture();
    const order = await f.checkout("buyer@example.test", "Ada");
    const open = (value: string) =>
      f.t.mutation(api.registrationHandoff.open, {
        orderId: order.orderId,
        token: value,
      });
    expect(await open(token("a"))).toBeNull();
    expect(await open("not-a-token")).toBeNull();
    await f.t.mutation(api.registrationHandoff.issue, {
      ...order,
      token: token("a"),
    });
    await f.t.mutation(api.registrationHandoff.issue, {
      ...order,
      token: token("b"),
    });
    expect(await open(token("a"))).toBeNull();
    expect(await open(token("b"))).not.toBeNull();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 60 * 60_000 + 1);
    expect(await open(token("b"))).toBeNull();
    vi.useRealTimers();
    await f.t.mutation(api.registrationHandoff.issue, {
      ...order,
      token: token("c"),
    });
    await f.t.mutation(api.registrationHandoff.revoke, {
      orderId: order.orderId,
      token: token("c"),
    });
    expect(await open(token("c"))).toBeNull();
  });

  it("won't issue without the checkout key, for staff bookings, or late", async () => {
    const f = await fixture();
    const order = await f.checkout("buyer@example.test", "Ada");
    expect(
      await f.t.mutation(api.registrationHandoff.issue, {
        orderId: order.orderId,
        requestKey: crypto.randomUUID(),
        token: token("a"),
      })
    ).toBeNull();
    // A staff booking's key travels in the payment-request email.
    const booked = await f.checkout("buyer@example.test", "Grace", f.staff);
    expect(
      await f.t.mutation(api.registrationHandoff.issue, {
        ...booked,
        token: token("b"),
      })
    ).toBeNull();
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 31 * 60_000);
    expect(
      await f.t.mutation(api.registrationHandoff.issue, {
        ...order,
        token: token("c"),
      })
    ).toBeNull();
  });

  it("rate-limits issuing", async () => {
    const f = await fixture();
    const order = await f.checkout("buyer@example.test", "Ada");
    await ["a", "b", "c", "d", "e"].reduce(async (before, seed) => {
      await before;
      await f.t.mutation(api.registrationHandoff.issue, {
        ...order,
        token: token(seed),
      });
    }, Promise.resolve());
    await expect(
      f.t.mutation(api.registrationHandoff.issue, {
        ...order,
        token: token("f"),
      })
    ).rejects.toThrow("Too many attempts");
  });
});

describe("hand-off routes", () => {
  async function routes(f: Fixture) {
    backend.current = {
      mutation: (
        ref: FunctionReference<"mutation">,
        args: Record<string, unknown>
      ) => f.t.mutation(ref, args),
    };
    return {
      handoff: await import("../../app/api/registration/handoff/route"),
      material: await import(
        "../../app/api/registration/handoff/material/route"
      ),
    };
  }
  const request = (
    path: string,
    init: { method?: string; body?: unknown; cookie?: string } = {}
  ) =>
    new NextRequest(`${SITE}${path}`, {
      method: init.method ?? "GET",
      headers: {
        origin: SITE,
        "content-type": "application/json",
        ...(init.cookie ? { cookie: init.cookie } : {}),
      },
      ...(init.body ? { body: JSON.stringify(init.body) } : {}),
    });

  it("sets an HttpOnly, Secure, SameSite=Lax cookie only for the checkout browser", async () => {
    const f = await fixture();
    const { handoff, material } = await routes(f);
    const order = await f.checkout("buyer@example.test", "Ada");
    const entitlement = await readyLink(f, order.orderId);
    const issued = await handoff.POST(
      request("/api/registration/handoff", {
        method: "POST",
        body: { orderId: order.orderId, requestKey: order.requestKey },
      })
    );
    expect(issued.status).toBe(200);
    const setCookie = issued.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain(`${HANDOFF_COOKIE}=${order.orderId}.`);
    const attributes = setCookie.toLowerCase();
    expect(attributes).toContain("httponly");
    expect(attributes).toContain("secure");
    expect(attributes).toContain("samesite=lax");
    expect(attributes).toContain("max-age=3600");
    const cookie = setCookie.split(";")[0] ?? "";
    expect(cookie.split(".")[1]).toMatch(TOKEN_PATTERN);

    const opened = await handoff.GET(
      request("/api/registration/handoff", { cookie })
    );
    expect(opened.status).toBe(200);
    expect(await opened.json()).toMatchObject({ id: order.orderId });
    const link = await material.POST(
      request("/api/registration/handoff/material", {
        method: "POST",
        cookie,
        body: { material: entitlement },
      })
    );
    expect(await link.json()).toEqual({ url: LINK });

    const other = await f.checkout("other@example.test", "Grace");
    const otherTab = await handoff.GET(
      request(`/api/registration/handoff?order=${other.orderId}`, { cookie })
    );
    expect(otherTab.status).toBe(401);
    expect(otherTab.headers.get("set-cookie")).toBeNull();
    const sameTab = await handoff.GET(
      request(`/api/registration/handoff?order=${order.orderId}`, { cookie })
    );
    expect(sameTab.status).toBe(200);

    // A forwarded success link arrives in a browser with no cookie.
    const forwarded = await handoff.GET(request("/api/registration/handoff"));
    expect(forwarded.status).toBe(401);
    const guessed = await handoff.GET(
      request("/api/registration/handoff", {
        cookie: `${HANDOFF_COOKIE}=${order.orderId}.${token("z")}`,
      })
    );
    expect(guessed.status).toBe(401);
    expect(guessed.headers.get("set-cookie")).toContain(`${HANDOFF_COOKIE}=;`);
  });

  it("refuses cross-origin issue requests and forgets on delete", async () => {
    const f = await fixture();
    const { handoff } = await routes(f);
    const order = await f.checkout("buyer@example.test", "Ada");
    const crossSite = await handoff.POST(
      new NextRequest(`${SITE}/api/registration/handoff`, {
        method: "POST",
        headers: { origin: "https://evil.test" },
        body: JSON.stringify(order),
      })
    );
    expect(crossSite.status).toBe(403);
    const issued = await handoff.POST(
      request("/api/registration/handoff", { method: "POST", body: order })
    );
    const cookie = (issued.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    await handoff.DELETE(
      request("/api/registration/handoff", { method: "DELETE", cookie })
    );
    const after = await handoff.GET(
      request("/api/registration/handoff", { cookie })
    );
    expect(after.status).toBe(401);
  });

  it("keeps the cookie when the server can't record a forgotten order", async () => {
    const { handoff } = await routes(await fixture());
    backend.current = {
      mutation: () => Promise.reject(new Error("offline")),
    };
    const cookie = `${HANDOFF_COOKIE}=order1.${token("a")}`;
    const response = await handoff.DELETE(
      request("/api/registration/handoff", { method: "DELETE", cookie })
    );
    expect(response.status).toBe(503);
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("forgets the order on screen, not a newer one from another tab", async () => {
    const f = await fixture();
    const { handoff } = await routes(f);
    const path = "/api/registration/handoff";
    const post = (body: unknown) =>
      handoff.POST(request(path, { method: "POST", body }));
    const shown = await f.checkout("buyer@example.test", "Ada");
    await post(shown);
    const newer = await f.checkout("buyer@example.test", "Grace");
    const issued = await post(newer);
    const cookie = (issued.headers.get("set-cookie") ?? "").split(";")[0] ?? "";
    const response = await handoff.DELETE(
      request(path, { method: "DELETE", cookie, body: shown })
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBeNull();
    expect((await post(shown)).status).not.toBe(200);
    expect((await handoff.GET(request(path, { cookie }))).status).toBe(200);
  });
});
