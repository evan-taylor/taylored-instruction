// @vitest-environment jsdom

import { type FunctionReference, getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RegistrationDetail } from "@/components/registration/public";
import { RequestedPayment } from "@/components/registration/requested-payment";

vi.mock("@/components/registration/payment-step", () => ({
  PaymentStep: () => null,
}));
vi.mock("@/components/ui/dialog", () => ({
  Modal: () => null,
  ConfirmDialog: () => null,
}));

const coupon = (code: string) => ({
  kind: "coupon",
  code,
  type: "percent",
  amount: 25,
  allMaterials: false,
  materialIds: [],
  remaining: 5,
});
const previews: Record<string, unknown> = {
  SAVE25: coupon("SAVE25"),
  "TI-SAVE-2026": coupon("TI-SAVE-2026"),
  "ACME-7K3P9Q": { kind: "billing", code: "ACME-7K3P9Q" },
  EXPIRED1: {
    kind: "invalid",
    code: "EXPIRED1",
    message: "Coupon is not valid for this course",
  },
};
const UNKNOWN =
  "We don't recognize this code. Check the spelling or ask whoever gave it to you.";
const UNKNOWN_CREDIT =
  "We don’t recognize this credit code. Check the email we sent you; it looks like TI-XXXX-XXXX.";
const COUPONS_REFUSED = "Coupons can’t be added to a payment request.";
const preview = (code: string) =>
  previews[code] ?? { kind: "invalid", code, message: UNKNOWN };

const mine = { current: null as unknown };
const track = vi.hoisted(() => vi.fn());
const reserve = vi.fn((_args: Record<string, unknown>) =>
  Promise.resolve({ orderId: "o1", total: 9000, status: "hold", expires: 0 })
);
const begin = vi.fn((_args: Record<string, unknown>) =>
  Promise.resolve({ expires: 0 })
);
const redeem = vi.fn(({ code }: { code: string }) =>
  Promise.resolve(
    ["TI-7K2M-9XQD", "7K2M9XQD"].includes(code)
      ? { ok: true, code: "TI-7K2M-9XQD", token: "token", available: 5000 }
      : { ok: false, message: UNKNOWN_CREDIT }
  )
);
const mutations: Record<string, unknown> = {
  "registration:reserve": reserve,
  "registrationCredits:redeem": redeem,
  "registrationPayments:beginRequestedPayment": begin,
};

