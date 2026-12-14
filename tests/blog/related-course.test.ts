import { describe, expect, it } from "vitest";
import {
  classForPost,
  isLocalClassPost,
  relatedCourseForPost,
} from "@/lib/related-course";

const hrefFor = (slug: string, title = "") =>
  relatedCourseForPost({ slug, title }).href;

describe("relatedCourseForPost", () => {
  it("sends BLS posts to /bls", () => {
    expect(hrefFor("what-is-bls-certification")).toBe("/bls");
    expect(hrefFor("renewal-guide", "Basic Life Support renewal")).toBe("/bls");
  });

  it("prefers BLS over group wording", () => {
    expect(hrefFor("bls-renewal-for-dental-offices-plan-a-group-class")).toBe(
      "/bls"
    );
  });

  it("sends lifeguard posts to /lifeguarding", () => {
    expect(hrefFor("how-to-become-a-lifeguard")).toBe("/lifeguarding");
    expect(hrefFor("pool-staff", "Lifeguarding requirements")).toBe(
      "/lifeguarding"
    );
  });

  it("sends AED posts to /aeds", () => {
    expect(hrefFor("aed-placement-for-offices-with-multiple-floors")).toBe(
      "/aeds"
    );
    expect(hrefFor("choosing-aeds-for-schools")).toBe("/aeds");
  });

  it("does not treat a First Aid/CPR/AED course name as an AED post", () => {
    expect(hrefFor("first-aid-cpr-aed-class-guide")).toBe("/classes");
  });

  it("sends group and corporate posts to /corporate-training", () => {
    expect(hrefFor("onsite-cpr-training-for-companies")).toBe(
      "/corporate-training"
    );
    expect(hrefFor("cpr-for-workplace-teams")).toBe("/corporate-training");
    expect(hrefFor("plan-a-group-cpr-class")).toBe("/corporate-training");
    expect(hrefFor("corporate-cpr")).toBe("/corporate-training");
  });

  it("sends everything else to /classes", () => {
    expect(hrefFor("how-to-perform-infant-cpr")).toBe("/classes");
    expect(hrefFor("sudden-cardiac-arrest-at-home")).toBe("/classes");
  });

  it("does not match keywords inside other words", () => {
    expect(hrefFor("blessings-and-cpr")).toBe("/classes");
    expect(hrefFor("raed-saves-a-life")).toBe("/classes");
  });
});

describe("isLocalClassPost", () => {
  it("flags BLS, CPR and first aid posts", () => {
    expect(
      isLocalClassPost({ slug: "how-to-renew-bls-certification", title: "" })
    ).toBe(true);
    expect(
      isLocalClassPost({ slug: "how-to-perform-infant-cpr", title: "" })
    ).toBe(true);
    expect(isLocalClassPost({ slug: "guide", title: "First Aid basics" })).toBe(
      true
    );
  });

  it("leaves other topics alone", () => {
    expect(
      isLocalClassPost({ slug: "how-to-become-a-lifeguard", title: "" })
    ).toBe(false);
    expect(
      isLocalClassPost({ slug: "choosing-aeds-for-schools", title: "" })
    ).toBe(false);
  });
});

const classFor = (slug: string, title = "") =>
  classForPost({ slug, title })?.key ?? null;

describe("classForPost", () => {
  it("sends instructor posts to the instructor course, not the base course", () => {
    expect(classFor("how-to-become-lifeguard-instructor")).toBe(
      "lifeguarding-instructor"
    );
    expect(classFor("water-safety-instructor-certification")).toBe(
      "water-safety-instructor"
    );
    expect(classFor("how-to-become-cpr-instructor")).toBe(
      "fa-cpr-aed-instructor"
    );
    expect(classFor("guide", "First Aid/CPR/AED Instructor course")).toBe(
      "fa-cpr-aed-instructor"
    );
    expect(classFor("guide", "BLS Instructor essentials")).toBe(
      "aha-instructor-training"
    );
  });

  it("sends lifeguard and pool posts to Lifeguarding", () => {
    expect(classFor("lifeguard-certification-cost")).toBe("lifeguarding");
    expect(classFor("swimming-pool-safety-certification")).toBe("lifeguarding");
  });

  it("sends BLS and healthcare posts to AHA BLS", () => {
    expect(classFor("bls-renewal-for-dental-offices-plan-a-group-class")).toBe(
      "bls"
    );
    expect(classFor("cpr-certification-requirements-for-nurses")).toBe("bls");
    expect(classFor("american-heart-association-cpr-classes")).toBe("bls");
  });

  it("sends CPR, first aid and AED posts to First Aid/CPR/AED", () => {
    expect(classFor("cpr-training-for-hotel-staff-in-vancouver-wa")).toBe(
      "first-aid-cpr-aed"
    );
    expect(classFor("aed-placement-for-offices-with-multiple-floors")).toBe(
      "first-aid-cpr-aed"
    );
    expect(classFor("staff-untrained-for-medical-emergencies")).toBe(
      "first-aid-cpr-aed"
    );
  });

  it("sends HSI posts to the HSI course, not the Red Cross one", () => {
    expect(classFor("hsi-cpr-certification-explained")).toBe(
      "hsi-first-aid-cpr-aed"
    );
    expect(classFor("guide", "Health & Safety Institute first aid")).toBe(
      "hsi-first-aid-cpr-aed"
    );
    expect(
      classForPost({ slug: "what-is-hsi-first-aid", title: "" })?.href
    ).toBe("/hsi-first-aid-cpr-aed");
  });

  it("links each class to its course page", () => {
    expect(
      classForPost({ slug: "what-is-bls-certification", title: "" })
    ).toEqual({ key: "bls", name: "AHA BLS", href: "/bls" });
  });

  it("returns null for posts about no class", () => {
    expect(classFor("company-news", "We moved offices")).toBeNull();
  });
});
