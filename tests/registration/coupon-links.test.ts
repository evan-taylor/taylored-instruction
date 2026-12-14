import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import { analyticsSafeUrl } from "../../shared/analytics-urls";
import {
  couponFromSearch,
  withCoupon,
} from "../../shared/registration/coupon-link";
import { couponEstimate } from "../../shared/registration/domain";
import { agreement } from "./fixtures/policy";

const modules = import.meta.glob("../../convex/**/*.ts");
const DAY = 86_400_000;

describe("coupon link parsing", () => {
  it("reads ?coupon= trimmed, uppercased, and URL-decoded", () => {
    expect(couponFromSearch("?coupon=%20spring%2D25%20")).toBe("SPRING-25");
    expect(couponFromSearch("?coupon=save+10")).toBe("SAVE 10");
    expect(couponFromSearch("coupon=bls10")).toBe("BLS10");
  });

  it("accepts ?code= and prefers ?coupon= when both are present", () => {
    expect(couponFromSearch("?code=team5")).toBe("TEAM5");
    expect(couponFromSearch("?code=team5&coupon=save10")).toBe("SAVE10");
    expect(couponFromSearch("?coupon=%20&code=team5")).toBe("TEAM5");
  });

  it("ignores missing and blank codes but keeps long ones", () => {
    expect(couponFromSearch("")).toBe("");
    expect(couponFromSearch("?utm_source=email")).toBe("");
    expect(couponFromSearch("?coupon=")).toBe("");
    expect(couponFromSearch(`?coupon=${"a".repeat(80)}`)).toBe("A".repeat(80));
  });

  it("builds links that keep other parameters and the invitation fragment", () => {
    expect(withCoupon("/s/abc", " save10 ")).toBe("/s/abc?coupon=SAVE10");
    expect(withCoupon("/s/abc?x=1", "a&b")).toBe("/s/abc?x=1&coupon=A%26B");
    expect(withCoupon("/s/abc#invitation=t", "save10")).toBe(
      "/s/abc?coupon=SAVE10#invitation=t"
    );
    expect(withCoupon("/s/abc", "")).toBe("/s/abc");
    expect(
      couponFromSearch(new URL(withCoupon("https://x.test/s/a", "a&b")).search)
    ).toBe("A&B");
  });

  it("keeps coupon codes out of analytics URLs", () => {
    expect(
      analyticsSafeUrl("https://example.test/s/abc?coupon=SAVE10&utm_source=x")
    ).toBe("https://example.test/s/abc?utm_source=x");
    expect(analyticsSafeUrl("https://example.test/s/abc?code=SAVE10")).toBe(
      "https://example.test/s/abc"
    );
  });
});

async function fixture() {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const material = await ctx.db.insert("registrationMaterials", {
      title: "Book",
      kind: "physical",
      version: 1,
      archived: false,
    });
    const settings = {
      tuition: 10_000,
      materials: [
        {
          id: "book",
          materialId: material,
          title: "Book",
          cents: 2000,
          policy: "included" as const,
        },
      ],
      questions: [],
      outcomes: [],
      emails: [],
      cutoffMinutes: 0,
    };
    const course = await ctx.db.insert("registrationCourses", {
      slug: "bls",
      title: "BLS",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings,
      enrollmentOpen: true,
      revision: 1,
    });
    const other = await ctx.db.insert("registrationCourses", {
      slug: "first-aid",
      title: "First Aid",
      description: "Test",
      delivery: "scheduled",
      publication: "published",
      settings,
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
          id: "m1",
          start: Date.now() + 7 * DAY,
          end: Date.now() + 7 * DAY + 3_600_000,
          location: "Vancouver",
          instructions: "",
          sequence: 0,
        },
      ],
      firstStart: Date.now() + 7 * DAY,
      lastEnd: Date.now() + 7 * DAY + 3_600_000,
      overrides: {},
      revision: 1,
      instructors: [],
      offerMinutes: 1440,
    });
    const coupon = (code: string, patch: Record<string, unknown> = {}) =>
      ctx.db.insert("registrationCoupons", {
        code,
        type: "percent",
        amount: 25,
        materialIds: [],
        allMaterials: false,
        courseIds: [],
        expires: Date.now() + DAY,
        limit: 5,
        reserved: 0,
        consumed: 0,
        disabled: false,
        ...patch,
      });
    await coupon("SAVE25");
    await coupon("BLSONLY", { courseIds: [course] });
    await coupon("FIRSTAID", { courseIds: [other] });
    await coupon("OLD", { expires: Date.now() - DAY });
    await coupon("OFF", { disabled: true });
    await coupon("GONE", { limit: 2, reserved: 1, consumed: 1 });
    await coupon("LAST", { limit: 3, consumed: 2, allMaterials: true });
    const organizationId = await ctx.db.insert("registrationOrganizations", {
      name: "Acme",
      contactName: "Pat",
      contactEmail: "pat@acme.test",
      phone: "",
      address: "",
      notes: "",
      archived: false,
    });
    await ctx.db.insert("registrationBillingCodes", {
      organizationId,
      code: "ACME",
      pricing: "full",
      amount: 0,
      courseIds: [],
      uses: 0,
      active: true,
    });
    return { course, session, settings };
  });
  return { t, ...ids };
}

