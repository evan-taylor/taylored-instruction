import { convexTest } from "convex-test";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../../convex/_generated/api";
import schema from "../../convex/schema";
import {
  dateSpan,
  meetingDays,
  meetsOn,
} from "../../shared/registration/meeting-days";

const modules = import.meta.glob("../../convex/**/*.ts");
const zone = "America/Los_Angeles";
const at = (iso: string) => Date.parse(iso);
const meeting = (start: string, end: string) => ({
  start: at(start),
  end: at(end),
});

afterEach(() => vi.useRealTimers());

describe("meetingDays", () => {
  it("puts a three-day class on each day it meets", () => {
    const days = meetingDays(
      [
        meeting("2027-01-10T16:00:00Z", "2027-01-11T00:00:00Z"),
        meeting("2027-01-09T00:00:00Z", "2027-01-09T04:00:00Z"),
        meeting("2027-01-09T16:00:00Z", "2027-01-10T00:00:00Z"),
      ],
      zone
    );
    expect(days).toEqual([
      {
        date: "2027-01-08",
        start: at("2027-01-09T00:00:00Z"),
        day: 1,
        days: 3,
      },
      {
        date: "2027-01-09",
        start: at("2027-01-09T16:00:00Z"),
        day: 2,
        days: 3,
      },
      {
        date: "2027-01-10",
        start: at("2027-01-10T16:00:00Z"),
        day: 3,
        days: 3,
      },
    ]);
  });

  it("skips the days between non-consecutive meetings", () => {
    const days = meetingDays(
      [
        meeting("2027-02-06T17:00:00Z", "2027-02-07T01:00:00Z"),
        meeting("2027-02-13T17:00:00Z", "2027-02-14T01:00:00Z"),
      ],
      zone
    );
    expect(days.map((d) => [d.date, d.day, d.days])).toEqual([
      ["2027-02-06", 1, 2],
      ["2027-02-13", 2, 2],
    ]);
    expect(meetsOn(days, zone, "2027-02-10")).toBe(false);
  });

  it("merges two meetings on one day and keeps the earlier start", () => {
    const days = meetingDays(
      [
        meeting("2027-03-01T21:00:00Z", "2027-03-02T00:00:00Z"),
        meeting("2027-03-01T17:00:00Z", "2027-03-01T20:00:00Z"),
        meeting("2027-03-02T17:00:00Z", "2027-03-02T20:00:00Z"),
      ],
      zone
    );
    expect(days.map((d) => [d.date, d.start, d.day, d.days])).toEqual([
      ["2027-03-01", at("2027-03-01T17:00:00Z"), 1, 2],
      ["2027-03-02", at("2027-03-02T17:00:00Z"), 2, 2],
    ]);
  });

  it("crosses month and year boundaries", () => {
    const days = meetingDays(
      [
        meeting("2027-01-31T17:00:00Z", "2027-02-01T01:00:00Z"),
        meeting("2027-02-01T17:00:00Z", "2027-02-02T01:00:00Z"),
      ],
      zone
    );
    expect(days.map((d) => d.date)).toEqual(["2027-01-31", "2027-02-01"]);
    expect(
      meetingDays(
        [
          meeting("2027-12-31T17:00:00Z", "2028-01-01T01:00:00Z"),
          meeting("2028-01-01T17:00:00Z", "2028-01-02T01:00:00Z"),
        ],
        zone
      ).map((d) => d.date)
    ).toEqual(["2027-12-31", "2028-01-01"]);
  });

  it("keeps an overnight meeting on the day it starts", () => {
    const days = meetingDays(
      [meeting("2027-01-16T06:00:00Z", "2027-01-16T10:00:00Z")],
      zone
    );
    expect(days.map((d) => [d.date, d.days])).toEqual([["2027-01-15", 1]]);
  });

  it("uses local dates across the spring-forward change", () => {
    const days = meetingDays(
      [
        meeting("2027-03-13T17:00:00Z", "2027-03-14T01:00:00Z"),
        meeting("2027-03-14T16:00:00Z", "2027-03-15T00:00:00Z"),
      ],
      zone
    );
    expect(days.map((d) => d.date)).toEqual(["2027-03-13", "2027-03-14"]);
  });

  it("states the full range", () => {
    expect(
      dateSpan(
        [
          meeting("2027-01-09T00:00:00Z", "2027-01-09T04:00:00Z"),
          meeting("2027-01-10T16:00:00Z", "2027-01-11T00:00:00Z"),
        ],
        zone
      )
    ).toBe("Jan 8 – 10, 2027");
  });
});

describe("discover date filter", () => {
  it("matches any meeting day of a multi-day class", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(at("2026-12-01T00:00:00Z"));
    const t = convexTest(schema, modules);
    await t.run(async (ctx) => {
      const courseId = await ctx.db.insert("registrationCourses", {
        slug: "lgi",
        title: "Lifeguarding Instructor",
        description: "Test",
        delivery: "scheduled",
        publication: "published",
        settings: {
          tuition: 10_000,
          materials: [],
          questions: [],
          outcomes: [],
          emails: [],
          cutoffMinutes: 0,
        },
        enrollmentOpen: true,
        revision: 1,
      });
      const meetings = [
        meeting("2027-01-09T00:00:00Z", "2027-01-09T04:00:00Z"),
        meeting("2027-01-09T16:00:00Z", "2027-01-10T00:00:00Z"),
        meeting("2027-01-16T16:00:00Z", "2027-01-17T00:00:00Z"),
      ].map((m, index) => ({
        ...m,
        id: `m${index}`,
        location: "Clark County Family YMCA",
        instructions: "",
        sequence: 0,
      }));
      await ctx.db.insert("registrationSessions", {
        courseId,
        title: "Lifeguarding Instructor",
        code: "lgi-jan",
        publication: "published",
        visibility: "public",
        state: "open",
        capacity: 10,
        reserved: 0,
        timeZone: zone,
        meetings,
        firstStart: meetings[0]?.start ?? 0,
        lastEnd: meetings.at(-1)?.end ?? 0,
        overrides: {},
        revision: 1,
        instructors: [],
        offerMinutes: 1440,
      });
    });
    const window = (date: string) => {
      const midnight = at(`${date}T00:00:00Z`);
      return {
        dayStart: midnight - 14 * 3_600_000,
        dayEnd: midnight + 38 * 3_600_000,
      };
    };
    const codes = async (date: string) =>
      (
        await t.query(api.registration.discover, {
          paginationOpts: { numItems: 20, cursor: null },
          ...window(date),
        })
      ).page.map((s) => s.code);
    expect(await codes("2027-01-09")).toEqual(["lgi-jan"]);
    expect(await codes("2027-01-16")).toEqual(["lgi-jan"]);
    expect(await codes("2027-01-12")).toEqual([]);
    expect(await codes("2027-01-20")).toEqual([]);
  });
});
