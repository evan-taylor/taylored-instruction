// @vitest-environment jsdom

import { type FunctionReference, getFunctionName } from "convex/server";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RegistrationDetail } from "@/components/registration/public";
import { RequestedPayment } from "@/components/registration/requested-payment";

vi.mock("@stripe/react-stripe-js/checkout", () => ({
  CheckoutElementsProvider: () => <p>Card form</p>,
}));
vi.mock("@/lib/stripe-client", () => ({ getStripe: () => null }));
vi.mock("@/components/ui/dialog", () => ({
  Modal: () => null,
  ConfirmDialog: () => null,
}));
vi.mock("@/lib/registration-analytics", () => ({
  registrationAnalyticsContext: () => undefined,
  trackRegistration: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams({ order: "o1", key: "k1" }),
}));

const HOLD_MS = 900_000;
const order = { credit: undefined as number | undefined };
const calls: Record<string, () => Promise<unknown>> = {
  "registration:reserve": () =>
    Promise.resolve({
      orderId: "o1",
      total: 10_000,
      status: "hold",
      expires: Date.now() + HOLD_MS,
      credit: order.credit,
    }),
  "registrationPayments:beginRequestedPayment": () =>
    Promise.resolve({ expires: Date.now() + HOLD_MS }),
  "registrationExternal:checkout": () =>
    Promise.resolve({ secret: "secret", termsConsent: false }),
  "registrationCreditCheckout:price": () =>
    Promise.resolve({
      subtotal: 10_000,
      tax: 800,
      credit: order.credit,
      due: 5800,
    }),
};
const call = (ref: FunctionReference<"mutation" | "action">) =>
  calls[getFunctionName(ref)] ?? (() => Promise.resolve(null));

vi.mock("convex/react", () => ({
  useConvex: () => ({ query: vi.fn() }),
  useMutation: (ref: FunctionReference<"mutation">) => call(ref),
  useAction: (ref: FunctionReference<"action">) => call(ref),
  useQuery: () => undefined,
  usePreloadedQuery: (preloaded: { value: unknown }) => preloaded.value,
}));

type Preloaded = Parameters<typeof RegistrationDetail>[0]["preloaded"];
const START = Date.now() + 7 * 86_400_000;
const offering = {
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
    tuition: 10_000,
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

let container: HTMLDivElement;
let root: Root;
const scrolled = vi.fn();

function button(name: string) {
  const found = [...container.querySelectorAll("button")].find(
    (b) => b.textContent === name
  );
  if (!found) {
    throw new Error(`Missing button: ${name}`);
  }
  return found;
}

function field(label: string) {
  const found = [...container.querySelectorAll("label")].find((l) =>
    l.textContent?.startsWith(label)
  )?.control;
  if (
    !(found instanceof HTMLInputElement || found instanceof HTMLSelectElement)
  ) {
    throw new Error(`Missing field: ${label}`);
  }
  return found;
}

function type(label: string, value: string) {
  const input = field(label);
  act(() => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(input),
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

const press = (name: string) =>
  act(async () => {
    button(name).focus();
    button(name).click();
    await vi.advanceTimersByTimeAsync(0);
  });

const agree = () =>
  act(() =>
    container
      .querySelector<HTMLInputElement>('[name="cancellation-policy"]')
      ?.click()
  );

/** The step start has focus and was the last thing scrolled to the top. */
function expectShown(element: Element | null | undefined) {
  expect(element).toBeTruthy();
  expect(document.activeElement).toBe(element);
  expect(scrolled.mock.contexts.at(-1)).toBe(element);
  expect(scrolled).toHaveBeenLastCalledWith({
    behavior: "instant",
    block: "start",
  });
}

const paymentHeading = () =>
  [...container.querySelectorAll("h2")].find(
    (h) => h.textContent === "Payment"
  );

async function continueToPayment(phone = "(503) 555-0123") {
  act(() =>
    root.render(
      <RegistrationDetail
        code="abc123"
        preloaded={{ value: offering } as unknown as Preloaded}
      />
    )
  );
  expect(document.activeElement).toBe(document.body);
  expect(scrolled).not.toHaveBeenCalled();
  type("Your first name", "Quinn");
  type("Your last name", "Tester");
  type("Your email", "quinn@example.test");
  type("Your phone", phone);
  agree();
  await press("Continue to payment");
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubEnv("NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY", "pk_test_x");
  vi.stubGlobal(
    "fetch",
    vi.fn(() => Promise.resolve(new Response(null, { status: 204 })))
  );
  Element.prototype.scrollIntoView = scrolled;
  order.credit = undefined;
  sessionStorage.clear();
  window.history.replaceState(null, "", "/s/abc123");
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  scrolled.mockReset();
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

it("shows the start of the payment step after continuing to payment", async () => {
  await continueToPayment();
  expect(container.textContent).toContain("Card form");
  expectShown(paymentHeading());
  const shown = scrolled.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(scrolled).toHaveBeenCalledTimes(shown);
});

it("returns to the start of the form with its answers kept", async () => {
  await continueToPayment();
  await press("Cancel and release my seats");
  expectShown(container.querySelector("form fieldset"));
  expect(field("Your first name").value).toBe("Quinn");
  expect(field("Your phone").value).toBe("(503) 555-0123");
});

it("shows the start of the payment step when the reservation expires", async () => {
  await continueToPayment();
  button("Cancel and release my seats").focus();
  await act(() => vi.advanceTimersByTimeAsync(HOLD_MS + 1000));
  expect(container.textContent).toContain("Your reservation has expired.");
  expectShown(paymentHeading());
});

it("shows the start of each account credit step", async () => {
  order.credit = 5000;
  await continueToPayment();
  expectShown(paymentHeading());
  type("Street address", "100 Main St");
  type("City", "Vancouver");
  type("State", "WA");
  type("ZIP code", "98660");
  await press("Apply credit and see total");
  expectShown(paymentHeading());
  await press("Pay $58.00 by card");
  expect(container.textContent).toContain("Card form");
  expectShown(paymentHeading());
});

it("shows each step of an emailed payment request", async () => {
  act(() => root.render(<RequestedPayment />));
  agree();
  await press("Continue to payment");
  expectShown(paymentHeading());
  await act(() => vi.advanceTimersByTimeAsync(HOLD_MS + 1000));
  await press("Start again");
  expectShown(container.querySelector("h1"));
});

/** The field has focus and was the last thing scrolled to the middle. */
function expectFieldShown(element: Element) {
  expect(document.activeElement).toBe(element);
  expect(scrolled.mock.contexts.at(-1)).toBe(element);
  expect(scrolled).toHaveBeenLastCalledWith({
    behavior: "instant",
    block: "center",
  });
}

it("shows the first field the browser rejects", async () => {
  await continueToPayment("");
  expectFieldShown(field("Your phone"));
  type("Your email", "");
  await press("Continue to payment");
  expectFieldShown(field("Your email"));
  expect(paymentHeading()).toBeUndefined();
});

it("shows a phone number that can't be used", async () => {
  await continueToPayment("555");
  expectFieldShown(field("Your phone"));
  expect(field("Your phone").getAttribute("aria-invalid")).toBe("true");
  expect(paymentHeading()).toBeUndefined();
});

it("shows a missing part of the billing address", async () => {
  order.credit = 5000;
  await continueToPayment();
  type("Street address", "100 Main St");
  await press("Apply credit and see total");
  expectFieldShown(field("City"));
});
