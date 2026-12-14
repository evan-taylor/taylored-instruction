import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api, internal } from "../../convex/_generated/api";
import type { Id } from "../../convex/_generated/dataModel";
import schema from "../../convex/schema";
import { ADMIN_EMAILS } from "../../shared/adminEmails";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const admin = await ctx.db.insert("users", {
      email: ADMIN_EMAILS[0],
      emailVerificationTime: Date.now(),
    });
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
      settings: {
        tuition: 0,
        materials: [
          {
            id: "code",
            materialId: material,
            title: "Code",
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
      title: "Test class",
      code: "test-stable-code",
      publication: "published",
      visibility: "public",
      state: "open",
      capacity: 3,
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
      instructors: [],
      offerMinutes: 1440,
    });
    return { admin, material, course, session };
  });
  const admin = t.withIdentity({ subject: `${ids.admin}|session` });
  await t.mutation(api.registration.reserve, {
    courseId: ids.course,
    sessionId: ids.session,
    requestKey: crypto.randomUUID(),
    purchaser: "buyer@example.test",
    purchaserName: "Buyer",
    purchaserPhone: "503-555-0123",
    attendees: [
      {
        name: "Student",
        email: "student@example.test",
        selected: [],
        waived: [],
        phone: "503-555-0123",
        answers: [],
      },
    ],
    cancellationPolicy: agreement,
  });
  await admin.mutation(api.registrationOperations.addStock, {
    materialId: ids.material,
    input: [
      "https://codes.example.test/first",
      "https://codes.example.test/second",
      "https://codes.example.test/third",
    ].join("\n"),
    preview: false,
  });
  await t.mutation(internal.registrationOperations.restock, {
    materialId: ids.material,
  });
  const entitlement = await t.run((ctx) =>
    ctx.db.query("registrationEntitlements").first()
  );
  if (!entitlement?.codeId) {
    throw new Error("Fixture did not assign a code");
  }
  return { t, ...ids, staff: admin, entitlement };
}

function replacementState(
  f: Awaited<ReturnType<typeof fixture>>,
  oldCodeId: Id<"registrationCodes">
) {
  return f.t.run(async (ctx) => {
    const entitlement = await ctx.db.get(f.entitlement._id);
    const jobs = await ctx.db.query("registrationJobs").collect();
    return {
      entitlement,
      newCode: entitlement?.codeId
        ? await ctx.db.get(entitlement.codeId)
        : null,
      oldCode: await ctx.db.get(oldCodeId),
      material: await ctx.db.get(f.material),
      jobs: jobs.filter(
        (job) =>
          job.seatId === f.entitlement.seatId ||
          job.entitlementId === f.entitlement._id ||
          job.key.includes(f.entitlement._id)
      ),
    };
  });
}

