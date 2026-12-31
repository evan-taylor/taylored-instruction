// @vitest-environment jsdom

import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RegistrationDetail } from "@/components/registration/public";

vi.mock("@/components/registration/payment-step", () => ({
  PaymentStep: () => null,
}));
vi.mock("@/components/ui/dialog", () => ({
  Modal: () => null,
  ConfirmDialog: () => null,
}));
vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn() }),
  useMutation: () => vi.fn(),
  useQuery: () => undefined,
  usePreloadedQuery: (preloaded: { value: unknown }) => preloaded.value,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/registration-analytics", () => ({
  registrationAnalyticsContext: () => undefined,
  trackRegistration: vi.fn(),
}));

type Preloaded = Parameters<typeof RegistrationDetail>[0]["preloaded"];
const REQUIRED_HEADINGS = /Required materials/gu;
const CARD_LINES = /Certification card\$15\.00/gu;
const ONLINE_LINES = /Online course\$38\.00/gu;
const MASK_LINES = /Pocket mask\$20\.00/gu;
const START = Date.now() + 7 * 86_400_000;
const material = (title: string, policy: string, cents: number) => ({
  id: title,
  materialId: title,
  title,
  policy,
  cents,
});
const EBOOK = material("Participant eBook", "included", 0);
const CARD = material("Certification card", "included", 1500);
const ONLINE = material("Online course", "waivable", 3800);
const MASK = material("Pocket mask", "optional", 2000);
const PRINTED = material("Printed manual", "optional", 3900);

let container: HTMLDivElement;
let root: Root;

function open(materials: ReturnType<typeof material>[]) {
  const offering = {
    id: "session",
    courseId: "course",
    title: "BLS Provider",
    delivery: "scheduled",
    code: "abc123",
    timeZone: "America/Los_Angeles",
    firstStart: START,
    available: 7,
    state: "open",
    unlisted: false,
    config: {
      tuition: 10_000,
      materials,
      questions: [],
      outcomes: [],
      emails: [],
      cutoffMinutes: 0,
    },
    meetings: [
      { id: "1", start: START, end: START + 3_600_000, location: "Vancouver" },
    ],
  };
  act(() =>
    root.render(
      <RegistrationDetail
        code="abc123"
        preloaded={{ value: offering } as unknown as Preloaded}
      />
    )
  );
}

function find(selector: string, text: string, index = 0) {
  const found = [...container.querySelectorAll<HTMLElement>(selector)]
    .filter((element) => element.textContent?.includes(text))
    .at(index);
  if (!found) {
    throw new Error(`Missing ${selector}: ${text}`);
  }
  return found;
}

const press = (name: string) => act(() => find("button", name).click());
const toggle = (label: string, index = 0) =>
  act(() => find("fieldset label", label, index).click());

const form = () =>
  [...container.querySelectorAll("fieldset")]
    .map((fieldset) => fieldset.textContent)
    .join(" ");
const included = () => find("h2", "What’s included").closest("div.space-y-5");
const summary = () => container.querySelector("aside")?.textContent ?? "";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  sessionStorage.clear();
  window.history.replaceState(null, "", "/s/abc123");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("leaves materials out of the form when every one is included", () => {
  open([EBOOK, CARD]);
  for (const mode of ["registering myself", "registering others"]) {
    press(mode);
    expect(form()).not.toContain("Participant eBook");
    expect(form()).not.toContain("Certification card");
    expect(form()).not.toContain("Required materials");
    expect(form()).not.toContain("Optional add-ons");
  }
  expect(included()?.textContent).toContain("Participant eBook");
  expect(included()?.textContent).toContain("Certification card$15.00");
  expect(summary()).toContain("Tuition$100.00");
  expect(summary()).toContain("Certification card$15.00");
  expect(summary()).not.toContain("Participant eBook");
  expect(summary()).toContain("Estimated total$115.00");
});

it("offers only add-ons when every material is optional", () => {
  open([MASK, PRINTED]);
  expect(form()).toContain("Optional add-ons");
  expect(form()).toContain("Pocket mask");
  expect(form()).toContain("Printed manual");
  expect(form()).not.toContain("Required materials");
  expect(summary()).not.toContain("Pocket mask");
  expect(summary()).toContain("Estimated total$100.00");
  toggle("Pocket mask");
  expect(summary()).toContain("Pocket mask$20.00");
  expect(summary()).not.toContain("Printed manual");
  expect(summary()).toContain("Estimated total$120.00");
});

it("keeps each person's own choices when materials are mixed", () => {
  open([EBOOK, CARD, ONLINE, MASK]);
  press("registering others");
  press("Add attendee");
  expect(form()).not.toContain("Participant eBook");
  expect(form()).not.toContain("Certification card");
  expect(form().match(REQUIRED_HEADINGS)).toHaveLength(2);
  expect(summary()).toContain("Estimated total$306.00");

  toggle("I already have this material");
  toggle("Pocket mask", 1);
  expect(summary().match(CARD_LINES)).toHaveLength(2);
  expect(summary().match(ONLINE_LINES)).toHaveLength(1);
  expect(summary().match(MASK_LINES)).toHaveLength(1);
  expect(summary()).toContain("Attendee 1$115.00");
  expect(summary()).toContain("Attendee 2$173.00");
  expect(summary()).toContain("Estimated total$288.00");
});
