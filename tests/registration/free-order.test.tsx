// @vitest-environment jsdom

import { type FunctionReference, getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  RegistrationDetail,
  RegistrationSuccess,
} from "@/components/registration/public";

vi.mock("@/components/registration/payment-step", () => ({
  PaymentStep: () => null,
}));
vi.mock("@/components/ui/dialog", () => ({
  Modal: () => null,
  ConfirmDialog: () => null,
}));

const coupons: Record<string, unknown> = {
  FREE: {
    kind: "coupon",
    code: "FREE",
    type: "percent",
    amount: 100,
    allMaterials: false,
    materialIds: [],
    remaining: 5,
  },
};
const orderStatus = { current: undefined as unknown };

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn() }),
  useMutation: () => vi.fn(),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    if (args === "skip") {
      return;
    }
    const name = getFunctionName(ref);
    if (name === "registration:couponPreview") {
      return coupons[(args as { code: string }).code];
    }
    if (name === "registrationPortal:status") {
      return orderStatus.current;
    }
  },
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
const START = Date.now() + 7 * 86_400_000;
const offering = (tuition: number) => ({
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
    tuition,
    materials: [
      {
        id: "book",
        materialId: "material",
        title: "Printed handbook",
        policy: "optional",
        cents: 2500,
      },
    ],
    questions: [],
    outcomes: [],
    emails: [],
    cutoffMinutes: 0,
  },
  meetings: [
    { id: "1", start: START, end: START + 3_600_000, location: "Vancouver" },
  ],
});

let container: HTMLDivElement;
let root: Root;

function open(search: string, tuition = 35_000) {
  window.history.replaceState(null, "", `/s/abc123${search}`);
  act(() =>
    root.render(
      <RegistrationDetail
        code="abc123"
        preloaded={{ value: offering(tuition) } as unknown as Preloaded}
      />
    )
  );
}

const text = () => container.textContent ?? "";
const submitLabels = () =>
  [...container.querySelectorAll('button[type="submit"]')].map(
    (b) => b.textContent
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  orderStatus.current = undefined;
  sessionStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("asks to confirm instead of pay when a coupon brings the total to $0", () => {
  open("?coupon=free");
  expect(text()).toContain("$0.00");
  expect(submitLabels()).toEqual(["Confirm", "Confirm"]);
  expect(text()).toContain("No payment needed.");
  expect(text()).not.toContain("Continue to payment");
  expect(text()).not.toContain("Sales tax is calculated");
  expect(text()).not.toContain("Seats are held for");
  expect(text()).not.toContain("Stripe");
});

it("asks to confirm a free course", () => {
  open("", 0);
  expect(submitLabels()).toEqual(["Confirm", "Confirm"]);
  expect(text()).toContain("No payment needed.");
  expect(text()).not.toContain("Seats are held for");
});

it("goes back to payment once a paid add-on makes the total non-zero", () => {
  open("?coupon=free");
  const addOn = container.querySelector<HTMLInputElement>(
    'li input[type="checkbox"]'
  );
  act(() => addOn?.click());
  expect(addOn?.checked).toBe(true);
  expect(submitLabels()).toEqual([
    "Continue to payment",
    "Continue to payment",
  ]);
  expect(text()).toContain("Sales tax is calculated at payment");
  expect(text()).toContain("Seats are held for");
  expect(text()).not.toContain("No payment needed.");
});

it("keeps payment wording for a paid order", () => {
  open("");
  expect(submitLabels()).toEqual([
    "Continue to payment",
    "Continue to payment",
  ]);
  expect(text()).not.toContain("No payment needed.");
});

it("confirms a $0 order on the success page without a charge", () => {
  sessionStorage.setItem(
    "registration-order",
    JSON.stringify({ orderId: "o1", requestKey: "k1" })
  );
  orderStatus.current = { status: "settled", total: 0 };
  act(() => root.render(<RegistrationSuccess />));
  expect(text()).toContain("Confirmed");
  expect(text()).toContain("No payment was needed.");
  expect(text()).not.toContain("Paid");
  expect(text()).not.toContain("Total charged");
});

it("still shows the charge on the success page for a paid order", () => {
  sessionStorage.setItem(
    "registration-order",
    JSON.stringify({ orderId: "o1", requestKey: "k1" })
  );
  orderStatus.current = { status: "settled", total: 35_000, tax: 0 };
  act(() => root.render(<RegistrationSuccess />));
  expect(text()).toContain("Paid");
  expect(text()).toContain("Total charged $350.00");
  expect(text()).not.toContain("No payment was needed.");
});