vi.mock("convex/react", () => ({
  useConvex: () => ({
    query: (_ref: unknown, { code }: { code: string }) =>
      Promise.resolve(preview(code)),
  }),
  useMutation: (ref: FunctionReference<"mutation">) =>
    mutations[getFunctionName(ref)] ?? vi.fn(),
  useQuery: (ref: FunctionReference<"query">, args: unknown) => {
    const name = getFunctionName(ref);
    if (name === "registrationCredits:mine") {
      return mine.current;
    }
    if (name === "registration:couponPreview" && args !== "skip") {
      return preview((args as { code: string }).code);
    }
  },
  usePreloadedQuery: (preloaded: { value: unknown }) => preloaded.value,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams({ order: "o1", key: "k1" }),
}));
vi.mock("@/lib/registration-analytics", () => ({
  registrationAnalyticsContext: () => undefined,
  trackRegistration: track,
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
    tuition: 12_000,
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

function openForm(search = "") {
  window.history.replaceState(null, "", `/s/abc123${search}`);
  act(() =>
    root.render(
      <RegistrationDetail
        code="abc123"
        preloaded={{ value: offering } as unknown as Preloaded}
      />
    )
  );
}

const text = () => container.textContent ?? "";
const findButton = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (b) => (b.getAttribute("aria-label") ?? b.textContent) === name
  );

function button(name: string) {
  const found = findButton(name);
  if (!found) {
    throw new Error(`${name} button missing`);
  }
  return found;
}

function element<T extends Element>(selector: string) {
  const found = container.querySelector<T>(selector);
  if (!found) {
    throw new Error(`${selector} missing`);
  }
  return found;
}
const field = () => element<HTMLInputElement>("[data-code-field]");

function fill(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value"
  )?.set;
  act(() => {
    setter?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(name: string) {
  await act(async () => {
    button(name).click();
    await Promise.resolve();
  });
}

async function typeCode(value: string, opener = "Have a code?") {
  if (findButton(opener)) {
    await click(opener);
  }
  fill(field(), value);
}

async function applyCode(value: string, opener?: string) {
  await typeCode(value, opener);
  await click("Apply");
}

async function submit() {
  for (const [name, value] of [
    ["given-name", "Jane"],
    ["family-name", "Doe"],
    ["email", "jane@example.test"],
    ["tel", "503-555-0123"],
  ]) {
    fill(element(`input[autocomplete="${name}"]`), value);
  }
  const agree = [
    ...container.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'),
  ].at(-1);
  act(() => agree?.click());
  await act(async () => {
    element("form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await Promise.resolve();
  });
}

function expectFieldError(message: string) {
  const input = field();
  const alert = element('[role="alert"]');
  expect(alert.textContent).toContain(message);
  expect(input.getAttribute("aria-invalid")).toBe("true");
  expect(input.getAttribute("aria-describedby")).toContain(alert.id);
  expect(document.activeElement).toBe(input);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mine.current = null;
  vi.clearAllMocks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("starts as one quiet control and opens a focused field", async () => {
  openForm();
  expect(container.querySelector("[data-code-field]")).toBeNull();
  expect(text()).not.toContain("account credit");
  await click("Have a code?");
  expect(document.activeElement).toBe(field());
  expect(text()).toContain("sign in to use your balance");
});

it("applies a coupon without spending a credit attempt", async () => {
  openForm();
  await applyCode(" save25 ");
  expect(text()).toContain("SAVE25 applied: 25% off per attendee.");
  expect(text()).toContain("$90.00");
  expect(element('[role="status"]').textContent).toContain("SAVE25");
  expect(document.activeElement).toBe(button("Add another code"));
  expect(redeem).not.toHaveBeenCalled();
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({ coupon: "SAVE25", credit: undefined })
  );
});

it("applies an organization code", async () => {
  openForm();
  await applyCode("acme-7k3p9q");
  expect(text()).toContain(
    "ACME-7K3P9Q entered. Your organization’s billing is confirmed at checkout."
  );
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({ coupon: "ACME-7K3P9Q" })
  );
});

it.each(["ti-7k2m-9xqd", "7k2m9xqd"])(
  "applies the credit code %s",
  async (code) => {
    openForm();
    await applyCode(code);
    expect(text()).toContain("TI-7K2M-9XQD $50.00 account credit");
    await submit();
    expect(reserve).toHaveBeenCalledWith(
      expect.objectContaining({
        coupon: undefined,
        credit: { account: false, token: "token" },
      })
    );
  }
);

it("takes a coupon and a credit code together, then stops asking", async () => {
  openForm();
  await applyCode("SAVE25");
  await applyCode("TI-7K2M-9XQD", "Add another code");
  expect(findButton("Add another code")).toBeUndefined();
  expect(document.activeElement).toBe(button("Remove SAVE25"));
  expect(text()).toContain("$40.00");
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({
      coupon: "SAVE25",
      credit: { account: false, token: "token" },
    })
  );
});

it("treats a coupon shaped like a credit code as the coupon it is", async () => {
  openForm();
  await applyCode("TI-SAVE-2026");
  expect(text()).toContain("TI-SAVE-2026 applied: 25% off");
  expect(redeem).not.toHaveBeenCalled();
});

it("adds a credit code to a linked coupon", async () => {
  openForm("?coupon=save25");
  expect(text()).toContain("SAVE25 applied");
  await applyCode("TI-7K2M-9XQD", "Add another code");
  await click("Remove TI-7K2M-9XQD");
  expect(text()).not.toContain("TI-7K2M-9XQD");
  expect(text()).toContain("SAVE25 applied");
});

it("replaces an invalid linked coupon with a typed one", async () => {
  openForm("?coupon=nope");
  await applyCode("save25", "Add another code");
  expect(text()).not.toContain("NOPE");
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({ coupon: "SAVE25" })
  );
});

it.each([
  ["nope", UNKNOWN],
  ["SUMMER24", UNKNOWN],
  ["EXPIRED1", "Coupon is not valid for this course"],
  ["TI-0000-0000", UNKNOWN_CREDIT],
])("explains why %s can’t be used on the field", async (code, message) => {
  openForm();
  await applyCode(code);
  expectFieldError(message);
  expect(field().value).toBe(code);
});

it("shows the limit when credit codes are tried too often", async () => {
  redeem.mockRejectedValueOnce(
    new ConvexError("Too many attempts. Try again later.")
  );
  openForm();
  await applyCode("TI-0000-0000");
  expectFieldError("Too many attempts. Try again later.");
});

it("applies with Enter instead of submitting the form", async () => {
  openForm();
  await typeCode("SAVE25");
  const enter = new KeyboardEvent("keydown", {
    key: "Enter",
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    field().dispatchEvent(enter);
    await Promise.resolve();
  });
  expect(enter.defaultPrevented).toBe(true);
  expect(text()).toContain("SAVE25 applied");
});

it("checks an unapplied coupon on submit", async () => {
  openForm();
  await typeCode("save25");
  await submit();
  expect(reserve).toHaveBeenLastCalledWith(
    expect.objectContaining({ coupon: "SAVE25", credit: undefined })
  );
  for (const event of [
    "registration_submitted",
    "registration_reservation_succeeded",
  ]) {
    expect(track).toHaveBeenCalledWith(
      event,
      expect.objectContaining({ has_coupon: true })
    );
  }
});

it("checks an unapplied credit code on submit", async () => {
  openForm("?coupon=save25");
  await typeCode("TI-7K2M-9XQD", "Add another code");
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({
      coupon: "SAVE25",
      credit: { account: false, token: "token" },
    })
  );
});

it("doesn’t count a credit code as a coupon in analytics", async () => {
  openForm();
  await typeCode("TI-7K2M-9XQD");
  await submit();
  expect(track).toHaveBeenCalledWith(
    "registration_submitted",
    expect.objectContaining({ has_coupon: false })
  );
});

it("stops on an unapplied bad code until it is cleared", async () => {
  openForm();
  await typeCode("nope");
  await submit();
  expect(reserve).not.toHaveBeenCalled();
  expectFieldError(UNKNOWN);
  expect(text()).toContain("Fix or clear the code you entered to continue.");
  fill(field(), "");
  await act(async () => {
    element("form").dispatchEvent(
      new Event("submit", { bubbles: true, cancelable: true })
    );
    await Promise.resolve();
  });
  expect(reserve).toHaveBeenCalledTimes(1);
});

it("offers a signed-in balance without opening anything", async () => {
  mine.current = {
    email: "jane@example.test",
    total: 2500,
    credits: [{ id: "c1", code: "TI-AAAA-BBBB", available: 2500 }],
  };
  openForm();
  expect(text()).toContain("Use my $25.00 account credit");
  await click("Have a code?");
  expect(text()).not.toContain("sign in to use your balance");
  await submit();
  expect(reserve).toHaveBeenCalledWith(
    expect.objectContaining({ credit: { account: true, token: undefined } })
  );
});

it("takes only credit codes on a payment request", async () => {
  act(() => root.render(<RequestedPayment />));
  await applyCode("SAVE25");
  expectFieldError(COUPONS_REFUSED);
  await applyCode("SUMMER24");
  expectFieldError(COUPONS_REFUSED);
  await applyCode("TI-0000-0000");
  expectFieldError(UNKNOWN_CREDIT);
  await applyCode("TI-7K2M-9XQD");
  expect(text()).toContain("TI-7K2M-9XQD $50.00 account credit");
  expect(findButton("Add another code")).toBeUndefined();
  act(() => element<HTMLInputElement>('input[type="checkbox"]').click());
  await click("Continue to payment");
  expect(begin).toHaveBeenCalledWith(
    expect.objectContaining({ credit: { account: false, token: "token" } })
  );
});

it("shows what is left after credit in the phone checkout bar", async () => {
  openForm("?coupon=save25");
  const bar = () => element("form > .sticky.bottom-0 p").textContent;
  expect(bar()).toBe("Estimated total$90.00");
  await applyCode("TI-7K2M-9XQD", "Add another code");
  expect(bar()).toBe("Left to pay before tax$40.00");
  await click("Remove TI-7K2M-9XQD");
  expect(bar()).toBe("Estimated total$90.00");
});

it.each([
  {
    credits: [{ available: 7500 }],
    shown: "Comes off your total after coupons and sales tax.",
    hidden: "xpires",
  },
  {
    credits: [
      { available: 5000, expires: Date.UTC(2028, 2, 2, 7) },
      { available: 7500 },
    ],
    shown: "$50.00 of it expires March 1, 2028.",
    hidden: "tax. Expires",
  },
  {
    credits: [{ available: 5000, expires: Date.UTC(2028, 2, 2, 7) }],
    shown: "sales tax. Expires March 1, 2028.",
    hidden: "of it",
  },
])("says only what expires: $shown", ({ credits, shown, hidden }) => {
  mine.current = {
    email: "pat@example.test",
    total: credits.reduce((sum, credit) => sum + credit.available, 0),
    credits: credits.map((credit, index) => ({
      ...credit,
      id: `credit${index}`,
      code: `TI-0000-000${index}`,
    })),
  };
  openForm();
  expect(text()).toContain(shown);
  expect(text()).not.toContain(hidden);
});