describe("Keycode replacement", () => {
  it("swaps the code silently, retires the old code, and queues no email when notify is false", async () => {
    const f = await fixture();
    const oldCodeId = f.entitlement.codeId as Id<"registrationCodes">;
    const before = await replacementState(f, oldCodeId);
    await f.staff.mutation(api.registrationOperations.replaceCode, {
      entitlementId: f.entitlement._id,
      reason: "Class re-setup",
      notify: false,
    });
    const after = await replacementState(f, oldCodeId);
    expect(after.jobs).toHaveLength(before.jobs.length);
    expect(after.jobs.map((job) => job._id)).toEqual(
      before.jobs.map((job) => job._id)
    );
    expect(after.newCode?._id).not.toBe(oldCodeId);
    expect(after.entitlement?.url).toBe(after.newCode?.url);
    expect(after.entitlement?.url).not.toBe(f.entitlement.url);
    expect(after.newCode?.state).toBe("assigned");
    expect(after.oldCode?.state).toBe("retired");
    expect(after.oldCode?.entitlementId).toBeUndefined();
    expect(after.material?.assignedCount).toBe(1);
    expect(after.material?.availableCount).toBe(1);
    expect(after.material?.retiredCount).toBe(1);
    await expect(
      f.staff.mutation(api.registrationOperations.manageCode, {
        codeId: oldCodeId,
        entitlementId: f.entitlement._id,
        reason: "Reuse",
      })
    ).rejects.toThrow("Only unused codes");
    await expect(
      f.staff.mutation(api.registrationOperations.restoreCode, {
        codeId: oldCodeId,
        reason: "Reuse",
      })
    ).rejects.toThrow("cannot be restored");
  });

  it("queues exactly one replacement email when notify is true or omitted", async () => {
    const f = await fixture();
    const oldCodeId = f.entitlement.codeId as Id<"registrationCodes">;
    const before = await replacementState(f, oldCodeId);
    await f.staff.mutation(api.registrationOperations.replaceCode, {
      entitlementId: f.entitlement._id,
      reason: "Lost code",
      notify: true,
    });
    const after = await replacementState(f, oldCodeId);
    const added = after.jobs.filter(
      (job) => !before.jobs.some((prior) => prior._id === job._id)
    );
    expect(added).toHaveLength(1);
    expect(added[0]?.subject).toBe("Your replacement course code is ready");
    expect(after.oldCode?.state).toBe("retired");
    const secondOld = after.newCode?._id as Id<"registrationCodes">;
    await f.staff.mutation(api.registrationOperations.replaceCode, {
      entitlementId: f.entitlement._id,
      reason: "Lost again",
    });
    const final = await replacementState(f, secondOld);
    expect(final.jobs).toHaveLength(after.jobs.length + 1);
    expect(final.oldCode?.state).toBe("retired");
    expect(final.material?.retiredCount).toBe(2);
    expect(final.material?.availableCount).toBe(0);
    expect(final.material?.assignedCount).toBe(1);
  });

  it("retires an assigned code only once its seat is canceled, without email", async () => {
    const f = await fixture();
    const codeId = f.entitlement.codeId as Id<"registrationCodes">;
    await expect(
      f.staff.mutation(api.registrationOperations.manageCode, {
        codeId,
        reason: "Test seat",
      })
    ).rejects.toThrow("only when their seat is canceled");
    await f.t.run((ctx) =>
      ctx.db.patch(f.entitlement.seatId, { state: "canceled" })
    );
    const before = await replacementState(f, codeId);
    await f.staff.mutation(api.registrationOperations.manageCode, {
      codeId,
      reason: "Test seat",
    });
    const after = await replacementState(f, codeId);
    expect(after.jobs.map((job) => job._id)).toEqual(
      before.jobs.map((job) => job._id)
    );
    expect(after.oldCode?.state).toBe("retired");
    expect(after.oldCode?.entitlementId).toBeUndefined();
    expect(after.entitlement?.state).toBe("canceled");
    expect(after.entitlement?.codeId).toBeUndefined();
    expect(after.entitlement?.url).toBeUndefined();
    expect(after.material?.assignedCount).toBe(0);
    expect(after.material?.availableCount).toBe(2);
    expect(after.material?.retiredCount).toBe(1);
  });

  it("retires a code an earlier replacement left assigned once its seat is canceled", async () => {
    const f = await fixture();
    const staleId = f.entitlement.codeId as Id<"registrationCodes">;
    const replacement = await f.t.run(async (ctx) => {
      const spare = await ctx.db
        .query("registrationCodes")
        .filter((q) => q.eq(q.field("state"), "available"))
        .first();
      if (!spare) {
        throw new Error("Missing spare code");
      }
      await ctx.db.patch(spare._id, {
        state: "assigned",
        entitlementId: f.entitlement._id,
      });
      await ctx.db.patch(f.entitlement._id, {
        codeId: spare._id,
        url: spare.url,
      });
      return spare;
    });
    await expect(
      f.staff.mutation(api.registrationOperations.manageCode, {
        codeId: staleId,
        reason: "Stale",
      })
    ).rejects.toThrow("only when their seat is canceled");
    await f.t.run((ctx) =>
      ctx.db.patch(f.entitlement.seatId, { state: "canceled" })
    );
    await f.staff.mutation(api.registrationOperations.manageCode, {
      codeId: staleId,
      reason: "Stale",
    });
    const after = await f.t.run(async (ctx) => ({
      stale: await ctx.db.get(staleId),
      entitlement: await ctx.db.get(f.entitlement._id),
    }));
    expect(after.stale?.state).toBe("retired");
    expect(after.entitlement?.codeId).toBe(replacement._id);
    expect(after.entitlement?.url).toBe(replacement.url);
  });

  it("follows a transfer to the seat now holding the code before retiring it", async () => {
    const f = await fixture();
    const codeId = f.entitlement.codeId as Id<"registrationCodes">;
    const moved = await f.t.run(async (ctx) => {
      const source = await ctx.db.get(f.entitlement.seatId);
      if (!source) {
        throw new Error("Missing seat");
      }
      const { _id, _creationTime, ...seat } = source;
      const to = await ctx.db.insert("registrationSeats", {
        ...seat,
        transferredFrom: _id,
      });
      await ctx.db.patch(_id, { state: "transferred" });
      const { _id: oldId, _creationTime: created, ...copy } = f.entitlement;
      const entitlement = await ctx.db.insert("registrationEntitlements", {
        ...copy,
        seatId: to,
      });
      await ctx.db.insert("registrationTransfers", {
        from: _id,
        to,
        actor: f.admin,
        reason: "Moved",
        adjustment: 0,
        choice: "keep",
        at: Date.now(),
      });
      return { to, entitlement };
    });
    await expect(
      f.staff.mutation(api.registrationOperations.manageCode, {
        codeId,
        reason: "Test seat",
      })
    ).rejects.toThrow("only when their seat is canceled");
    await f.t.run((ctx) => ctx.db.patch(moved.to, { state: "canceled" }));
    await f.staff.mutation(api.registrationOperations.manageCode, {
      codeId,
      reason: "Test seat",
    });
    const after = await f.t.run(async (ctx) => ({
      code: await ctx.db.get(codeId),
      holder: await ctx.db.get(moved.entitlement),
      jobs: await ctx.db
        .query("registrationJobs")
        .filter((q) => q.eq(q.field("seatId"), moved.to))
        .collect(),
    }));
    expect(after.code?.state).toBe("retired");
    expect(after.holder?.codeId).toBeUndefined();
    expect(after.holder?.url).toBeUndefined();
    expect(after.jobs).toHaveLength(0);
  });
});
