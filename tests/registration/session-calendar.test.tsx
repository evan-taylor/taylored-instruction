import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { SessionCalendar } from "../../components/registration/calendar";

afterEach(() => vi.useRealTimers());

const at = (iso: string) => Date.parse(iso);

it("shows a multi-day class on each meeting day with the same link", () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2027, 0, 5, 12));
  const html = renderToStaticMarkup(
    <SessionCalendar
      sessions={[
        {
          code: "d0003c2cb6",
          title: "Lifeguarding Instructor",
          timeZone: "America/Los_Angeles",
          meetings: [
            { start: at("2027-01-09T00:00:00Z") },
            { start: at("2027-01-09T16:00:00Z") },
            { start: at("2027-01-10T16:00:00Z") },
          ],
        },
      ]}
    />
  );
  expect(html.match(/href="\/s\/d0003c2cb6"/gu)).toHaveLength(3);
  for (const label of [
    "Lifeguarding Instructor, day 1 of 3, Fri, Jan 8 at 4:00 PM. Runs Jan 8 – 10, 2027.",
    "Lifeguarding Instructor, day 2 of 3, Sat, Jan 9 at 8:00 AM. Runs Jan 8 – 10, 2027.",
    "Lifeguarding Instructor, day 3 of 3, Sun, Jan 10 at 8:00 AM. Runs Jan 8 – 10, 2027.",
  ]) {
    expect(html.replace(/[\u2009\u202f]/gu, " ")).toContain(
      `aria-label="${label}"`
    );
  }
  expect(html).toContain("Day 3 of 3");
});
