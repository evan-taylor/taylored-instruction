import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const DAY = 86_400_000;

async function fixture({ stock = 5, tuition = 0, linked = true } = {}) {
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
    const product = await ctx.db.insert("shopProducts", {
      title: "Pocket mask",
      slug: "pocket-mask",
      description: "",
      kind: "physical",
      images: [],
      options: [],
      variants: [
        { id: "default", options: [], cents: 1500, costCents: 400, stock },
      ],
      active: false,
      archived: false,
      categoryIds: [],
      sortOrder: 1,
      instructorsOnly: false,
      updatedAt: Date.now(),
    });
    const material = await ctx.db.insert("registrationMaterials", {
      title: "Pocket mask",
      kind: "physical",
      version: 1,
      archived: false,
      defaultPrice: 1500,
      inventory: linked
        ? { productId: product, variantId: "default" }
        : undefined,
    });
    const course = await ctx.db.insert("registrationCourses", {
      slug: "bls",
      title: "BLS",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings: {
        tuition,
        materials: [
          {
            id: "mask",
            materialId: material,
            title: "Pocket mask",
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
      title: "BLS class",
      code: "bls-class",
      publication: "published",
      visibility: "public",
      state: "open",
      capacity: 10,
      reserved: 0,
      timeZone: "America/Los_Angeles",
      meetings: [
        {
          id: "first",
          start: Date.now() + DAY,
          end: Date.now() + DAY + 3_600_000,
          location: "Training center",
          instructions: "Room 2",
          sequence: 0,
        },
      ],
      firstStart: Date.now() + DAY,
      lastEnd: Date.now() + DAY + 3_600_000,
      overrides: {},
      revision: 1,
      instructors: [instructor],
      offerMinutes: 1440,
    });
    return { admin, instructor, product, material, course, session };
  });
  return {
    t,
    ...ids,
    admin: t.withIdentity({ subject: `${ids.admin}|session` }),
    instructor: t.withIdentity({ subject: `${ids.instructor}|session` }),
  };
}
type Fixture = Awaited<ReturnType<typeof fixture>>;

function reserve(f: Fixture, email = "student@example.test") {
  return f.t.mutation(api.registration.reserve, {
    courseId: f.course,
    sessionId: f.session,
    requestKey: crypto.randomUUID(),
    purchaser: "buyer@example.test",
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

async function stockOf(f: Fixture) {
  const product = await f.t.run((ctx) => ctx.db.get(f.product));
  return product?.variants[0]?.stock;
}

function holds(f: Fixture) {
  return f.t.run((ctx) => ctx.db.query("inventoryHolds").collect());
}

function movements(f: Fixture) {
  return f.t.run((ctx) =>
    ctx.db
      .query("inventoryMovements")
      .collect()
      .then((rows) => rows.map((row) => ({ kind: row.kind, delta: row.delta })))
  );
}

async function onlySeat(f: Fixture) {
  const seat = await f.t.run((ctx) =>
    ctx.db.query("registrationSeats").first()
  );
  if (!seat) {
    throw new Error("Missing seat");
  }
  return seat;
}

describe("Unified physical inventory", () => {
  it("takes a unit for a registration and gives it back on cancellation before class", async () => {
    const f = await fixture();
    await reserve(f);
    expect(await stockOf(f)).toBe(4);
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["held"]);
    const seat = await onlySeat(f);
    await f.admin.mutation(api.registrationOperations.cancelSeat, {
      seatId: seat._id,
      reason: "Student asked",
      notify: false,
    });
    expect(await stockOf(f)).toBe(5);
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["released"]);
    expect(await movements(f)).toEqual([
      { kind: "registration", delta: -1 },
      { kind: "cancellation", delta: 1 },
    ]);
  });

  it("holds stock during checkout and releases it when checkout is abandoned", async () => {
    const f = await fixture({ tuition: 5000 });
    const order = await reserve(f);
    expect(order.status).toBe("hold");
    expect(await stockOf(f)).toBe(4);
    const saved = await f.t.run((ctx) => ctx.db.get(order.orderId));
    await f.t.mutation(api.registration.abandon, {
      orderId: order.orderId,
      requestKey: saved?.requestKey ?? "",
    });
    expect(await stockOf(f)).toBe(5);
  });

  it("keeps the unit when the class already started", async () => {
    const f = await fixture();
    await reserve(f);
    await f.t.run((ctx) =>
      ctx.db.patch(f.session, { firstStart: Date.now() - 1000 })
    );
    const seat = await onlySeat(f);
    await f.admin.mutation(api.registrationOperations.cancelSeat, {
      seatId: seat._id,
      reason: "No show",
      notify: false,
    });
    expect(await stockOf(f)).toBe(4);
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["consumed"]);
  });

  it("never blocks a student when out of stock, flags the shortage, and fills it on restock", async () => {
    const f = await fixture({ stock: 0 });
    await reserve(f);
    expect(await stockOf(f)).toBe(0);
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["short"]);
    const scheduled = await f.t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect()
    );
    expect(scheduled.some((job) => job.name.includes("shortageAlert"))).toBe(
      true
    );
    let data = await f.admin.query(api.inventory.items, {});
    expect(data.items[0]).toMatchObject({ available: 0, short: 1 });
    await f.admin.mutation(api.inventory.adjust, {
      productId: f.product,
      variantId: "default",
      kind: "received",
      delta: 3,
      note: "Received 3 from distributor",
    });
    expect(await stockOf(f)).toBe(2);
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["held"]);
    data = await f.admin.query(api.inventory.items, {});
    expect(data.items[0]).toMatchObject({
      available: 2,
      reserved: 1,
      onHand: 3,
      short: 0,
      costCents: 400,
      listed: false,
    });
  });

  it("refuses public registrations when the material blocks on empty stock", async () => {
    const f = await fixture({ stock: 0 });
    await f.admin.mutation(api.inventory.setBlockWhenOut, {
      materialId: f.material,
      block: true,
    });
    await expect(reserve(f)).rejects.toThrow("out of stock");
    expect(await holds(f)).toEqual([]);
  });

  it("consumes the unit on handoff so it leaves the reserved count", async () => {
    const f = await fixture();
    await reserve(f);
    const entitlement = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").first()
    );
    if (!entitlement) {
      throw new Error("Missing entitlement");
    }
    let bring = await f.instructor.query(api.inventory.sessionItems, {
      sessionId: f.session,
    });
    expect(bring.totals).toEqual([
      { title: "Pocket mask", owed: 1, handedOut: 0, short: 0 },
    ]);
    await f.admin.mutation(api.registrationOperations.fulfillPhysical, {
      entitlementId: entitlement._id,
    });
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["consumed"]);
    const data = await f.admin.query(api.inventory.items, {});
    expect(data.items[0]).toMatchObject({
      available: 4,
      reserved: 0,
      onHand: 4,
    });
    bring = await f.instructor.query(api.inventory.sessionItems, {
      sessionId: f.session,
    });
    expect(bring.attendees[0]?.items).toEqual([
      { title: "Pocket mask", handedOut: true, short: false },
    ]);
  });

  it("converts an unlinked material and sets units aside for paid upcoming attendees", async () => {
    const f = await fixture({ linked: false });
    await reserve(f);
    expect(await holds(f)).toEqual([]);
    const productId = await f.admin.mutation(api.inventory.convertMaterial, {
      materialId: f.material,
      startingCount: 10,
      costCents: 250,
      listed: false,
    });
    const product = await f.t.run((ctx) => ctx.db.get(productId));
    expect(product).toMatchObject({ kind: "physical", active: false });
    expect(product?.variants[0]).toMatchObject({ stock: 9, costCents: 250 });
    const data = await f.admin.query(api.inventory.items, {});
    const item = data.items.find((row) => row.productId === productId);
    expect(item).toMatchObject({ onHand: 10, reserved: 1, available: 9 });
    expect(data.materials[0]?.linked?.productId).toBe(productId);
  });

  it("logs product editor stock edits and low-stock alerts", async () => {
    const f = await fixture();
    await f.admin.mutation(api.inventory.setLowStock, {
      productId: f.product,
      variantId: "default",
      lowStock: 4,
    });
    await reserve(f);
    const scheduled = await f.t.run((ctx) =>
      ctx.db.system.query("_scheduled_functions").collect()
    );
    expect(scheduled.some((job) => job.name.includes("lowStockAlert"))).toBe(
      true
    );
    const product = await f.t.run((ctx) => ctx.db.get(f.product));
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
      id: _id,
      variants: input.variants.map((variant) => ({
        ...variant,
        stock: 20,
        lowStock: undefined,
      })),
      stockSeen: [{ id: "default", stock: 4 }],
    });
    expect(await stockOf(f)).toBe(20);
    const saved = await f.t.run((ctx) => ctx.db.get(f.product));
    expect(saved?.variants[0]?.lowStock).toBe(4);
    expect((await movements(f)).at(-1)).toEqual({
      kind: "adjustment",
      delta: 16,
    });
  });

  it("settles units once the class date passes, so a later cancellation keeps them", async () => {
    const f = await fixture();
    await reserve(f);
    await f.t.run((ctx) =>
      ctx.db.patch(f.session, { firstStart: Date.now() - 1000 })
    );
    await f.t.mutation(internal.inventory.settleStarted, {
      state: "held",
      cursor: null,
    });
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["consumed"]);
    await f.t.run((ctx) =>
      ctx.db.patch(f.session, {
        state: "canceled",
        firstStart: Date.now() + DAY,
      })
    );
    const seat = await onlySeat(f);
    await f.admin.mutation(api.registrationOperations.cancelSeat, {
      seatId: seat._id,
      reason: "Session canceled afterwards",
      notify: false,
    });
    expect(await stockOf(f)).toBe(4);
    const data = await f.admin.query(api.inventory.items, {});
    expect(data.items[0]).toMatchObject({ reserved: 0, available: 4 });
  });

  it("leaves units returnable when the class was canceled before it ran", async () => {
    const f = await fixture();
    await reserve(f);
    await f.t.run((ctx) =>
      ctx.db.patch(f.session, {
        state: "canceled",
        firstStart: Date.now() - 1000,
      })
    );
    await f.t.mutation(internal.inventory.settleStarted, {
      state: "held",
      cursor: null,
    });
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["held"]);
    const seat = await onlySeat(f);
    await f.admin.mutation(api.registrationOperations.cancelSeat, {
      seatId: seat._id,
      reason: "Class canceled",
      notify: false,
    });
    expect(await stockOf(f)).toBe(5);
    expect((await holds(f)).map((hold) => hold.state)).toEqual(["released"]);
  });

  it("carries a handed-out item through a transfer without taking another unit", async () => {
    const f = await fixture();
    await reserve(f);
    const entitlement = await f.t.run((ctx) =>
      ctx.db.query("registrationEntitlements").first()
    );
    if (!entitlement) {
      throw new Error("Missing entitlement");
    }
    await f.admin.mutation(api.registrationOperations.fulfillPhysical, {
      entitlementId: entitlement._id,
    });
    const later = await f.t.run(async (ctx) => {
      const session = await ctx.db.get(f.session);
      if (!session) {
        throw new Error("Missing session");
      }
      const { _id, _creationTime, ...rest } = session;
      return ctx.db.insert("registrationSessions", {
        ...rest,
        code: "bls-later",
        reserved: 0,
        firstStart: rest.firstStart + 7 * DAY,
        lastEnd: rest.lastEnd + 7 * DAY,
        meetings: rest.meetings.map((meeting) => ({
          ...meeting,
          start: meeting.start + 7 * DAY,
          end: meeting.end + 7 * DAY,
        })),
      });
    });
    const seat = await onlySeat(f);
    const moved = await f.admin.mutation(api.registrationTransfers.transfer, {
      seatId: seat._id,
      sessionId: later,
      choice: "keep",
      reason: "Schedule change",
      requestKey: crypto.randomUUID(),
    });
    expect(await stockOf(f)).toBe(4);
    const after = await holds(f);
    expect(after.map((hold) => [hold.seatId, hold.state])).toEqual([
      [moved.seatId, "consumed"],
    ]);
  });

  it("refuses to stop tracking a variant a material counts from", async () => {
    const f = await fixture();
    const product = await f.t.run((ctx) => ctx.db.get(f.product));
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
    await expect(
      f.admin.mutation(api.shopAdmin.saveProduct, {
        ...input,
        id: _id,
        variants: input.variants.map((variant) => ({
          ...variant,
          stock: undefined,
        })),
      })
    ).rejects.toThrow("Keep tracking stock");
    expect(await stockOf(f)).toBe(5);
  });

  it("keeps inventory admin-only", async () => {
    const f = await fixture();
    await expect(f.instructor.query(api.inventory.items, {})).rejects.toThrow();
    await expect(
      f.instructor.mutation(api.inventory.adjust, {
        productId: f.product,
        variantId: "default",
        kind: "received",
        delta: 1,
      })
    ).rejects.toThrow();
  });
});
