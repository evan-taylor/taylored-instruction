import { createRequire } from "node:module";
import { getPathMatch } from "next/dist/shared/lib/router/utils/path-match";
import { describe, expect, it, vi } from "vitest";

vi.mock("@/lib/revnu", () => ({
  fetchAllRevnuPosts: vi.fn(),
  fetchRevnuPost: vi.fn(),
}));

const { blsFAQs } = await import("@/lib/faqSchema");
const { buildLlmsTxt } = await import("@/lib/llmsTxt");
const { LOCATIONS } = await import("@/lib/locations");
const { RED_CROSS_COURSE_LINKS } = await import("@/lib/service-links");

type Redirect = {
  source: string;
  destination: string;
  permanent?: boolean;
  has?: unknown[];
};

const nextConfig = createRequire(import.meta.url)("../../next.config.js") as {
  redirects: () => Promise<Redirect[]>;
};

const RED_CROSS_BLS = "/bls#red-cross-bls";

describe("Red Cross BLS merged into /bls", () => {
  it.each(["/basic-life-support", "/basic-life-support/"])(
    "permanently redirects %s to the Red Cross section of /bls",
    async (path) => {
      const rules = await nextConfig.redirects();
      const rule = rules.find((r) => !r.has && getPathMatch(r.source)(path));
      expect(rule?.destination).toBe(RED_CROSS_BLS);
      expect(rule?.permanent).toBe(true);
    }
  );

  it("links the nav and city pages to the Red Cross section of /bls", () => {
    const hrefs = [
      ...RED_CROSS_COURSE_LINKS.map((link) => link.href),
      ...LOCATIONS.flatMap((location) =>
        location.courses.map((course) => course.href)
      ),
    ];
    expect(hrefs).toContain(RED_CROSS_BLS);
    expect(hrefs).not.toContain("/basic-life-support");
  });

  it("lists one BLS page in llms.txt", () => {
    const text = buildLlmsTxt([], []);
    expect(text).toContain("https://tayloredinstruction.com/bls)");
    expect(text).not.toContain("/basic-life-support");
  });

  it("answers both AHA and Red Cross BLS questions without repeats", () => {
    const questions = blsFAQs.map((faq) => faq.question);
    expect(new Set(questions).size).toBe(questions.length);
    expect(questions).toContain("How long is AHA BLS certification valid?");
    expect(questions).toContain(
      "Is Red Cross BLS accepted instead of AHA BLS?"
    );
  });
});
