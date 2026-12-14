import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

const fetchQuery = vi.fn();
const cacheLife = vi.fn();
const cacheTag = vi.fn();

vi.mock("next/cache", () => ({ cacheLife, cacheTag }));
vi.mock("convex/nextjs", () => ({ fetchQuery }));

const { upcomingClassesForPost } = await import("@/lib/blog-classes");
const { BlogClassCta } = await import("@/components/blog/BlogClassCta");

const START = Date.parse("2027-01-09T17:00:00Z");
const session = (code: string, available: number) => ({
  code,
  title: "Adult and Pediatric First Aid/CPR/AED - Blended",
  courseSlug: "adult-pediatric-first-aid-cpr-aed-blended",
  firstStart: START,
  lastEnd: START + 3 * 3_600_000,
  timeZone: "America/Los_Angeles",
  available,
  price: 9500,
  meetings: [
    {
      start: START,
      end: START + 3 * 3_600_000,
      location:
        "Clark County Family YMCA: 11324 NE 51st Cir, Vancouver, WA 98682",
    },
  ],
});
const course = {
  key: "first-aid-cpr-aed" as const,
  name: "First Aid/CPR/AED",
  href: "/first-aid-cpr-aed",
};
const render = async () =>
  renderToStaticMarkup((await BlogClassCta({ course })) ?? null);

afterEach(() => {
  vi.clearAllMocks();
});

describe("upcomingClassesForPost", () => {
  it("caches for minutes under the revnu tag and keeps the next three classes", async () => {
    fetchQuery.mockResolvedValue({
      courses: [],
      sessions: ["a", "b", "c", "d"].map((code) => session(code, 5)),
    });
    const result = await upcomingClassesForPost("first-aid-cpr-aed");
    expect(cacheLife).toHaveBeenCalledWith("minutes");
    expect(cacheTag).toHaveBeenCalledWith("revnu");
    expect(fetchQuery.mock.calls[0]?.[1]).toMatchObject({
      slugs: ["adult-pediatric-first-aid-cpr-aed-blended"],
    });
    expect(
      result.status === "loaded" && result.sessions.map((s) => s.code)
    ).toEqual(["a", "b", "c"]);
  });

  it("reports the schedule unavailable instead of throwing", async () => {
    fetchQuery.mockRejectedValue(new Error("Could not find public function"));
    await expect(upcomingClassesForPost("bls")).resolves.toEqual({
      status: "unavailable",
    });
  });
});

describe("BlogClassCta", () => {
  it("lists each class with its date, venue, price and a register link", async () => {
    fetchQuery.mockResolvedValue({
      courses: [],
      sessions: [session("abc123", 5), session("full01", 0)],
    });
    const html = await render();
    expect(html).toContain("Next First Aid/CPR/AED classes");
    expect(html).toContain("Sat, Jan 9 · 9:00 AM – 12:00 PM PST");
    expect(html).toContain("Clark County Family YMCA, Vancouver, WA");
    expect(html).toContain("$95.00");
    expect(html).toContain('href="/s/abc123"');
    expect(html).toContain("Register");
    expect(html).toContain("Full · waitlist");
    expect(html).toContain("Join waitlist");
  });

  it("offers a self-paced course instead of a class request", async () => {
    fetchQuery.mockResolvedValue({
      courses: [
        {
          slug: "heartcode-bls-online-provider",
          title: "HeartCode BLS Online",
          description: "",
          delivery: "self-paced",
          price: 3500,
        },
      ],
      sessions: [],
    });
    const html = await render();
    expect(html).toContain('href="/courses/heartcode-bls-online-provider"');
    expect(html).toContain("Self-paced · start anytime");
    expect(html).not.toContain("Request a class");
  });

  it("offers a class request when nothing is scheduled", async () => {
    fetchQuery.mockResolvedValue({ courses: [], sessions: [] });
    const html = await render();
    expect(html).toContain("Request a class");
    expect(html).toContain('href="/first-aid-cpr-aed#upcoming-classes"');
  });

  it("renders nothing when the schedule can't load", async () => {
    fetchQuery.mockRejectedValue(new Error("offline"));
    expect(await render()).toBe("");
  });
});
