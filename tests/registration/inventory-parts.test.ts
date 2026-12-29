import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const DAY = 86_400_000;
const HOUR = 3_600_000;
const BINDER = "3-inch binder";
const LEAK = /binder|"parts"|partOf|completeSets|limitedBy|BIND-3/i;

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

/** A class whose manual counts from stock, plus a binder item on its own. */
async function fixture({
  manuals = 10,
  binders = 10,
  each = 2,
  tuition = 0,
} = {}) {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const user = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
    const student = await ctx.db.insert("users", {
      email: "student@example.test",
      emailVerificationTime: Date.now(),
    });
    const manual = await ctx.db.insert("shopProducts", {
      title: "Lifeguarding Instructor's Manual",
      slug: "instructors-manual",
      description: "The manual.",
      kind: "physical",
      images: [],
      options: [],
      variants: [{ id: "default", options: [], cents: 5000, stock: manuals }],
      active: true,
      archived: false,
      categoryIds: [],
      sortOrder: 1,
      instructorsOnly: false,
      updatedAt: Date.now(),
    });
    const material = await ctx.db.insert("registrationMaterials", {
      title: "Lifeguarding Instructor's Manual",
      kind: "physical",
      version: 1,
      archived: false,
      defaultPrice: 5000,
      inventory: { productId: manual, variantId: "default" },
    });
    const course = await ctx.db.insert("registrationCourses", {
      slug: "lgi",
      title: "Lifeguarding Instructor",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings: {
        tuition,
        materials: [
          {
            id: "manual",
            materialId: material,
            title: "Lifeguarding Instructor's Manual",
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
    const at = (start: number, code: string) => ({
      courseId: course,
      title: "LGI class",
      code,
      publication: "published" as const,
      visibility: "public" as const,
      state: "open" as const,
      capacity: 40,
      reserved: 0,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "first",
          start,
          end: start + HOUR,
          location: "Training center",
          instructions: "Room 2",
          sequence: 0,
        },
      ],
      firstStart: start,
      lastEnd: start + HOUR,
      overrides: {},
      revision: 1,
      instructors: [],
      offerMinutes: 1440,
    });
    const session = await ctx.db.insert(
      "registrationSessions",
      at(Date.now() + DAY, "lgi-class")
    );
    const later = await ctx.db.insert(
      "registrationSessions",
      at(Date.now() + 8 * DAY, "lgi-later")
    );
    return { user, student, manual, material, course, session, later };
  });
  const admin = t.withIdentity({ subject: `${ids.user}|session` });
  const binder = await admin.mutation(api.inventory.createItem, {
    title: BINDER,
    sku: "BIND-3",
    costCents: 425,
    startingCount: binders,
  });
  const f = {
    t,
    ...ids,
    admin,
    binder,
    student: t.withIdentity({ subject: `${ids.student}|session` }),
  };
  if (each) {
    await pack(f, each);
  }
  return f;
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function main(f: Pick<Fixture, "manual">) {
  return { productId: f.manual, variantId: "default" };
}

async function pack(
  f: Pick<Fixture, "admin" | "manual" | "binder">,
  quantity: number
) {
  await f.admin.mutation(api.inventory.setParts, {
    ...main(f),
    parts: quantity
      ? [{ productId: f.binder, variantId: "default", quantity }]
      : [],
  });
}

/** Runs the jobs a mutation queued now, without sending anything later. */
async function settleJobs(f: Fixture) {
  await f.t.finishAllScheduledFunctions(() => vi.advanceTimersByTime(1));
}

function reserve(f: Fixture, email = "student@example.test") {
  return f.t.mutation(api.registration.reserve, {
    courseId: f.course,
    sessionId: f.session,
    requestKey: crypto.randomUUID(),
    purchaser: email,
    purchaserName: "Buyer",
    purchaserPhone: "503-555-0123",
    attendees: [
      {
        name: "Student",
        email,
        phone: "503-555-0123",
        selected: [],
        waived: [],
        answers: [],
      },
    ],
    cancellationPolicy: agreement,
  });
}

/** Available, set aside, and short for the manual and the binder. */
async function counts(f: Fixture) {
  const { items } = await f.admin.query(api.inventory.items, {});
  const row = (id: Id<"shopProducts">) => {
    const item = items.find((x) => x.productId === id);
    return [item?.available, item?.reserved, item?.short];
  };
  return { manual: row(f.manual), binder: row(f.binder) };
}

async function seats(f: Fixture) {
  return await f.t.run((ctx) => ctx.db.query("registrationSeats").collect());
}

async function cancel(f: Fixture, seatId?: Id<"registrationSeats">) {
  const [first] = await seats(f);
  await f.admin.mutation(api.registrationOperations.cancelSeat, {
    seatId: seatId ?? (first?._id as Id<"registrationSeats">),
    reason: "Student asked",
    notify: false,
  });
}

async function handOut(f: Fixture) {
  const entitlement = await f.t.run((ctx) =>
    ctx.db.query("registrationEntitlements").first()
  );
  await f.admin.mutation(api.registrationOperations.fulfillPhysical, {
    entitlementId: entitlement?._id as Id<"registrationEntitlements">,
  });
}

async function startClass(f: Fixture) {
  await f.t.run((ctx) =>
    ctx.db.patch(f.session, { firstStart: Date.now() - 1000 })
  );
}

describe("Items packed with other items", () => {
  it("takes the parts with the item for a registration and returns both on cancellation", async () => {
    const f = await fixture();
    await reserve(f);
    expect(await counts(f)).toEqual({ manual: [9, 1, 0], binder: [8, 2, 0] });
    await cancel(f);
    expect(await counts(f)).toEqual({
      manual: [10, 0, 0],
      binder: [10, 0, 0],
    });
    const log = await f.admin.query(api.inventory.movements, {
      item: { productId: f.binder, variantId: "default" },
      paginationOpts: { cursor: null, numItems: 10 },
    });
    expect(
      log.page.map(({ kind, delta, stock, partOf }) => ({
        kind,
        delta,
        stock,
        partOf,
      }))
    ).toEqual([
      {
        kind: "cancellation",
        delta: 2,
        stock: 10,
        partOf: "Lifeguarding Instructor's Manual",
      },
      {
        kind: "registration",
        delta: -2,
        stock: 8,
        partOf: "Lifeguarding Instructor's Manual",
      },
      { kind: "starting-count", delta: 10, stock: 10, partOf: undefined },
    ]);
  });

  it("returns the parts when an unpaid hold is abandoned or expires", async () => {
    const f = await fixture({ tuition: 5000 });
    const abandoned = await reserve(f);
    expect(await counts(f)).toEqual({ manual: [9, 1, 0], binder: [8, 2, 0] });
    const saved = await f.t.run((ctx) => ctx.db.get(abandoned.orderId));
    await f.t.mutation(api.registration.abandon, {
      orderId: abandoned.orderId,
      requestKey: saved?.requestKey ?? "",
    });
    expect((await counts(f)).binder).toEqual([10, 0, 0]);
    await reserve(f, "second@example.test");
    expect((await counts(f)).binder).toEqual([8, 2, 0]);
    vi.setSystemTime(Date.now() + 3 * HOUR);
    await f.t.mutation(internal.registrationPayments.expire, {});
    expect(await counts(f)).toEqual({
      manual: [10, 0, 0],
      binder: [10, 0, 0],
    });
  });

  it("returns the parts when the material is swapped for another item", async () => {
    const f = await fixture();
    const other = await f.t.run((ctx) =>
      ctx.db.insert("registrationMaterials", {
        title: "Pocket mask",
        kind: "physical",
        version: 1,
        archived: false,
        defaultPrice: 1500,
      })
    );
    await f.admin.mutation(api.inventory.convertMaterial, {
      materialId: other,
      startingCount: 4,
      listed: false,
    });
    await f.t.run(async (ctx) => {
      const course = await ctx.db.get(f.course);
      if (course) {
        await ctx.db.patch(course._id, {
          settings: {
            ...course.settings,
            materials: [
              ...course.settings.materials,
              {
                id: "mask",
                materialId: other,
                title: "Pocket mask",
                policy: "optional",
                cents: 0,
              },
            ],
          },
        });
      }
    });
    await reserve(f);
    const [seat] = await seats(f);
    const seatId = seat?._id as Id<"registrationSeats">;
    const selection = await f.admin.query(
      api.registrationMaterialOrders.selectionState,
      { seatId }
    );
    await f.admin.mutation(api.registrationMaterialOrders.edit, {
      seatId,
      materialIds: [other],
      revision: selection.revision,
      reason: "Swap",
      requestKey: crypto.randomUUID(),
      notify: false,
    });
    expect(await counts(f)).toEqual({
      manual: [10, 0, 0],
      binder: [10, 0, 0],
    });
  });

  it("keeps parts for a class that ran and returns them for one that was canceled", async () => {
    const ran = await fixture();
    await reserve(ran);
    await startClass(ran);
    await ran.t.mutation(internal.inventory.settleStarted, {
      state: "held",
      cursor: null,
    });
    expect(await counts(ran)).toEqual({
      manual: [9, 0, 0],
      binder: [8, 0, 0],
    });
    await cancel(ran);
    expect((await counts(ran)).binder).toEqual([8, 0, 0]);

    const called = await fixture();
    await reserve(called);
    await called.admin.mutation(api.registrationOperations.cancelSession, {
      sessionId: called.session,
      reason: "Pool closed",
      notify: false,
    });
    await startClass(called);
    await called.t.mutation(internal.inventory.settleStarted, {
      state: "held",
      cursor: null,
    });
    expect((await counts(called)).binder).toEqual([8, 2, 0]);
    await cancel(called);
    expect(await counts(called)).toEqual({
      manual: [10, 0, 0],
      binder: [10, 0, 0],
    });
  });

  it("uses up the parts on hand-out", async () => {
    const f = await fixture();
    await reserve(f);
    let bring = await f.admin.query(api.inventory.sessionItems, {
      sessionId: f.session,
    });
    expect(bring.totals[0]?.parts).toEqual([
      { title: BINDER, quantity: 2, short: 0 },
    ]);
    await handOut(f);
    expect(await counts(f)).toEqual({ manual: [9, 0, 0], binder: [8, 0, 0] });
    bring = await f.admin.query(api.inventory.sessionItems, {
      sessionId: f.session,
    });
    expect(bring.totals[0]?.parts).toBeUndefined();
    await cancel(f);
    expect(await counts(f)).toEqual({ manual: [9, 0, 0], binder: [8, 0, 0] });
  });

  it("records a missing part as short without blocking, and fills it from new stock", async () => {
    const f = await fixture({ binders: 1 });
    await reserve(f);
    await reserve(f, "second@example.test");
    expect(await counts(f)).toEqual({ manual: [8, 2, 0], binder: [0, 1, 3] });
    const receive = (delta: number) =>
      f.admin.mutation(api.inventory.adjust, {
        productId: f.binder,
        variantId: "default",
        kind: "received",
        delta,
      });
    await receive(2);
    expect((await counts(f)).binder).toEqual([0, 3, 1]);
    const [first] = await seats(f);
    const firstShort = await f.t.run(async (ctx) =>
      (await ctx.db.query("inventoryHolds").collect()).filter(
        (hold) => hold.seatId === first?._id && hold.state === "short"
      )
    );
    expect(firstShort).toEqual([]);
    await receive(5);
    expect((await counts(f)).binder).toEqual([4, 4, 0]);
    await cancel(f);
    expect((await counts(f)).binder).toEqual([6, 2, 0]);
  });

  it("returns only what a partly short registration took", async () => {
    const f = await fixture({ binders: 1 });
    await reserve(f);
    expect((await counts(f)).binder).toEqual([0, 1, 1]);
    await cancel(f);
    expect(await counts(f)).toEqual({ manual: [10, 0, 0], binder: [1, 0, 0] });
  });

  it("doesn't lose a unit when a partly short part is dropped from an active registration", async () => {
    const f = await fixture({ binders: 1 });
    await reserve(f);
    await pack(f, 0);
    expect(await counts(f)).toEqual({ manual: [9, 1, 0], binder: [1, 0, 0] });
  });

  it("blocks new registrations on a missing part only when the material says to", async () => {
    const f = await fixture({ binders: 1 });
    await f.admin.mutation(api.inventory.setBlockWhenOut, {
      materialId: f.material,
      block: true,
    });
    const refused = await reserve(f).catch((error: Error) => error.message);
    expect(refused).toContain("Lifeguarding Instructor's Manual is out of");
    expect(refused).not.toMatch(LEAK);
    await f.admin.mutation(api.inventory.setBlockWhenOut, {
      materialId: f.material,
      block: false,
    });
    await reserve(f);
    expect((await counts(f)).binder).toEqual([0, 1, 1]);
  });

  it("sets parts aside for items already set aside, but not for ones handed out", async () => {
    const f = await fixture({ each: 0, binders: 100 });
    await reserve(f);
    await handOut(f);
    for (const n of Array.from({ length: 23 }, (_, i) => i)) {
      // biome-ignore lint/performance/noAwaitInLoops: registrations share one count
      await reserve(f, `student${n}@example.test`);
    }
    expect((await counts(f)).binder).toEqual([100, 0, 0]);
    await pack(f, 2);
    await settleJobs(f);
    expect(await counts(f)).toEqual({
      manual: [0, 9, 14],
      binder: [54, 46, 0],
    });
    const emails = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    expect(emails.some((job) => job.subject.includes(BINDER))).toBe(false);
  });

  it("charges new parts on a hand-out that beats the queued update", async () => {
    const f = await fixture({ each: 0, manuals: 30, binders: 100 });
    for (const n of Array.from({ length: 21 }, (_, i) => i)) {
      // biome-ignore lint/performance/noAwaitInLoops: registrations share one count
      await reserve(f, `student${n}@example.test`);
    }
    await pack(f, 2);
    expect((await counts(f)).binder).toEqual([60, 40, 0]);
    const last = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").order("desc").first()
    );
    await f.admin.mutation(api.registrationOperations.fulfillPhysical, {
      entitlementId: last?._id as Id<"registrationEntitlements">,
    });
    expect((await counts(f)).binder).toEqual([58, 40, 0]);
    await settleJobs(f);
    expect((await counts(f)).binder).toEqual([58, 40, 0]);
  });

  it("matches set-aside parts to a changed list and returns what was taken", async () => {
    const f = await fixture();
    await reserve(f);
    await pack(f, 3);
    expect((await counts(f)).binder).toEqual([7, 3, 0]);
    await pack(f, 1);
    expect((await counts(f)).binder).toEqual([9, 1, 0]);
    await handOut(f);
    await pack(f, 5);
    expect((await counts(f)).binder).toEqual([9, 0, 0]);
  });

  it("returns what was taken when canceled before a recipe change reaches it", async () => {
    const f = await fixture();
    await reserve(f);
    await f.t.run(async (ctx) => {
      const product = await ctx.db.get(f.manual);
      await ctx.db.patch(f.manual, {
        variants: product?.variants.map((variant) => ({
          ...variant,
          parts: [{ productId: f.binder, variantId: "default", quantity: 7 }],
        })),
      });
    });
    await cancel(f);
    expect(await counts(f)).toEqual({
      manual: [10, 0, 0],
      binder: [10, 0, 0],
    });
  });

  it("carries parts through a transfer without taking them twice", async () => {
    const f = await fixture();
    await reserve(f);
    const [seat] = await seats(f);
    const moved = await f.admin.mutation(api.registrationTransfers.transfer, {
      seatId: seat?._id as Id<"registrationSeats">,
      sessionId: f.later,
      choice: "keep",
      reason: "Schedule change",
      requestKey: crypto.randomUUID(),
    });
    expect(await counts(f)).toEqual({ manual: [9, 1, 0], binder: [8, 2, 0] });
    await cancel(f, moved.seatId);
    expect((await counts(f)).binder).toEqual([10, 0, 0]);
  });

  it("leaves items without parts, and holds from before parts existed, as they were", async () => {
    const f = await fixture({ each: 0 });
    await reserve(f);
    const [hold, ...others] = await f.t.run((ctx) =>
      ctx.db.query("inventoryHolds").collect()
    );
    expect(others).toEqual([]);
    expect(hold).not.toHaveProperty("quantity");
    expect(hold).not.toHaveProperty("partOf");
    const { items } = await f.admin.query(api.inventory.items, {});
    const row = items.find((item) => item.productId === f.manual);
    expect(row).toMatchObject({ parts: [], partOf: [], reserved: 1 });
    expect(row).not.toHaveProperty("completeSets");
    await cancel(f);
    expect(await counts(f)).toEqual({
      manual: [10, 0, 0],
      binder: [10, 0, 0],
    });
  });

  it("reports complete sets and what limits them", async () => {
    const f = await fixture({ manuals: 10, binders: 7 });
    const { items } = await f.admin.query(api.inventory.items, {});
    expect(items.find((item) => item.productId === f.manual)).toMatchObject({
      parts: [{ title: BINDER, quantity: 2, available: 7 }],
      completeSets: 3,
      limitedBy: [BINDER],
    });
    expect(items.find((item) => item.productId === f.binder)).toMatchObject({
      listed: false,
      costCents: 425,
      sku: "BIND-3",
      partOf: [{ title: "Lifeguarding Instructor's Manual" }],
    });
  });

  it("alerts on low stock for a part on its own", async () => {
    const f = await fixture();
    await f.admin.mutation(api.inventory.setLowStock, {
      productId: f.binder,
      variantId: "default",
      lowStock: 8,
    });
    await reserve(f);
    await settleJobs(f);
    const low = await f.t.run(async (ctx) =>
      (await ctx.db.query("registrationJobs").collect()).filter((job) =>
        job.subject.startsWith("Low stock")
      )
    );
    expect(low.map((job) => job.subject)).toEqual([`Low stock: ${BINDER}`]);
  });

  it("refuses self-references, nesting, repeats, and bad quantities", async () => {
    const f = await fixture();
    const tab = await f.admin.mutation(api.inventory.createItem, {
      title: "Tab set",
      startingCount: 5,
    });
    const item = (productId: Id<"shopProducts">, quantity = 1) => ({
      productId,
      variantId: "default",
      quantity,
    });
    const set = (
      productId: Id<"shopProducts">,
      parts: ReturnType<typeof item>[]
    ) =>
      f.admin.mutation(api.inventory.setParts, {
        productId,
        variantId: "default",
        parts,
      });
    await expect(set(f.manual, [item(f.manual)])).rejects.toThrow("itself");
    await expect(set(f.binder, [item(tab)])).rejects.toThrow("packed with");
    await expect(set(tab, [item(f.manual)])).rejects.toThrow("parts of its");
    await expect(set(tab, [item(f.binder), item(f.binder)])).rejects.toThrow(
      "once"
    );
    await expect(set(tab, [item(f.binder, 0)])).rejects.toThrow("quantity");
    await expect(set(tab, [item(f.binder, 1.5)])).rejects.toThrow("quantity");
    await expect(
      f.student.mutation(api.inventory.setParts, { ...main(f), parts: [] })
    ).rejects.toThrow();
  });

  it("keeps parts through a product save and refuses to stop counting or archive one", async () => {
    const f = await fixture();
    const save = async (
      id: Id<"shopProducts">,
      change: { stock?: number; title?: string }
    ) => {
      const product = await f.t.run((ctx) => ctx.db.get(id));
      if (!product) {
        throw new Error("Missing product");
      }
      const {
        _id,
        _creationTime,
        archived,
        sortOrder,
        updatedAt,
        shopify,
        ...input
      } = product;
      await f.admin.mutation(api.shopAdmin.saveProduct, {
        ...input,
        title: change.title ?? input.title,
        id,
        variants: input.variants.map(({ parts, ...variant }) => ({
          ...variant,
          stock: change.stock,
        })),
      });
    };
    await save(f.manual, { stock: 10, title: "Renamed manual" });
    const saved = await f.t.run((ctx) => ctx.db.get(f.manual));
    expect(saved?.variants[0]?.parts).toEqual([
      { productId: f.binder, variantId: "default", quantity: 2 },
    ]);
    await expect(save(f.binder, {})).rejects.toThrow("Keep tracking stock");
    await expect(
      f.admin.mutation(api.shopAdmin.archiveProduct, {
        id: f.binder,
        archived: true,
      })
    ).rejects.toThrow("packed with this item");
    await expect(
      f.admin.mutation(api.shopAdmin.archiveProduct, {
        id: f.manual,
        archived: true,
      })
    ).rejects.toThrow("Clear its parts");
  });

  it("never shows parts to students or customers", async () => {
    const f = await fixture({ binders: 1 });
    const order = await reserve(f);
    const saved = await f.t.run((ctx) => ctx.db.get(order.orderId));
    const access = {
      orderId: order.orderId,
      requestKey: saved?.requestKey ?? "",
    };
    const page = { paginationOpts: { cursor: null, numItems: 10 } };
    const [seat] = await seats(f);
    const seatId = seat?._id as Id<"registrationSeats">;
    const cart = [{ ...main(f), quantity: 1 }];
    const seen = {
      order,
      detail: await f.t.query(api.registration.detail, { slug: "lgi" }),
      session: await f.t.query(api.registration.detail, { code: "lgi-class" }),
      discover: await f.t.query(api.registration.discover, page),
      catalog: await f.t.query(api.registration.publicCatalog, {}),
      sessions: await f.t.query(api.registration.publicCourseSessions, {
        courseId: f.course,
      }),
      upcoming: await f.t.query(api.registration.upcomingClasses, {
        slugs: ["lgi"],
        keywords: [],
      }),
      review: await f.t.query(api.registrationPortal.review, access),
      status: await f.t.query(api.registrationPortal.status, access),
      portal: await f.student.query(api.registrationPortal.registrations, page),
      orders: await f.student.query(api.registrationPortal.orders, page),
      materials: await f.student.query(api.registrationPortal.materials, {
        seatId,
        ...page,
      }),
      shop: await f.t.query(api.shop.catalog, {}),
      product: await f.t.query(api.shop.product, {
        slug: "instructors-manual",
      }),
      hidden: await f.t.query(api.shop.product, { slug: "3-inch-binder" }),
      quote: await f.t.query(api.shop.quote, { items: cart }),
      sitemap: await f.t.query(api.shop.sitemap, {}),
      myOrders: await f.student.query(api.shop.myOrders, {}),
    };
    expect(seen.product).toMatchObject({ slug: "instructors-manual" });
    expect(seen.hidden).toBeNull();
    expect(seen.review?.seats).toHaveLength(1);
    expect(seen.portal.page).toHaveLength(1);
    expect(JSON.stringify(seen)).not.toMatch(LEAK);
    const refused = await f.student
      .query(api.inventory.items, {})
      .catch((error: Error) => error.message);
    expect(refused).not.toMatch(LEAK);
  });

  it("keeps parts out of every email a student gets", async () => {
    const f = await fixture({ binders: 1 });
    await reserve(f);
    await settleJobs(f);
    await cancel(f);
    const emails = await f.t.run((ctx) =>
      ctx.db.query("registrationJobs").collect()
    );
    const student = emails.filter(
      (job) => job.recipient === "student@example.test"
    );
    expect(student.length).toBeGreaterThan(0);
    expect(JSON.stringify(student)).not.toMatch(LEAK);
    expect(emails.some((job) => job.subject.includes(BINDER))).toBe(true);
  });
});