describe("couponPreview", () => {
  it("applies a valid coupon typed or linked in any case and spacing", async () => {
    const f = await fixture();
    const preview = await f.t.query(api.registration.couponPreview, {
      courseId: f.course,
      code: "  save25 ",
    });
    expect(preview).toMatchObject({
      kind: "coupon",
      code: "SAVE25",
      type: "percent",
      amount: 25,
      remaining: 5,
    });
    expect(
      await f.t.query(api.registration.couponPreview, {
        courseId: f.course,
        code: "blsonly",
      })
    ).toMatchObject({ kind: "coupon", code: "BLSONLY" });
  });

  it("reports unknown, wrong-course, expired, disabled, and used-up coupons", async () => {
    const f = await fixture();
    const check = (code: string) =>
      f.t.query(api.registration.couponPreview, { courseId: f.course, code });
    expect(await check("nope")).toMatchObject({
      kind: "invalid",
      message: expect.stringContaining("don't recognize"),
    });
    const outOfScope = ["FIRSTAID", "OLD", "OFF"];
    expect(await Promise.all(outOfScope.map(check))).toEqual(
      outOfScope.map((code) => ({
        kind: "invalid",
        code,
        message: "Coupon is not valid for this course",
      }))
    );
    expect(await check("gone")).toMatchObject({
      kind: "invalid",
      message: "This coupon has no discounted seats left.",
    });
  });

  it("recognizes organization billing codes without treating them as coupons", async () => {
    const f = await fixture();
    expect(
      await f.t.query(api.registration.couponPreview, {
        courseId: f.course,
        code: "acme",
      })
    ).toEqual({ kind: "billing", code: "ACME" });
  });

  it("agrees with what checkout charges, including the uses left", async () => {
    const f = await fixture();
    const preview = await f.t.query(api.registration.couponPreview, {
      courseId: f.course,
      code: "last",
    });
    if (preview.kind !== "coupon") {
      throw new Error("expected a coupon");
    }
    const attendees = ["a", "b"].map((name) => ({
      name,
      email: `${name}@example.test`,
      phone: "503-555-0123",
      selected: [],
      waived: [],
      answers: [],
    }));
    const discount = couponEstimate(
      f.settings,
      attendees,
      preview,
      preview.remaining
    );
    expect(discount).toBe(3000);
    const order = await f.t.mutation(api.registration.reserve, {
      courseId: f.course,
      sessionId: f.session,
      requestKey: crypto.randomUUID(),
      purchaser: "buyer@example.test",
      purchaserName: "Buyer",
      purchaserPhone: "503-555-0123",
      attendees,
      coupon: "last",
      cancellationPolicy: agreement,
    });
    expect(order.total).toBe(2 * 12_000 - discount);
  });
});
