import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import {
  RegistrationDetail,
  seatLimit,
} from "../../components/registration/public";

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn() }),
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
  usePreloadedQuery: (preloaded: { value: unknown }) => preloaded.value,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));

type Preloaded = Parameters<typeof RegistrationDetail>[0]["preloaded"];

const START = Date.parse("2027-01-09T17:00:00Z");
const session = {
  id: "session",
  courseId: "course",
  title: "BLS Provider",
  description: "BLS certification.",
  delivery: "scheduled",
  code: "abc123",
  timeZone: "America/Los_Angeles",
  firstStart: START,
  available: 7,
  state: "open",
  unlisted: false,
  config: {
    tuition: 9000,
    materials: [],
    questions: [],
    outcomes: [],
    emails: [],
    cutoffMinutes: 0,
  },
  meetings: [
    { id: "1", start: START, end: START + 3_600_000, location: "Vancouver" },
  ],
};

const classPage = (available: number) =>
  renderToStaticMarkup(
    <RegistrationDetail
      code="abc123"
      preloaded={{ value: { ...session, available } } as unknown as Preloaded}
    />
  );

it("offers the waitlist instead of payment when the class is full", () => {
  const html = classPage(0);
  expect(html).toContain("This class is full");
  expect(html).toContain("Join the waitlist");
  expect(html).not.toContain("Continue to payment");
  expect(html).not.toContain("Seats are held for");
  expect(html).not.toContain("Not enough seats available");
});

it("offers payment and no waitlist while seats are left", () => {
  const html = classPage(7);
  expect(html).toContain("Continue to payment");
  expect(html).toContain("Seats are held for");
  expect(html).not.toContain("Join the waitlist");
});

it("blocks payment when more attendees are entered than seats are left", () => {
  const open = { state: "open", available: 2 } as const;
  expect(seatLimit(open, 2)).toBeNull();
  expect(seatLimit(open, 3)).toEqual({ full: false, left: 2, over: 1 });
  expect(seatLimit({ ...open, available: 0 }, 1)).toMatchObject({
    full: true,
  });
  expect(seatLimit({ state: "open", available: undefined }, 5)).toBeNull();
  expect(seatLimit({ ...open, state: "closed" }, 5)).toBeNull();
});

it("lets a waitlist invitation claim the seat held for it", () => {
  const full = { state: "open", available: 0 } as const;
  expect(seatLimit(full, 1, true)).toBeNull();
  expect(seatLimit(full, 2, true)).toEqual({ full: false, left: 1, over: 1 });
  expect(seatLimit({ state: "open", available: 1 }, 2, true)).toBeNull();
});
